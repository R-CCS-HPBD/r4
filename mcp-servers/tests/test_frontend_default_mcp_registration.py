"""frontend_default_mcp.py registers through the gateways (2026-09-25).

UMRS accepts registry writes only with a gateway-verified caller identity;
the launcher POSTed straight to the UMRS ports (401) and exited 0, so the
default set had not re-registered since July. It now registers via each
loopback gateway with the owner's token and exits 3 when registration is
incomplete (the systemd unit keeps healthy runtimes on 3).
"""

from __future__ import annotations

import base64
import http.server
import importlib.util
import json
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "frontend_default_mcp.py"


@pytest.fixture
def launcher(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location("frontend_default_mcp", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "_ensure_runtime", lambda *a, **k: True)
    monkeypatch.setattr(mod, "_fetch_tools", lambda port: [{"name": "t1"}])
    monkeypatch.setattr(mod, "_load_capabilities", lambda *a: {})
    monkeypatch.setattr(mod, "_load_contract", lambda *a: {})
    return mod


def test_registers_through_every_gateway_with_the_token(launcher, monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(
        launcher, "_http_json", lambda url, **kw: calls.append((url, kw.get("token"))) or {}
    )
    healthy, registered = launcher._process_package(
        tmp_path, "platform-tools", [50080, 50082], {}, "tok"
    )
    assert (healthy, registered) == (True, True)
    assert calls == [
        ("http://127.0.0.1:50080/gw/mcp/servers", "tok"),
        ("http://127.0.0.1:50082/gw/mcp/servers", "tok"),
    ]


def test_no_token_means_not_registered_and_no_direct_umrs_post(launcher, monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(launcher, "_http_json", lambda url, **kw: calls.append(url) or {})
    assert launcher._process_package(tmp_path, "rag-search", [50080], {}, "") == (True, False)
    assert calls == []


def test_a_refusing_gateway_leaves_registration_incomplete(launcher, monkeypatch, tmp_path):
    import urllib.error

    def refuse(url, **kw):
        if ":50084/" in url:
            raise urllib.error.URLError("401 Unauthorized")
        return {}

    monkeypatch.setattr(launcher, "_http_json", refuse)
    result = launcher._process_package(tmp_path, "knowledge-tools", [50080, 50084], {}, "tok")
    assert result == (True, False)


def test_exit_codes(launcher):
    assert launcher._exit_code([(True, True), (True, True)]) == 0
    assert launcher._exit_code([(True, True), (True, False)]) == 3
    assert launcher._exit_code([(False, False), (True, True)]) == 1


def test_register_token_is_preferred_and_never_reaches_runtimes(launcher, monkeypatch, tmp_path):
    monkeypatch.setenv("UMRS_MCP_REGISTER_TOKEN", "admin-tok")
    monkeypatch.setenv("R4_GATEWAY_TOKEN", "tool-tok")
    monkeypatch.setenv("R4_GATEWAY_URL", "https://gateway.example.test/front")
    captured = {}

    class _Proc:
        pid = 4242

    def fake_popen(argv, **kw):
        captured["env"] = kw["env"]
        return _Proc()

    repo = tmp_path
    (repo / "r4/src/r4/integrations").mkdir(parents=True)
    (repo / "r4/src/r4/integrations/hatch_runtime.py").write_text("")
    (repo / "mcp-servers/hatch-registry/packages/rag-search").mkdir(parents=True)
    (repo / "mcp-servers/hatch-registry/packages/rag-search/server.py").write_text("")
    monkeypatch.setattr(launcher, "STATE_DIR", tmp_path / "state")
    monkeypatch.setattr(launcher.subprocess, "Popen", fake_popen)
    launcher._launch_runtime(repo, "rag-search", 8172)
    assert "UMRS_MCP_REGISTER_TOKEN" not in captured["env"]
    assert captured["env"]["R4_GATEWAY_TOKEN"] == "tool-tok"
    assert captured["env"]["R4_GATEWAY_URL"] == "https://gateway.example.test/front"
    monkeypatch.delenv("R4_GATEWAY_URL")
    with pytest.raises(RuntimeError, match="R4_GATEWAY_URL is required"):
        launcher._launch_runtime(repo, "rag-search", 8172)


def test_institutional_adapters_are_opt_in(launcher) -> None:
    assert set(launcher.DEFAULT_PACKAGES) == {
        "platform-tools",
        "rag-search",
        "knowledge-tools",
    }
    assert "50080,50082,50084,50086" not in SCRIPT.read_text()


# --- one service token per site (ADR-137 D-7, 2026-12-25) ---------------------------

DAY = 86400
NOW = int(time.time())  # one value, so that the same call gives the same token


def _part(data: object) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


def _token(site: object = "alpha-site", *, typ: str = "umrs-site+jwt", days: float = 20) -> str:
    claims = {"aud": site, "sub": "svc", "exp": int(NOW + days * DAY)}
    return f"{_part({'typ': typ, 'alg': 'EdDSA'})}.{_part(claims)}.c2lnbmF0dXJl"


def _file(root: Path, name: str, text: str, mode: int = 0o600) -> Path:
    path = root / f"{name}.token"
    path.write_text(text)
    path.chmod(mode)
    return path


class Host:
    """The launcher on a host with fake runtimes; records what each gateway is sent."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, module, root: Path) -> None:
        self.module = module
        self.sent: dict[str, str] = {}
        self.tools_token: str | None = "never started"
        self.patch = monkeypatch
        for name in ("STATE_DIR", "STATE_FILE"):
            monkeypatch.setattr(self.module, name, root / name)
        monkeypatch.setattr(self.module, "_save_state", lambda *_: None)
        monkeypatch.setattr(self.module, "_ensure_runtime", self._start)
        monkeypatch.setattr(self.module, "_http_json", self._post)

    def _start(self, *_: object) -> bool:
        self.tools_token = self.module.os.environ.get("R4_GATEWAY_TOKEN")
        return True

    def _post(self, url: str, **kwargs: object) -> dict:
        self.sent[url.split("/")[2].rpartition(":")[2]] = str(kwargs["token"])
        return {}

    def run(self, *args: str, register: str = "", tools: str = "") -> int:
        self.patch.setenv("UMRS_MCP_REGISTER_TOKEN", register)
        self.patch.setenv("R4_GATEWAY_TOKEN", tools)
        argv = ["launcher", "--gateway-ports", "41000,41004", "--packages", "rag-search", *args]
        self.patch.setattr(self.module.sys, "argv", argv)
        return self.module.main()


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch, launcher, tmp_path: Path) -> Host:
    return Host(monkeypatch, launcher, tmp_path)


@pytest.mark.parametrize(("register", "sent"), [("shared", "shared"), ("", "tools")])
def test_without_files_every_gateway_gets_the_shared_token(
    host: Host, register: str, sent: str
) -> None:
    assert host.run(register=register, tools="tools") == 0
    assert host.sent == {"41000": sent, "41004": sent}
    assert host.tools_token == "tools"


def test_each_gateway_gets_its_own_token(host: Host, tmp_path: Path) -> None:
    alpha, beta, reader = _token(), _token("b"), _token("alpha-site", days=9)
    files = [_file(tmp_path, n, t + "\n") for n, t in [("a", alpha), ("b", beta), ("r", reader)]]
    code = host.run(
        *("--site-token", f"41000=alpha-site={files[0]}"),
        *("--site-token", f"41004=beta-site,b={files[1]}"),
        *("--tools-token", f"alpha-site={files[2]}"),
        register="shared",
        tools="older",
    )
    assert code == 0
    assert host.sent == {"41000": alpha, "41004": beta}
    assert host.tools_token == reader


def test_a_gateway_without_a_file_gets_the_shared_token_only(host: Host, tmp_path: Path) -> None:
    site = ("--site-token", f"41000=alpha-site={_file(tmp_path, 'a', _token())}")
    assert host.run(*site, register="shared") == 0
    assert host.sent == {"41000": _token(), "41004": "shared"}
    host.sent.clear()
    # The tools' token can be a site's: it is never a second choice for another gateway.
    assert host.run(*site, tools=_token()) == 3
    assert host.sent == {"41000": _token()}


def test_an_unusable_file_is_never_replaced_by_another_token(
    host: Host, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    other = _file(tmp_path, "b", _token("beta-site"))
    site = ("--site-token", f"41000=alpha-site={other}")
    assert host.run(*site, register="shared") == 3
    assert host.sent == {"41004": "shared"}
    assert host.run("--tools-token", f"alpha-site={other}", register="s", tools="older") == 3
    assert host.tools_token is None
    out = capsys.readouterr().out
    assert "its token is for the site beta-site" in out
    assert _token("beta-site") not in out


def test_a_port_given_twice_gets_no_token(
    host: Host, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    files = [_file(tmp_path, n, _token(f"{n}-site")) for n in ("alpha", "beta")]
    args = [
        *("--site-token", f"41000=alpha-site={files[0]}"),
        *("--site-token", f"41000=beta-site={files[1]}"),
    ]
    assert host.run("--check-tokens", *args) == 1
    assert "gateway :41000 is given more than once (site beta-site)" in capsys.readouterr().out
    assert host.run(*args, register="shared") == 3
    assert host.sent == {"41004": "shared"}


BAD_FILES = [
    ("", 0o600, "it is empty"),
    ("\n", 0o600, "it is empty"),
    (_token(), 0o640, "its mode is 0640"),
    (_token(), 0o604, "its mode is 0604"),
    (_token("beta-site"), 0o600, "its token is for the site beta-site"),
    (_token("alpha-sit"), 0o600, "its token is for the site alpha-sit"),
    (_token(["alpha-site"]), 0o600, "its token is for the site (no plain name)"),
    (_token("alpha-site\nX"), 0o600, "its token is for the site (no plain name)"),
    (_token(typ="JWT"), 0o600, "it does not hold a site token"),
    ("a.b.c", 0o600, "it does not hold a site token"),
    (f"{_token()}\n{_token()}", 0o600, "it does not hold one token and nothing else"),
    (f"TOKEN={_token()}", 0o600, "it does not hold one token and nothing else"),
    (_token(days=-1), 0o600, "its token has expired"),
]


@pytest.mark.parametrize(("text", "mode", "problem"), BAD_FILES)
def test_the_check_names_an_unusable_file_and_sends_nothing(
    host: Host,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    text: str,
    mode: int,
    problem: str,
) -> None:
    path = _file(tmp_path, "a", text, mode)
    for args in (
        ("--site-token", f"41000=alpha-site={path}"),
        ("--tools-token", f"alpha-site={path}"),
    ):
        assert host.run("--check-tokens", *args) == 1
        out = capsys.readouterr().out
        assert f"{path} for site alpha-site is not used: {problem}" in out
        assert not text.strip() or text.strip() not in out
    assert host.sent == {} and host.tools_token == "never started"


def test_a_missing_file_and_a_directory_are_named(
    host: Host, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    for path in (tmp_path / "none", tmp_path):
        assert host.run("--check-tokens", "--site-token", f"41000=alpha-site={path}") == 1
    out = capsys.readouterr().out
    assert "it cannot be read (No such file or directory)" in out
    assert out.count("is not used") == 2


@pytest.mark.parametrize(("days", "warned"), [(6.5, True), (7.5, False)])
def test_a_token_that_ends_soon_is_a_warning(
    host: Host,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    days: float,
    warned: bool,
) -> None:
    path = _file(tmp_path, "a", _token(days=days))
    assert host.run("--check-tokens", "--site-token", f"41000=alpha-site={path}") == 0
    assert ("WARNING: " in capsys.readouterr().out) is warned


class _Gateway(http.server.BaseHTTPRequestHandler):
    """Answers each POST with a redirect to /elsewhere; records every request."""

    seen: list[tuple[str, str, str | None]]
    status: int

    def _answer(self) -> None:
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.seen.append((self.command, self.path, self.headers.get("Authorization")))
        self.send_response(self.status if self.command == "POST" else 200)
        self.send_header("Location", "/elsewhere")
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"{}")

    do_GET = do_POST = _answer  # noqa: N815 - names of the base class

    def log_message(self, *_args: object) -> None:
        pass


@pytest.fixture(params=[301, 302, 303, 307, 308])
def redirecting(request: pytest.FixtureRequest) -> Iterator[http.server.HTTPServer]:
    handler = type("Handler", (_Gateway,), {"seen": [], "status": request.param})
    with http.server.HTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        yield server
        server.shutdown()
        thread.join()


def test_a_redirect_is_a_failed_registration_and_gets_no_token(
    launcher, redirecting: http.server.HTTPServer, tmp_path: Path
) -> None:
    port = redirecting.server_address[1]
    assert launcher._register(port, "rag-search", 8172, [], tmp_path, "tok") is False
    assert redirecting.RequestHandlerClass.seen == [("POST", "/gw/mcp/servers", "Bearer tok")]
