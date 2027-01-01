"""Deployment of the login issuer (ADR-137, plan slice ST-9, 2026-12-23).

* Off, the web server's files are what they were and no task does anything.
* On, the issuer runs as its own user in a container that has no socket, no SSH
  key, no volume of a site, no capability and a read-only root file system.
* A configuration the issuer refuses stops the play while the old issuer runs.
* A site has the public key before anything signs with it, and a key in use is
  never withdrawn.
* The login path goes to the issuer and to nothing else.

The ansible tests run the real tasks on localhost with a fake runuser, podman
and httpd; the tasks that make the system user are left out. The web server
tests run a real httpd on loopback. Both are skipped where the program is not
installed.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import shlex
import shutil
import socket
import stat
import subprocess
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import jinja2
import pytest
import yaml
from ops_fixtures import FIXTURES
from test_site_token_wiring import ANSIBLE, ANSIBLE_DIR, FILTERS, FRONT, ISSUER, needs_ansible

from deploy.ansible.roles.front_end.filter_plugins.login_code_logs import (
    login_code_logs_problem,
    without_login_codes,
)

ROLE = ANSIBLE_DIR / "roles/front_end"
PLAYBOOK = ANSIBLE_DIR / "playbooks/umrs-issuer.yaml"
APACHE = ROLE / "tasks/apache-gateway-proxy.yaml"
GUIDE = ANSIBLE_DIR.parents[1] / "umrs/doc/login_issuer.md"
LOOKUP = "{{ _login_path ~ _newline if _login_path else '' }}"
INCLUDE = "{% include 'umrs-issuer/apache-login-path.conf.j2' %}\n"
PLAYBOOKS = ANSIBLE_DIR / "playbooks"
EDGE_SETTINGS = ROLE / "tasks/edge-settings.yaml"

DOCUMENTED_GRANTS = [
    "GRANT SELECT (venue, username, email, role, disabled, projects, oidc_subject) "
    "ON users TO umrs_issuer;",
    "GRANT SELECT, INSERT, DELETE ON login_starts TO umrs_issuer;",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON login_grants TO umrs_issuer;",
    "GRANT SELECT, INSERT ON login_used_tokens TO umrs_issuer;",
    "GRANT INSERT, SELECT (event_id) ON audit_events TO umrs_issuer;",
]
# Each comes with its table, so a database without it stays usable.
NEWER_GRANTS = [
    "GRANT SELECT, INSERT, UPDATE ON login_keys TO umrs_issuer;",
    "GRANT SELECT, INSERT, DELETE ON login_console_codes TO umrs_issuer;",
]


S3_URL = {"umrs_front_s3_url": "https://gateway.test"}


# --- the web server's files ----------------------------------------------------


def _environment() -> jinja2.Environment:
    env = jinja2.Environment(  # noqa: S701 - no HTML
        trim_blocks=True,
        undefined=jinja2.StrictUndefined,
        loader=jinja2.FileSystemLoader(ROLE / "templates"),
    )
    env.filters["bool"] = lambda value: str(value).lower() == "true"
    return env


def _render(text: str, **variables: object) -> str:
    """As Ansible does; `umrs_front_edge_exposure` is `full` unless given."""
    names = set(re.findall(r"umrs_front_\w+", text)) - {"umrs_front_issuer_enabled"}
    env = _environment()
    env.globals |= dict.fromkeys(names, "1") | variables
    if "_login_path" in text:
        path = env.get_template("umrs-issuer/apache-login-path.conf.j2").render()
        env.globals |= {"_login_path": path.strip(), "_newline": "\n"}
    return env.from_string(text).render()


def _ssl_task() -> dict:
    tasks = yaml.safe_load(APACHE.read_text())
    return next(t for t in tasks if "ansible.builtin.blockinfile" in t)


def _ssl_block() -> str:
    return _ssl_task()["ansible.builtin.blockinfile"]["block"]


def _web_files() -> list[str]:
    return [(ROLE / "templates/umrs-gateway.conf.j2").read_text(), _ssl_block()]


SET = {
    "umrs_front_issuer_enabled": True,
    "umrs_front_issuer_path": "/umrs-login",
    "umrs_front_issuer_port": 8020,
    "umrs_front_issuer_discovery_file": "/var/www/umrs-login.json",
}
# The route to the object store, which is closed by default (ADR-138).
S3_OPEN = {"umrs_front_storage_edge": "key_holders"}
# What the edge serves besides the login path (defaults/main.yaml).
EXPOSURES = pytest.mark.parametrize("exposure", ["full", "api"])


@EXPOSURES
def test_off_the_web_servers_files_are_what_they_were(exposure: str) -> None:
    for text in _web_files():
        assert (INCLUDE in text) != (LOOKUP in text)
        before = text.replace(INCLUDE, "").replace(LOOKUP, "")
        assert "issuer" not in before
        for off in (False, "false"):
            values = {"umrs_front_edge_exposure": exposure}
            rendered = _render(text, umrs_front_issuer_enabled=off, **values)
            assert rendered == _render(before, **values)


@EXPOSURES
def test_on_both_virtual_hosts_send_the_login_path_to_the_issuer_first(exposure: str) -> None:
    for text in _web_files():
        rendered = _render(text, **SET, **S3_OPEN, umrs_front_edge_exposure=exposure)
        lines = [line.strip() for line in rendered.splitlines()]
        proxied = [x for x in lines if x.startswith("ProxyPass /umrs-login/ ")]
        assert len(proxied) == 1
        assert proxied[0].split()[2] == "http://127.0.0.1:8020/"
        own = lines.index(r"RewriteRule ^(/umrs-login/|/\.well-known/umrs-login$) - [L]")
        assert own < lines.index("RewriteCond %{HTTP:Authorization} ^AWS4-HMAC-SHA256 [OR]")


def test_a_misspelt_switch_is_not_read_as_off() -> None:
    for text in _web_files():
        with pytest.raises(jinja2.UndefinedError):
            _render(text, **{**SET, "umrs_front_issuer_enabled": "ture"})


@needs_ansible
@EXPOSURES
@pytest.mark.parametrize("enabled", [False, True])
def test_ansible_renders_both_files_the_same_way(
    tmp_path: Path, enabled: bool, exposure: str
) -> None:
    """Each ansible-core has its own idea of an empty template."""
    task = _ssl_task()
    (tmp_path / "templates").symlink_to(ROLE / "templates")
    names = {n for text in _web_files() for n in re.findall(r"umrs_front_\w+", text)}
    values = SET | {"umrs_front_issuer_enabled": enabled, "umrs_front_edge_exposure": exposure}
    variables = dict.fromkeys(names, "1") | values
    source, block = tmp_path / "gateway.conf", tmp_path / "block"
    tasks = [
        {"ansible.builtin.template": {"src": "umrs-gateway.conf.j2", "dest": str(source)}},
        {
            "ansible.builtin.copy": {"content": _ssl_block(), "dest": str(block)},
            "vars": task["vars"],
        },
    ]
    play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
    (tmp_path / "play.yaml").write_text(
        yaml.safe_dump([play | {"vars": variables, "tasks": tasks}])
    )
    _ok(_run_play(tmp_path, {}))
    expected = [_render(text, **values) for text in _web_files()]
    assert [path.read_text().rstrip("\n") for path in (source, block)] == [
        text.rstrip("\n") for text in expected
    ]


# --- the login path on a real web server ----------------------------------------


def _httpd() -> tuple[str, Path] | None:
    program = shutil.which("httpd") or shutil.which("apache2") or "/usr/sbin/httpd"
    places = ("/usr/libexec/apache2", "/usr/lib/apache2/modules", "/usr/lib64/httpd/modules")
    modules = [Path(p) for p in places if (Path(p) / "mod_reqtimeout.so").exists()]
    return (program, modules[0]) if Path(program).exists() and modules else None


HTTPD = _httpd()
needs_httpd = pytest.mark.skipif(HTTPD is None, reason="no httpd with mod_reqtimeout")
MODULES = (
    "mpm_event unixd authz_core log_config env setenvif headers alias "
    "proxy proxy_http reqtimeout rewrite"
)


class _Echo(BaseHTTPRequestHandler):
    """Says what arrived, and answers a callback as the issuer does."""

    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:  # noqa: N802 - the base class's name
        said = {
            "issuer": "https://login.test/umrs",
            "server": self.server.server_port,
            "path": self.path,
            "headers": dict(self.headers),
        }
        body = json.dumps(said, separators=(",", ":")).encode()
        callback = self.path.startswith("/callback")
        self.send_response(303 if callback else 200)
        if callback:
            self.send_header("Location", "http://127.0.0.1:18338/callback?code=c&state=s")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.do_GET()

    def log_message(self, *_args: object) -> None:
        pass


@pytest.fixture()
def server() -> Iterator[ThreadingHTTPServer]:
    with ThreadingHTTPServer(("127.0.0.1", 0), _Echo) as found:
        threading.Thread(target=found.serve_forever, daemon=True).start()
        yield found
        found.shutdown()


def _free_port() -> int:
    with ThreadingHTTPServer(("127.0.0.1", 0), _Echo) as found:
        return found.server_port


def _ask(port: int, method: str, path: str, body: bytes = b"", **headers: str) -> tuple:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    connection.request(method, path, body, {k.replace("_", "-"): v for k, v in headers.items()})
    answer = connection.getresponse()
    text = answer.read()
    connection.close()
    return answer.status, answer.headers, text


def _wait(port: int) -> None:
    for _ in range(50):
        try:
            _ask(port, "GET", "/")
            return
        except OSError:
            time.sleep(0.1)
    raise AssertionError("httpd did not start")


# The log lines ssl.conf has when it is installed.
SSL_CONF_LOGS = """\
ErrorLog logs/ssl_error_log
TransferLog logs/ssl_access_log
LogLevel warn
CustomLog logs/ssl_request_log \\
          "%t %h %{HTTPS}e \\"%r\\" %b"
"""


def _virtual_host(kind: str, port: int, values: dict) -> str:
    """`named` is umrs-gateway.conf without TLS; else the ssl.conf block."""
    ports = re.compile(r"umrs_front_\w+_gateway_port")
    if kind == "named":
        text = ports.sub("umrs_front_s3_port", _web_files()[0])
        text = _render(text, **values, umrs_front_edge_exposure="full")
        return re.sub(r"^ *SSL.*\n", "", text, flags=re.M).replace("*:443", f"*:{port}")
    values = values | {"umrs_front_issuer_enabled": kind != "off"}
    exposure = "api" if kind == "api" else "full"
    text = ports.sub("umrs_front_s3_port", _ssl_block())
    block = _render(text, **values, umrs_front_edge_exposure=exposure)
    logs = without_login_codes(SSL_CONF_LOGS)
    return f"<VirtualHost *:{port}>\n{logs}\n{block}\n</VirtualHost>\n"


@pytest.fixture()
def storage() -> str:
    """umrs_front_storage_edge; open, so that it can take what it must not."""
    return S3_OPEN["umrs_front_storage_edge"]


@pytest.fixture()
def edge(
    tmp_path: Path, server: ThreadingHTTPServer, storage: str, request: pytest.FixtureRequest
) -> Iterator[tuple[int, int, Path]]:
    """httpd with one of our virtual hosts as rendered; (port, issuer, folder)."""
    assert HTTPD
    program, modules = HTTPD
    with ThreadingHTTPServer(("127.0.0.1", 0), _Echo) as other:
        threading.Thread(target=other.serve_forever, daemon=True).start()
        port = _free_port()
        values = SET | {
            "umrs_front_issuer_port": server.server_port,
            "umrs_front_issuer_discovery_file": str(tmp_path / "umrs-login.json"),
            "umrs_front_s3_port": other.server_port,
            "umrs_front_fqdn": "gateway.test",
            "umrs_front_storage_edge": storage,
        }
        (tmp_path / "umrs-login.json").write_text('{"version": 1, "login_path": "/umrs-login"}')
        (tmp_path / "logs").mkdir()
        host = _virtual_host(getattr(request, "param", "full"), port, values)
        # One that is not a file is built in.
        found = [m for m in MODULES.split() if (modules / f"mod_{m}.so").exists()]
        load = [f"LoadModule {m}_module {modules}/mod_{m}.so" for m in found]
        config = tmp_path / "httpd.conf"
        config.write_text(
            "\n".join([f'ServerRoot "{tmp_path}"', *load, f"Listen 127.0.0.1:{port}"])
            + f"\nPidFile {tmp_path}/pid\n"
            + 'LogFormat "%h %l %u %t \\"%r\\" %>s %b \\"%{Referer}i\\"" combined'
            + f'\nServerName gateway.test\nErrorLog "{tmp_path}/error.log"\nDefaultRuntimeDir "{tmp_path}"\n'
            # One process, so that no request finds room in another one.
            + "ServerLimit 1\nStartServers 1\nThreadsPerChild 50\nMaxRequestWorkers 50\n"
            + host
        )
        process = subprocess.Popen([program, "-f", str(config), "-DFOREGROUND"])
        try:
            _wait(port)
            yield port, server.server_port, tmp_path
        finally:
            process.terminate()
            process.wait(20)
            other.shutdown()


@needs_httpd
def test_the_login_path_reaches_the_issuer_alone(edge: tuple[int, int, Path]) -> None:
    port, issuer, _ = edge
    sent = {
        "Cookie": "r4_session=x",
        "Authorization": "AWS4-HMAC-SHA256 x",  # the S3 rules must not take it
        "X_Forwarded_For": "203.0.113.9",
        "Forwarded": "for=203.0.113.9",
    }
    status, headers, text = _ask(port, "POST", "/umrs-login/site-token", b"{}", **sent)
    arrived = json.loads(text)
    got = {name.lower(): value for name, value in arrived["headers"].items()}
    assert (status, arrived["server"], arrived["path"]) == (200, issuer, "/site-token")
    assert not {"cookie", "authorization", "forwarded"} & set(got)
    assert got["x-forwarded-for"] == "127.0.0.1"  # the client as the web server saw it
    assert headers.get_all("Cache-Control") == ["no-store"]
    status, headers, _ = _ask(port, "GET", "/umrs-login/callback?code=c&state=s")
    assert (status, headers["Location"]) == (303, "http://127.0.0.1:18338/callback?code=c&state=s")


def _store_probes() -> list[dict]:
    tasks = yaml.safe_load(APACHE.read_text())
    return [t for t in tasks if "AWS4-HMAC" in str(t.get("ansible.builtin.command"))]


@needs_httpd
@pytest.mark.parametrize("storage", ["closed", "key_holders"])
@pytest.mark.parametrize("edge", ["full", "named", "api"], indirect=True)
def test_only_an_open_storage_edge_sends_a_signed_request_to_the_store(
    edge: tuple[int, int, Path], storage: str
) -> None:
    """ADR-138 D-1, on a real web server: by header, by path, and signed in the query."""
    port, _, _ = edge
    signed = ({"Authorization": "AWS4-HMAC-SHA256 x"}, {"x_amz_content_sha256": "UNSIGNED-PAYLOAD"})
    for headers in signed:
        status, _, _ = _ask(port, "GET", "/some-bucket/key", **headers)
        assert status == (200 if storage == "key_holders" else 404)
    # The role's own probe tells the two apart.
    (probe, _) = _store_probes()
    command = _render(probe["ansible.builtin.command"]["cmd"], umrs_front_fqdn="gateway.test")
    command = command.replace("https://gateway.test/", f"http://127.0.0.1:{port}/")
    said = subprocess.run(shlex.split(command), capture_output=True, text=True, check=True).stdout
    assert said.startswith("404 text/html") == (storage == "closed"), said
    # Never forwarded: a URL signed in its query needs a rule of its own (ADR-128 D-2).
    assert _ask(port, "GET", "/some-bucket/key?X-Amz-Signature=x")[0] == 404


OWN_COOKIE = "__Secure-umrs-console-login=console-a.b~c="


@needs_httpd
@pytest.mark.parametrize("edge", ["full", "named"], indirect=True)
def test_the_way_back_of_a_console_login_has_the_issuers_own_cookie_only(
    edge: tuple[int, int, Path],
) -> None:
    def cookie_at(path: str, sent: str) -> str | None:
        _, _, text = _ask(edge[0], "GET", f"/umrs-login/{path}", Cookie=sent)
        return json.loads(text)["headers"].get("Cookie")

    for sent in (OWN_COOKIE, f"r4_jwt=x; {OWN_COOKIE}; other=y", f"{OWN_COOKIE}; r4_jwt=x"):
        assert cookie_at("callback?code=c&state=s", sent) == OWN_COOKIE
        for path in ("console?site=a", "info", "callbacks", "callback/x"):
            assert cookie_at(path, sent) is None
    for other in ("r4_jwt=x", f"x{OWN_COOKIE}", f"a={OWN_COOKIE}"):
        assert cookie_at("callback?code=c", other) is None
    # Apache joins two Cookie lines with a comma.
    two = f"GET /umrs-login/callback HTTP/1.1\r\nHost: x\r\nCookie: {OWN_COOKIE}\r\n"
    arrived = _raw(edge[0], f"{two}Cookie: r4_jwt=x\r\nConnection: close\r\n\r\n").decode()
    assert f'"Cookie":"{OWN_COOKIE}"' in arrived
    assert "r4_jwt" not in arrived


def _raw(port: int, request: str) -> bytes:
    with socket.create_connection(("127.0.0.1", port), timeout=10) as connection:
        connection.sendall(request.encode())
        return connection.makefile("rb").read()


def _come_back(port: int, path: str) -> None:
    """The requests of a browser that is sent back after a login."""
    _ask(port, "GET", f"{path}?code=one-time&state=one-time")
    # The next one names the page it came from.
    _ask(port, "GET", "/gw/x?kept=1", Referer=f"https://gateway.test{path}?code=one-time")
    # Refused before Apache looks at the address.
    head = f"GET {path}?code=one-time HTTP/1.1\r\nHost: x\r\n"
    assert b" 400 " in _raw(port, f"{head}Cookie: {'x' * 9000}\r\n\r\n")


@needs_httpd
@pytest.mark.parametrize("edge", ["full", "named", "api", "off"], indirect=True)
def test_no_log_line_holds_the_query_of_a_logins_way_back(edge: tuple[int, int, Path]) -> None:
    port, _, folder = edge
    paths = ["/umrs-login/callback", "/auth/web-login/callback", "/rccs/auth/cli-callback"]
    for path in paths:
        _come_back(port, path)
    _ask(port, "GET", "/nowhere", Referer="https://gateway.test/auth/cli-callback?code=one-time")
    time.sleep(0.5)
    logs = {f: f.read_text() for f in [*folder.glob("logs/*"), folder / "error.log"]}
    assert [f.name for f, text in logs.items() if "one-time" in text] == []
    ours = (folder / "logs/umrs-gateway-ssl_access.log").read_text()
    for path in paths:
        assert ours.count(f'"GET {path} HTTP/1.1"') == 2
    everything = "".join(logs.values())
    assert "GET /gw/x?kept=1 HTTP/1.1" in everything  # other lines are what they were


@needs_httpd
@pytest.mark.parametrize("edge", ["full", "named", "api"], indirect=True)
def test_the_origin_names_the_login_path_while_the_issuer_is_on(
    edge: tuple[int, int, Path],
) -> None:
    port, issuer, _ = edge
    for headers in ({}, {"Authorization": "AWS4-HMAC-SHA256 x"}):
        status, got, text = _ask(port, "GET", "/.well-known/umrs-login", **headers)
        assert (status, got["Content-Type"]) == (200, "application/json")
        assert got["Cache-Control"] == "no-cache"
        assert json.loads(text) == {"version": 1, "login_path": "/umrs-login"}
    assert _ask(port, "GET", "/.well-known/umrs-login/x")[0] == 404
    _, _, text = _ask(port, "GET", f"{json.loads(text)['login_path']}/info")
    assert json.loads(text)["server"] == issuer


@needs_httpd
@pytest.mark.parametrize("edge", ["off"], indirect=True)
def test_off_the_origin_names_no_login_path(edge: tuple[int, int, Path]) -> None:
    assert _ask(edge[0], "GET", "/.well-known/umrs-login")[0] == 404


@needs_httpd
def test_the_login_path_has_a_size_limit_and_the_sites_have_not(
    edge: tuple[int, int, Path],
) -> None:
    port, issuer, _ = edge
    assert _ask(port, "POST", "/umrs-login/start", b"x" * 16384)[0] == 200
    assert _ask(port, "POST", "/umrs-login/start", b"x" * 16385)[0] == 413
    assert _ask(port, "POST", "/umrs-login/start", Content_Length="4294967297")[0] == 413
    assert _ask(port, "POST", "/umrs-login/start", Transfer_Encoding="chunked")[0] == 411
    sent = {"Cookie": "a=b", "Authorization": "Bearer t"}
    status, _, text = _ask(port, "POST", "/gw/jobs", b"x" * 100_000, **sent)
    arrived = json.loads(text)
    assert status == 200 and arrived["server"] != issuer
    assert arrived["headers"]["Cookie"] == "a=b"
    assert arrived["headers"]["Authorization"] == "Bearer t"


@needs_httpd
def test_half_sent_requests_do_not_close_the_login_path(edge: tuple[int, int, Path]) -> None:
    port = edge[0]
    head = b"POST /umrs-login/start HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nx"
    half = [socket.create_connection(("127.0.0.1", port)) for _ in range(20)]
    try:
        for connection in half:
            connection.sendall(head)
        time.sleep(1)
        assert [_ask(port, "GET", "/umrs-login/health")[0] for _ in range(3)] == [200] * 3
    finally:
        for connection in half:
            connection.close()


@needs_httpd
@pytest.mark.parametrize("edge", ["api"], indirect=True)
def test_the_login_path_stays_open_at_an_edge_that_serves_only_the_api(
    edge: tuple[int, int, Path],
) -> None:
    port, issuer, _ = edge
    status, _, text = _ask(port, "GET", "/umrs-login/info")
    assert (status, json.loads(text)["server"]) == (200, issuer)
    assert _ask(port, "POST", "/umrs-login/start", b"x" * 16385)[0] == 413
    assert _ask(port, "GET", "/rccs/gw/jobs")[0] == 200
    # The web console and the sites' own browser login stay closed.
    closed = ("/app/", "/auth/web-login", "/rccs/auth/web-login")
    assert [_ask(port, "GET", path)[0] for path in closed] == [403] * 3


# --- ssl.conf's own log lines ---------------------------------------------------------


def test_every_log_line_gets_the_condition_once() -> None:
    done = without_login_codes(SSL_CONF_LOGS)
    assert done.count("!~ m#callback") == 2 and "TransferLog" not in done
    assert "ErrorLog logs/ssl_error_log\n" in done and "LogLevel warn\n" in done
    assert without_login_codes(done) == done
    assert login_code_logs_problem(SSL_CONF_LOGS) == login_code_logs_problem(done) == ""
    comment = "# CustomLog logs/x common\n"
    assert without_login_codes(comment) == comment


@pytest.mark.parametrize(
    ("text", "named"),
    [
        ("CustomLog logs/x common env=!quiet\n", "the condition of CustomLog logs/x"),
        ("CustomLog logs/x \\\n  common \\\n  env=!quiet\n", "the condition of CustomLog logs/x"),
        ("ErrorLog logs/x\n", "no log line of its own"),
        (
            "# BEGIN UMRS GATEWAY PROXY\nCustomLog a b c\n# END UMRS GATEWAY PROXY\n",
            "no log line of its own",
        ),
    ],
)
def test_a_log_line_the_role_cannot_change_is_named(text: str, named: str) -> None:
    assert named in login_code_logs_problem(text)


# --- structure ---------------------------------------------------------------------


def _tasks(entries: list[dict]) -> Iterator[dict]:
    for entry in entries:
        yield from _tasks(entry["block"]) if "block" in entry else iter([entry])


def test_only_its_own_playbook_plays_it() -> None:
    assert "login-issuer" not in FRONT.read_text()
    assert "issuer" not in (ANSIBLE_DIR / "playbooks/umrs-front.yaml").read_text()
    first, *rest = yaml.safe_load(ISSUER.read_text())
    assert first["ansible.builtin.import_tasks"] == EDGE_SETTINGS.name
    for entry in rest:
        assert "umrs_front_issuer_enabled | bool" in str(entry["when"]), entry["name"]
    names = [task["name"] for task in yaml.safe_load(PLAYBOOK.read_text())[0]["tasks"]]
    assert names.index("Login issuer") < names.index("Login path on the web server")


def test_every_way_to_the_web_servers_files_checks_their_settings_first() -> None:
    """The privileged step of the front's own play renders the login path too."""
    first = yaml.safe_load((PLAYBOOKS / "umrs-front.yaml").read_text())[0]["pre_tasks"][1]
    assert first["ansible.builtin.import_role"] == {
        "name": "front_end",
        "tasks_from": EDGE_SETTINGS.name,
    }
    for path in (APACHE, ISSUER):
        task = yaml.safe_load(path.read_text())[0]
        assert task["ansible.builtin.import_tasks"] == EDGE_SETTINGS.name
        assert "when" not in task
    for task in yaml.safe_load(EDGE_SETTINGS.read_text()):
        assert set(task) <= {"name", "tags", "ansible.builtin.assert", "when", "vars"}
        assert task["tags"] == ["always"]


def test_through_the_web_server_another_services_answer_is_not_enough() -> None:
    task = yaml.safe_load(PLAYBOOK.read_text())[0]["tasks"][-1]
    env = _environment()
    env.filters["to_json"] = json.dumps
    accepts = env.compile_expression(task["until"])
    settings = {"issuer": "https://login.test/umrs"}

    def answer(text: str) -> object:
        return accepts(umrs_front_issuer_settings=settings, umrs_front_issuer_edge={"stdout": text})

    assert "/info" in task["ansible.builtin.command"]["cmd"]
    assert answer('{"issuer":"https://login.test/umrs","login_methods":[]}')
    assert not answer('{"status":"ok"}')
    assert not answer('{"issuer":"https://login.test/umrs2"}')


@pytest.mark.skipif(not GUIDE.exists(), reason="this umrs commit has no guide")
def test_the_role_gives_every_later_grant_of_the_guide() -> None:
    guide = re.findall(r"^ *(GRANT .*;)$", GUIDE.read_text(), re.M)
    assert set(guide[5:]) <= set(NEWER_GRANTS)


def test_the_grants_are_the_documented_ones() -> None:
    script = (ROLE / "files/issuer-database.sh").read_text()
    assert re.findall(r"^GRANT .*;$", script, re.M) == DOCUMENTED_GRANTS
    newer = re.findall(
        r"^SELECT '(GRANT .* ON (\w+) TO umrs_issuer;)'\n WHERE (.*) \\gexec$", script, re.M
    )
    assert [grant for grant, _, _ in newer] == NEWER_GRANTS
    for _, table, condition in newer:
        assert condition == f"to_regclass('public.{table}') IS NOT NULL"
    if GUIDE.exists():  # the umrs commit in use may be older than the guide
        # The guide's first five are the role's own; a later one belongs to
        # an option a site turns on itself (security keys, UMRS #300).
        guide = re.findall(r"^ *(GRANT .*;)$", GUIDE.read_text(), re.M)
        assert guide[:5] == DOCUMENTED_GRANTS


# --- the real tasks on localhost -------------------------------------------------------

HOST_TASKS = ("system user", "subordinate ids", "keep its user services", "wait for its user")
RUNUSER = '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n'
FAKE_ID = '#!/bin/sh\n[ "$1" = -un ] && echo deployer || exec /usr/bin/id -u\n'
FAKE_HTTPD = "#!/bin/sh\nfor m in alias headers proxy_http reqtimeout rewrite setenvif; do echo ${m}_module; done\n"
# One line as `ss -Hltne` prints it, for each listener on the port.
FAKE_SS = """#!/bin/sh
line() { echo "LISTEN 0 2048 127.0.0.1:8020 0.0.0.0:* uid:$1 ino:71 sk:2 cgroup:/x <->"; }
[ ! -e "$FAKE_STATE/foreign" ] || { line 4242; exit; }
[ ! -e "$FAKE_STATE/listening" ] || line "$(/usr/bin/id -u)"
"""
USER = Path.home().owner()
DOCUMENTED_RIGHTS = re.search(
    r"wanted_rights\(\) \{.*?<<'EOF'\n(.*?)EOF",
    (ROLE / "files/issuer-database.sh").read_text(),
    re.S,
)


def _host_tasks() -> list[dict]:
    """login-issuer.yaml with the file it imports in its place."""
    _, *rest = yaml.safe_load(ISSUER.read_text())
    return [*yaml.safe_load(EDGE_SETTINGS.read_text()), *rest]


def _as_test_user(entry: dict) -> dict:
    """The task without sudo and with the test's user for root."""
    text = yaml.safe_dump(entry, sort_keys=False)
    found = yaml.safe_load(text.replace("owner: root", f"owner: {USER}"))
    if "block" in found:
        found["block"] = [_as_test_user(x) for x in found["block"] if not _on_host(x)]
    found.pop("become", None)
    return found


def _on_host(entry: dict) -> bool:
    return any(name in entry["name"] for name in HOST_TASKS)


def _run_play(root: Path, extra: dict[str, str], *options: str) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "ANSIBLE_"))}
    env |= {"HOME": str(root), "ANSIBLE_NOCOLOR": "1", "ANSIBLE_FILTER_PLUGINS": str(FILTERS)}
    command = [str(ANSIBLE), "-i", "localhost,", "--diff", "-v", *options, "play.yaml"]
    return subprocess.run(
        command,
        cwd=root,
        env=env | extra,
        capture_output=True,
        text=True,
        check=False,
        timeout=300,
    )


class _Host:
    """A scratch front host with the fakes on its PATH."""

    def __init__(self, root: Path, port: int) -> None:
        self.root, self.state, self.dir = root, root / "state", root / "issuer"
        for folder in (self.state, root / "bin", root / ".config/umrs/gateway"):
            folder.mkdir(parents=True)
        (root / ".config/umrs/gateway/jwt.secret").write_text("old-jwt-secret\n")
        assert DOCUMENTED_RIGHTS
        (self.state / "documented").write_text(DOCUMENTED_RIGHTS[1])
        fakes = {"runuser": RUNUSER, "id": FAKE_ID, "httpd": FAKE_HTTPD}
        fakes |= {"ss": FAKE_SS, "sleep": "#!/bin/sh\n"}
        fakes["podman"] = (FIXTURES / "issuer/podman").read_text()
        wants = f"{self.dir}/home/.config/systemd/user/default.target.wants"
        fakes["systemctl"] = (
            f"#!/bin/sh\nmkdir -p {wants} && touch {wants}/podman-restart.service\n"
        )
        for name, text in fakes.items():
            (root / "bin" / name).write_text(text)
            (root / "bin" / name).chmod(0o755)
        self.variables: dict = {
            **yaml.safe_load((ROLE / "defaults/main.yaml").read_text()),
            "umrs_front_clusters": ["alpha", "beta"],
            "umrs_front_issuer_account": {"uid": os.getuid()},
            "umrs_front_issuer_enabled": True,
            "umrs_front_issuer_port": port,
            "umrs_front_issuer_user": USER,
            "umrs_front_issuer_dir": str(self.dir),
            "umrs_front_issuer_settings": {"issuer": "https://login.test/umrs"},
            "umrs_front_issuer_sites": {
                "alpha-site": self.site("alpha", key="k1", path="/alpha"),
                "beta-site": self.site("beta", key="k1", label="Beta"),
            },
        }

    def site(self, name: str, **values: str) -> dict:
        return {"public_keys_file": str(self.root / f"site-keys/{name}/keys.json"), **values}

    def play(
        self, *options: str, environment: dict | None = None, **changes: object
    ) -> subprocess.CompletedProcess[str]:
        tasks = [_as_test_user(entry) for entry in _host_tasks()]
        # `script` and `template` find their files beside the play, as in a role.
        for folder in ("files", "templates"):
            if not (self.root / folder).exists():
                (self.root / folder).symlink_to(ROLE / folder)
        play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
        play |= {"vars": self.variables | changes, "tasks": tasks}
        (self.root / "play.yaml").write_text(yaml.safe_dump([play], sort_keys=False))
        (self.state / "calls").write_text("")
        return _run_play(self.root, self.fakes() | (environment or {}), *options)

    def fakes(self) -> dict[str, str]:
        path = f"{self.root}/bin{os.pathsep}{os.environ['PATH']}"
        return {"PATH": path, "FAKE_STATE": str(self.state)}

    def replace_unheard(self, way: str) -> int:
        """issuer-container.sh as the play calls it, with nobody left to read it."""
        config = self.dir / "config"
        (config / "candidate.json").write_text("{}")
        call = ["bash", str(ROLE / "files/issuer-container.sh"), "ensure", USER]
        call += [str(self.variables["umrs_front_issuer_port"]), '"https://login.test/umrs"']
        call += [str(self.dir), str(config / "issuer-new.json"), "umrs.issuer.definition=new"]
        reader, writer = os.pipe()
        os.close(reader)
        try:
            return subprocess.run(
                [*call, "umrs-issuer", "serve"],
                env=os.environ | self.fakes() | {"FAKE_SIGNAL": way},
                stdout=writer,
                stderr=writer,
                check=False,
                timeout=60,
            ).returncode
        finally:
            os.close(writer)

    def calls(self) -> list[list[str]]:
        return [json.loads(line) for line in (self.state / "calls").read_text().splitlines()]

    def commands(self) -> list[str]:
        """What ran in a container of the issuer's image, in order."""
        runs = [call for call in self.calls() if call[0] == "run"]
        return [call[call.index("umrs-issuer") + 1] for call in runs]

    def served(self) -> list[str]:
        return next(call for call in self.calls() if "serve" in call)

    def public(self, name: str) -> list[str]:
        document = json.loads((self.root / f"site-keys/{name}/keys.json").read_text())
        return [key["kid"] for key in document["keys"]]

    def in_use(self) -> dict:
        (found,) = self.dir.glob("config/issuer*.json")
        return json.loads(found.read_text())

    def containers(self) -> dict:
        return json.loads((self.state / "containers").read_text())

    def rotate(self, **values: str) -> dict:
        sites = self.variables["umrs_front_issuer_sites"]
        return {"umrs_front_issuer_sites": sites | {"alpha-site": self.site("alpha", **values)}}


@pytest.fixture()
def host(tmp_path: Path, server: ThreadingHTTPServer) -> _Host:
    return _Host(tmp_path, server.server_port)


def _ok(result: subprocess.CompletedProcess[str]) -> str:
    assert result.returncode == 0, result.stdout[-5000:] + result.stderr[-2000:]
    return result.stdout


def _refused(result: subprocess.CompletedProcess[str], *named: str) -> None:
    output = " ".join(result.stdout.split())
    assert result.returncode != 0
    for text in named:
        assert text in output, output[-3000:]


@needs_ansible
def test_off_nothing_runs(host: _Host) -> None:
    out = _ok(host.play(umrs_front_issuer_enabled=False))
    assert "changed=0" in out
    assert host.calls() == []
    assert not host.dir.exists()


@needs_ansible
def test_a_first_run_sets_the_issuer_up(host: _Host) -> None:
    _ok(host.play())
    steps = ["new-key"] * 2 + ["check"] + ["public-keys"] * 2 + ["serve"]
    assert host.commands() == steps
    assert host.public("alpha") == ["alpha-site.k1"]
    assert host.public("beta") == ["beta-site.k1"]
    config = host.in_use()
    assert config["trusted_proxies"] == ["127.0.0.1"]
    assert "security_keys" not in config
    assert config["sites"]["alpha-site"] == {
        "key_file": "/etc/umrs-issuer/keys/alpha-site.k1.key",
        "label": "alpha-site",
        "path": "/alpha",
    }
    modes = {"config": 0o755, "home": 0o700, "keys": 0o700}
    (config_file,) = host.dir.glob("config/issuer-*.json")
    modes |= {f"config/{config_file.name}": 0o600, "config/secrets.env": 0o600}
    modes |= {"keys/alpha-site.k1.key": 0o600}
    found = {name: stat.S_IMODE((host.dir / name).stat().st_mode) for name in modes}
    assert found == modes


@needs_ansible
def test_the_issuers_file_gets_the_console_address_and_security_keys(host: _Host) -> None:
    address = "https://console.test/auth/web-login/callback"
    changes = host.rotate(key="k1", console_callback=address)
    settings = {"issuer": "https://login.test/umrs", "security_keys": "accept"}
    _ok(host.play(umrs_front_issuer_settings=settings, **changes))
    config = host.in_use()
    assert config["security_keys"] == "accept"
    assert config["sites"]["alpha-site"]["console_callback"] == address
    assert "console_callback" not in config["sites"]["beta-site"]


@needs_ansible
def test_a_second_run_changes_nothing_and_no_secret_is_shown(host: _Host) -> None:
    shown = _ok(host.play())
    secrets = (host.dir / "config/secrets.env").read_text()
    assert re.fullmatch(r"DB_PASSWORD=[0-9a-f]{64}\n", secrets)
    again = _ok(host.play())
    assert "changed=0" in again
    assert "serve" not in host.commands()
    assert (host.dir / "config/secrets.env").read_text() == secrets
    shown += again + (host.state / "calls").read_text()
    assert secrets.strip().partition("=")[2] not in shown


@needs_ansible
def test_the_container_has_nothing_of_a_site(host: _Host) -> None:
    _ok(host.play())
    call = host.served()
    image = call.index("localhost/umrs-issuer:" + "a1" * 32)
    assert call[image + 1 :] == ["umrs-issuer", "serve"]
    options = call[:image]
    for wanted in (
        "--read-only",
        "--cap-drop=all",
        "--security-opt=no-new-privileges",
        "--memory=512m",
        "--pids-limit=128",
        "--restart=always",
        "--env=UMRS_ISSUER_HOST=127.0.0.1",
        "--env=DB_USER=umrs_issuer",
        f"--env-file={host.dir}/config/secrets.env",
    ):
        assert wanted in options
    (config_file,) = host.dir.glob("config/issuer-*.json")
    assert [x for x in options if x.startswith(("--volume", "-v", "--mount"))] == [
        f"--volume={config_file}:/etc/umrs-issuer/issuer.json:ro,z",
        f"--volume={host.dir}/keys:/etc/umrs-issuer/keys:ro,z",
    ]
    assert not re.search(r"sock|ssh|privileged|publish", " ".join(options))


@needs_ansible
def test_a_refused_configuration_leaves_everything_in_place(host: _Host) -> None:
    _ok(host.play())
    before, used = host.containers(), host.in_use()
    wrong = {"issuer": "https://login.test/other", "wrong": 1}
    changes = host.rotate(key="k2", other_key="k1")
    _refused(
        host.play(umrs_front_issuer_settings=wrong, **changes),
        "unknown setting: wrong",
        "exit code 78",
        "were not touched",
    )
    assert host.commands() == ["new-key", "check"]
    assert host.containers() == before
    assert host.in_use() == used
    assert host.public("alpha") == ["alpha-site.k1"]


@needs_ansible
def test_a_key_is_replaced_without_a_gap(host: _Host) -> None:
    _ok(host.play())
    before = host.containers()
    # 1. The new key is published; the running issuer is not touched.
    _ok(host.play("--tags", "issuer_keys", **host.rotate(key="k1", other_key="k2")))
    assert host.commands() == ["new-key", "check", "public-keys", "public-keys"]
    assert host.public("alpha") == ["alpha-site.k1", "alpha-site.k2"]
    assert "other_key_file" not in host.in_use()["sites"]["alpha-site"]
    # 2. The new key signs; the old one stays published.
    _ok(host.play(**host.rotate(key="k2", other_key="k1")))
    assert host.commands()[-2:] == ["public-keys", "serve"]
    assert host.containers() != before
    assert host.in_use()["sites"]["alpha-site"]["key_file"].endswith("alpha-site.k2.key")
    # 3. The old key goes. Withdrawing the one in use is refused.
    _refused(host.play(**host.rotate(key="k3")), "signs with alpha-site.k2.key")
    assert host.public("alpha") == ["alpha-site.k2", "alpha-site.k1"]
    _ok(host.play(**host.rotate(key="k2")))
    assert host.public("alpha") == ["alpha-site.k2"]


@needs_ansible
def test_a_foreign_listener_is_not_taken_for_the_issuer(host: _Host) -> None:
    """The test's server answers all the time; only `ss` says whose it is."""
    held = "is held by another process (user id 4242)"
    foreign = host.state / "foreign"
    foreign.touch()
    _refused(host.play(), held)
    assert "serve" not in host.commands()
    foreign.unlink()
    _ok(host.play())
    before = host.containers()
    _ok(host.play("--tags", "issuer_health"))
    foreign.touch()
    _refused(host.play("--tags", "issuer_health"), held)
    _refused(host.play(), held)
    _refused(host.play(**host.rotate(key="k2", other_key="k1")), held)
    assert host.containers() == before
    assert host.in_use()["sites"]["alpha-site"]["key_file"].endswith("alpha-site.k1.key")


@needs_ansible
def test_an_answer_that_names_another_issuer_is_not_enough(host: _Host) -> None:
    other = {"issuer": "https://login.test/other"}
    _refused(host.play(umrs_front_issuer_settings=other), "does not answer", "no login issuer runs")
    assert host.containers() == {}
    assert not list(host.dir.glob("config/issuer*.json"))


@needs_ansible
def test_the_old_container_runs_again_when_the_new_one_does_not_answer(host: _Host) -> None:
    _ok(host.play())
    before, used = host.containers(), host.in_use()
    changes = host.rotate(key="k2", other_key="k1") | {"umrs_front_postgres_port": 1}
    said = ("does not answer", "the issuer's own last words", "was started again")
    _refused(host.play(**changes), *said)
    assert host.containers() == before
    assert host.in_use() == used
    changes["umrs_front_postgres_port"] = 5432
    _ok(host.play(**changes))
    assert host.in_use() != used


@needs_ansible
@pytest.mark.parametrize("way", ["FAKE_FAIL", "FAKE_KILL"])
def test_the_key_in_use_stays_after_an_interrupted_run(host: _Host, way: str) -> None:
    _ok(host.play())
    changes = host.rotate(key="k2", other_key="k1")
    assert host.play(environment={way: "serve"}, **changes).returncode != 0
    only_new = host.rotate(key="k2")
    _refused(host.play("--tags", "issuer_keys", **only_new), "signs with alpha-site.k1.key")
    assert host.public("alpha") == ["alpha-site.k2", "alpha-site.k1"]
    _ok(host.play(**changes))
    assert list(host.containers()) == ["umrs-issuer"]
    _ok(host.play("--tags", "issuer_keys", **only_new))
    assert host.public("alpha") == ["alpha-site.k2"]


@needs_ansible
@pytest.mark.parametrize("way", ["script", "group"])
def test_a_signal_during_the_stop_does_not_leave_the_issuer_stopped(host: _Host, way: str) -> None:
    """podman starts no container that is still stopping."""
    _ok(host.play())
    before, used = host.containers(), host.in_use()
    changes = host.rotate(key="k2", other_key="k1")
    result = host.play(environment={"FAKE_SIGNAL": way}, **changes)
    _refused(result, "was started again")
    assert host.containers() == before
    assert host.in_use() == used


@needs_ansible
@pytest.mark.parametrize("way", ["script", "group"])
def test_a_lost_connection_does_not_leave_the_issuer_stopped(host: _Host, way: str) -> None:
    """Whatever the script or podman then writes ends the writer (SIGPIPE)."""
    _ok(host.play())
    before = host.containers()
    assert host.replace_unheard(way) == 1
    assert host.containers() == before
    assert not (host.dir / "config/issuer-new.json").exists()


@needs_ansible
def test_the_old_secret_is_there_only_while_old_tokens_are_accepted(host: _Host) -> None:
    accept = {"issuer": "https://login.test/umrs", "old_tokens": "accept"}
    out = _ok(host.play(umrs_front_issuer_settings=accept))
    secrets = host.dir / "config/secrets.env"
    password, jwt = secrets.read_text().splitlines()
    assert jwt == "JWT_SECRET=old-jwt-secret" and "old-jwt-secret" not in out
    _ok(host.play())
    assert secrets.read_text().splitlines() == [password]
    assert "serve" in host.commands()  # the running one still had the secret


@needs_ansible
def test_other_rights_of_the_role_are_taken_away(host: _Host) -> None:
    _ok(host.play())
    (host.state / "rights").write_text("jobs SELECT\n")
    (host.state / "sql").write_text("")
    _ok(host.play())
    sql = (host.state / "sql").read_text()
    assert sql.index("REVOKE ALL ON ALL TABLES") < sql.index("GRANT SELECT")
    assert (host.state / "rights").read_text() == (host.state / "documented").read_text()


KEY_RIGHTS = [f"login_keys {x}" for x in ("INSERT", "SELECT", "UPDATE")]
CODE_RIGHTS = [f"login_console_codes {x}" for x in ("DELETE", "INSERT", "SELECT")]


@needs_ansible
@pytest.mark.parametrize(
    ("tables", "rights"),
    [
        ("login_grants login_keys", KEY_RIGHTS),
        ("login_console_codes login_grants login_keys", CODE_RIGHTS + KEY_RIGHTS),
    ],
)
def test_the_newer_tables_bring_their_rights(host: _Host, tables: str, rights: list) -> None:
    _ok(host.play())  # a database that has neither table yet
    old = (host.state / "documented").read_text()
    (host.state / "documented").write_text("".join(f"{x}\n" for x in rights) + old)
    _ok(host.play(environment={"FAKE_TABLES": tables}))
    assert "changed=0" in _ok(host.play(environment={"FAKE_TABLES": tables}))


@needs_ansible
def test_a_database_without_the_tables_stops_the_play(host: _Host) -> None:
    result = host.play(environment={"FAKE_TABLES": "login_keys"})
    _refused(result, "has no table login_grants: converge the front first")
    assert host.commands() == ["new-key", "new-key"]


@needs_ansible
@pytest.mark.parametrize(
    "changes",
    [
        {"umrs_front_issuer_enabled": "ture"},
        {"umrs_front_edge_exposure": "apii"},
        {"umrs_front_edge_exposure": None},
        {"umrs_front_storage_edge": "open"},
        {"umrs_front_issuer_path": "/alpha"},  # a site's own path
        {"umrs_front_issuer_path": "/gw"},
        {"umrs_front_issuer_path": "/beta"},
        # Closed with `umrs_front_edge_exposure: api`.
        {"umrs_front_issuer_path": "/saml"},
        {"umrs_front_issuer_path": "/rccs-login"},
        {"umrs_front_issuer_path": "umrs-login/"},
        {"umrs_front_issuer_port": "80a0"},
        {"umrs_front_issuer_user": "root"},
        {"umrs_front_issuer_dir": "/srv/../x"},
        {"umrs_front_issuer_memory": "lots"},
        {"umrs_front_issuer_settings": {}},
        {"umrs_front_issuer_settings": {"issuer": "https://x.test", "trusted_proxies": ["::/0"]}},
        {"umrs_front_issuer_sites": {}},
        {"umrs_front_issuer_sites": {"a": {"public_keys_file": "/srv/a/keys.json"}}},
        {"umrs_front_issuer_sites": {"a": {"key": "k1"}}},
        {"umrs_front_issuer_sites": {"a b": {"key": "k", "public_keys_file": "/srv/a/k.json"}}},
        {"umrs_front_issuer_sites": {"a": {"key": "../k", "public_keys_file": "/srv/a/k.json"}}},
        {
            "umrs_front_issuer_sites": {
                "a": {"key": "k", "public_keys_file": "/srv/a/k.json", "othre_key": "l"}
            }
        },
        {
            "umrs_front_issuer_sites": {
                "a": {"key": "k", "public_keys_file": "/srv/a/k.json"},
                "b": {"key": "k", "public_keys_file": "/srv/a/k.json"},
            }
        },
    ],
)
def test_a_wrong_setting_stops_the_play_before_a_change(host: _Host, changes: dict) -> None:
    _refused(host.play(**changes), "Nothing was changed", "changed=0")
    assert host.calls() == []
    assert not host.dir.exists()


@needs_ansible
@pytest.mark.parametrize(
    ("changes", "refused"),
    [
        ({}, False),
        ({"umrs_front_edge_exposure": "apii"}, True),
        ({"umrs_front_storage_edge": "open"}, True),
        ({"umrs_front_storage_edge": False}, True),  # YAML `off`
        ({"umrs_front_storage_edge": None}, True),
        ({"umrs_front_storage_edge": "key_holders"}, True),  # no address to name
        ({"umrs_front_storage_edge": "key_holders"} | S3_URL, False),
        ({"umrs_front_issuer_enabled": True, "umrs_front_issuer_path": "/gw"}, True),
        ({"umrs_front_issuer_enabled": True, "umrs_front_issuer_path": "/umrs-login\n"}, True),
        ({"umrs_front_issuer_enabled": True, "umrs_front_issuer_path": "/umrs-login"}, False),
        ({"umrs_front_issuer_path": "/gw"}, False),  # nothing renders it while it is off
        ({"umrs_front_clusters": '["alpha", "umrs-login"]'}, False),
        ({"umrs_front_clusters": '["umrs-login"]', "umrs_front_issuer_enabled": True}, True),
    ],
)
def test_the_web_servers_settings_are_checked(tmp_path: Path, changes: dict, refused: bool) -> None:
    defaults = yaml.safe_load((ROLE / "defaults/main.yaml").read_text())
    play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
    play |= {"vars": defaults | changes, "tasks": yaml.safe_load(EDGE_SETTINGS.read_text())}
    (tmp_path / "play.yaml").write_text(yaml.safe_dump([play]))
    result = _run_play(tmp_path, {}, "--tags", "no_such_tag")
    if refused:
        _refused(result, "Nothing was changed")
    else:
        _ok(result)


@needs_ansible
def test_the_files_of_the_web_server_are_written_as_they_have_to_be(tmp_path: Path) -> None:
    """The tasks before the templates: ssl.conf's log lines and the discovery answer."""
    tasks = [t for t in yaml.safe_load(APACHE.read_text()) if _writes_beside_the_templates(t)]
    assert len(tasks) == 4
    ssl_conf, answer = tmp_path / "ssl.conf", tmp_path / "umrs-login.json"
    ssl_conf.write_text("Listen 443 https\n" + SSL_CONF_LOGS)
    text = yaml.safe_dump(tasks).replace("/etc/httpd/conf.d/ssl.conf", str(ssl_conf))
    text = re.sub(r"^ *(become: true|owner: root|group: root)\n", "", text, flags=re.M)
    variables = SET | {"umrs_front_issuer_discovery_file": str(answer)}
    play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
    play |= {"vars": variables, "tasks": yaml.safe_load(text)}
    (tmp_path / "play.yaml").write_text(yaml.safe_dump([play]))
    _ok(_run_play(tmp_path, {}))
    assert ssl_conf.read_text() == "Listen 443 https\n" + without_login_codes(SSL_CONF_LOGS)
    assert json.loads(answer.read_text()) == {"version": 1, "login_path": "/umrs-login"}
    assert "changed=0" in _ok(_run_play(tmp_path, {}))
    ssl_conf.write_text("CustomLog logs/x common env=!quiet\n")
    _refused(_run_play(tmp_path, {}), "the condition of CustomLog logs/x", "changed=0")


SHUT, FORWARDS = "404 text/html; charset=iso-8859-1", "403 application/xml"
# The running web server: its redirects are right, its store route is `running`.
FAKE_CURL = """#!/bin/sh
case "$*" in
*AWS4-HMAC-SHA256*) cat "$FAKE_STATE/running" ;;
*) printf https://gateway.test/ ;;
esac
"""


@needs_ansible
@pytest.mark.parametrize(
    ("setting", "running", "written", "reloads", "ok"),
    [
        ("closed", FORWARDS, SHUT, 1, True),  # an earlier run stopped before its reload
        ("closed", SHUT, SHUT, 0, True),
        ("closed", FORWARDS, FORWARDS, 1, False),  # something else still forwards
        ("key_holders", SHUT, FORWARDS, 1, True),
        ("key_holders", "503 text/html", FORWARDS, 0, True),  # open, and the store is down
        ("key_holders", "404 application/xml", FORWARDS, 0, True),  # the store's own 404
    ],
)
def test_unchanged_files_do_not_hide_an_old_route_to_the_store(
    tmp_path: Path, setting: str, running: str, written: str, reloads: int, ok: bool
) -> None:
    """ADR-138 D-1: the play asks the running web server, not only its files."""
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/curl").write_text(FAKE_CURL)
    (tmp_path / "bin/curl").chmod(0o755)
    (tmp_path / "running").write_text(running)
    (tmp_path / "written").write_text(written)
    tasks = [t for t in yaml.safe_load(APACHE.read_text()) if t["name"].startswith("Apache — ")]
    for task in tasks:
        task.pop("become", None)
        if "delay" in task:
            task["delay"] = 0
        if task.pop("ansible.builtin.service", None):
            task["ansible.builtin.command"] = "cp written running"
    same = dict.fromkeys(("conf", "ssl_block", "ssl_logs"), {"changed": False})
    values = {f"umrs_front_apache_{name}": value for name, value in same.items()}
    values |= {"umrs_front_fqdn": "gateway.test", "umrs_front_storage_edge": setting}
    play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
    (tmp_path / "play.yaml").write_text(yaml.safe_dump([play | {"vars": values, "tasks": tasks}]))
    path = f"{tmp_path}/bin{os.pathsep}{os.environ['PATH']}"
    result = _run_play(tmp_path, {"PATH": path, "FAKE_STATE": str(tmp_path)})
    assert (result.returncode == 0) == ok, result.stdout[-3000:]
    assert f"changed={reloads}" in result.stdout


def _writes_beside_the_templates(task: dict) -> bool:
    return "umrs_front_ssl_conf" in str(task) or "discovery_file" in str(task)
