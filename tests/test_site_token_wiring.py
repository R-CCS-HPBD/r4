"""Deploy wiring of the per-site token settings (ADR-137, plan slice ST-6, 2026-12-23).

* Every gateway sends its a2l routes to its own site's server; before, all of
  them took the template's default, one server's port.
* UMRS_PROJECT_STORAGE_KEY is pinned once to the JWT_SECRET in use, so a later
  JWT_SECRET does not lose the sealed project storage bindings.
* The site-token settings are optional: unset, every rendered file is what it
  was. Set, gateway and server of a site get that site's values, and a wrong or
  incomplete set stops the play before it changes anything.
* No task that handles a secret can print it.

The golden texts below are the templates of 2026-12-23 rendered before this
change. The ansible tests run the real tasks on localhost against scratch
files with a fake podman; they are skipped without a working ansible-playbook.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

import jinja2
import pytest
import yaml
from ops_fixtures import FRONT_COMPOSE, FRONTS

from deploy.ansible.roles.front_end.filter_plugins.site_keys import FilterModule

ROOT = Path(__file__).resolve().parents[1]
ANSIBLE_DIR = ROOT / "deploy/ansible"
FRONT = ANSIBLE_DIR / "roles/front_end/tasks/umrs-front.yaml"
SITE_TOKENS = FRONT.with_name("site-tokens.yaml")
MCP_TOKENS = FRONT.with_name("default-mcp-tokens.yaml")
ISSUER = FRONT.with_name("login-issuer.yaml")
LOGIN = ANSIBLE_DIR / "roles/login_node"
HPC = LOGIN / "tasks/hpc.yaml"
SIDECAR = LOGIN / "tasks/nginx-sidecar.yaml"
SITES = ("rccs", "ai4s", "bdrt", "octopus")
GATEWAY_NAMES = (
    "JWT_SITE_KEYS_FILE",
    "JWT_SITE_NAME",
    "JWT_SITE_ISSUER",
    "JWT_SITE_MAX_TTL_SEC",
    "JWT_LEGACY_HS256",
    "JWT_IDP_DIRECT",
    "JWT_IDP_CLIENT_IDS",
    "JWT_IDP_CLIENT_CHECK",
)
CONSOLE_NAMES = ("CONSOLE_LOGIN_ISSUER_URL", "CONSOLE_LOGIN_CALLBACK_URL")
SERVER_NAMES = (*GATEWAY_NAMES, "UMRS_USER_WORK_REQUIRES_RECORD")
WRITE = "Site tokens — write or remove each server's settings in .env"
PIN = (
    "Pin UMRS_PROJECT_STORAGE_KEY once — keeps the sealed project storage "
    "bindings readable when JWT_SECRET changes"
)

NGINX_GOLDEN = """\
GATEWAY_PORT={gateway}
LITELLM_HOST=127.0.0.1
LITELLM_PORT=8001
UMRS_HOST=127.0.0.1
UMRS_PORT={umrs}
A2L_HOST=127.0.0.1
A2L_PORT={umrs}
SIDECAR_HOST=127.0.0.1
SIDECAR_PORT={sidecar}"""
SIDECAR_GOLDEN = """\
GATEWAY_ENVIRONMENT=production
JWT_SECRET=fixture-jwt
UMRS_HANDSHAKE_HMAC_SECRET=fixture-hmac
JWT_ALGORITHM=HS256
JWT_DEFAULT_PROJECT=default
R4_JWT_COOKIE_SECURE=false
JWT_REQUIRE_PROJECT_MEMBERSHIP=false
UMRS_BASE_URL=http://127.0.0.1:{umrs}
UMRS_DOWNLOAD_ACL_TIMEOUT_SEC=5
GATEWAY_PROJECT_MEMBERSHIP=live
GATEWAY_VENUE_ADMIN=off
GATEWAY_MEMBERSHIP_CACHE_TTL_SEC=30
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY=fixture-ak
S3_SECRET_KEY=fixture-sk
S3_BUCKET=fixture-bucket
DATABASE_URL=postgresql://db.test/{site}
PRESIGNED_TTL_SECONDS=3600"""


class _AnsibleLoader(yaml.SafeLoader):
    """SafeLoader that reads Ansible's `!unsafe` scalars as plain text."""


_AnsibleLoader.add_constructor("!unsafe", lambda loader, node: loader.construct_scalar(node))


def _load(path: Path) -> list[dict]:
    return yaml.load(path.read_text(), Loader=_AnsibleLoader)  # noqa: S506 - SafeLoader subclass


def _task(path: Path, name: str) -> dict:
    hits = [task for task in _load(path) if task.get("name") == name]
    assert len(hits) == 1, name
    return hits[0]


# --- rendered gateway files ---------------------------------------------------


def _ports(site: str) -> dict[str, int]:
    index = SITES.index(site)
    return {"umrs": 21000 + index, "gateway": 22000 + index, "sidecar": 23000 + index}


def _inventory(site: str) -> dict:
    ports = _ports(site)
    prefix = f"umrs_front_{site}"
    return {
        f"{prefix}_http_port": ports["umrs"],
        f"{prefix}_gateway_port": ports["gateway"],
        f"{prefix}_gateway_sidecar_port": ports["sidecar"],
        f"{prefix}_gateway_database_url_effective": f"postgresql://db.test/{site}",
        "umrs_front_s3_port": 9000,
        "umrs_front_s3_access_key_effective": "fixture-ak",
        "umrs_front_s3_secret_key_effective": "fixture-sk",
        "umrs_front_gateway_s3_bucket": "fixture-bucket",
        "umrs_front_gateway_jwt_secret_effective": "fixture-jwt",
        "umrs_front_handshake_hmac_secret_effective": "fixture-hmac",
        "umrs_front_gateway_environment": "production",
    }


def _render_gateway(site: str, template: str, token_env: dict | None) -> str:
    """The template with the variables umrs-front.yaml passes for the site."""
    env = jinja2.Environment(trim_blocks=True, undefined=jinja2.ChainableUndefined)  # noqa: S701
    env.filters["mandatory"] = lambda value: value
    includes = [t for t in _load(FRONT) if f"'{site}' in" in str(t.get("when"))]
    passed = next(t for t in includes if "ansible.builtin.include_role" in t)["vars"]
    inventory = _inventory(site)
    values = {k: env.from_string(str(v)).render(inventory) for k, v in passed.items()}
    assert passed["rccs_gateway_token_env"] == f"{{{{ umrs_front_token_env.{site} }}}}"
    values["rccs_gateway_token_env"] = token_env or {}
    return env.from_string((LOGIN / "templates" / template).read_text()).render(values)


@pytest.mark.parametrize("site", SITES)
def test_unset_settings_render_the_files_of_before(site: str) -> None:
    names = {"site": site, **_ports(site)}
    nginx = _render_gateway(site, "gateway-nginx.rccs.env.j2", None)
    # The one intended difference: A2L_PORT was one server's port for all.
    assert [x for x in nginx.splitlines() if not x.startswith("#")] == (
        NGINX_GOLDEN.format(**names).splitlines()
    )
    sidecar = _render_gateway(site, "gateway-sidecar.rccs.env.j2", None)
    assert sidecar == SIDECAR_GOLDEN.format(**names)


def test_the_gateway_file_gets_the_set_values_only() -> None:
    settings = dict.fromkeys(SERVER_NAMES + CONSOLE_NAMES, "value") | {
        "JWT_SITE_KEYS_DIR": "/srv/keys"
    }
    lines = _render_gateway("bdrt", "gateway-sidecar.rccs.env.j2", settings).splitlines()
    before = SIDECAR_GOLDEN.format(site="bdrt", **_ports("bdrt")).splitlines()
    assert [x for x in lines if x not in before] == [
        f"{name}=value" for name in GATEWAY_NAMES + CONSOLE_NAMES
    ]
    assert [x for x in lines if x in before] == before


# --- the server side: .env lines and the Compose mapping -----------------------


def test_compose_maps_each_server_its_own_settings() -> None:
    services = yaml.safe_load(FRONT_COMPOSE.read_text())["services"]
    for site in FRONTS:
        server, prefix = services[f"umrs-server-{site}"], f"UMRS_{site.upper()}"
        for name in SERVER_NAMES:
            line = f"${{{prefix}_{name.removeprefix('UMRS_')}:-}}"
            assert server["environment"][name] == line
        keys = f"{prefix}_JWT_SITE_KEYS_DIR"
        mount = f"${{{keys}:-./site-keys}}:/site-keys${{{keys}:-}}:ro"
        assert mount in server["volumes"]


def test_a_changed_setting_restarts_the_servers() -> None:
    restart = next(t for t in _load(FRONT) if t["name"].startswith("Run start.sh --server"))
    assert _task(FRONT, WRITE)["register"] == "umrs_front_token_env_lines"
    assert "umrs_front_token_env_lines.changed" in str(restart["when"])


def test_the_settings_are_checked_before_anything_changes() -> None:
    plays = yaml.safe_load((ANSIBLE_DIR / "playbooks/umrs-front.yaml").read_text())
    banner, _, check, _ = plays[0]["pre_tasks"]
    assert "ansible.builtin.debug" in banner
    assert check["ansible.builtin.import_role"] == {
        "name": "front_end",
        "tasks_from": "site-tokens.yaml",
    }


def test_the_check_only_reads() -> None:
    for task in _load(SITE_TOKENS):
        modules = {key for key in task if key.startswith("ansible.builtin.")}
        assert modules <= {
            f"ansible.builtin.{m}" for m in ("set_fact", "assert", "stat", "slurp", "command")
        }
        assert task.get("ansible.builtin.command", "id -u") == "id -u"
        assert task["tags"] == ["always"], task["name"]


def test_the_role_resolves_the_settings_before_it_uses_them() -> None:
    names = [task["name"] for task in _load(FRONT)]
    resolve = names.index("Site tokens — resolve and check the per-site token settings")
    assert resolve < names.index("Stat .env") < names.index(WRITE)


# --- templates on every supported ansible-core -----------------------------------

CONDITIONS = ("when", "that", "changed_when", "failed_when", "until")


class _TemplateLoader(yaml.SafeLoader):
    """SafeLoader that drops `!unsafe` scalars: Ansible does not template them."""


_TemplateLoader.add_constructor("!unsafe", lambda *_: None)


def _templates(node: object, condition: bool = False) -> Iterator[str]:
    """Every string Ansible templates; a bare condition as Ansible wraps it."""
    if isinstance(node, dict):
        for key, value in node.items():
            yield from _templates(value, key in CONDITIONS)
    elif isinstance(node, list):
        for value in node:
            yield from _templates(value, condition)
    elif isinstance(node, str):
        yield f"{{% if {node} %}}{{% endif %}}" if condition else node


def _as_before_2_19(env: jinja2.Environment, text: str) -> str:
    """The text ansible-core up to 2.18 gives to Jinja: inside {{ }}, every
    backslash of a string is doubled, so an escaped quote ends the string."""
    out, inside = [], False
    for _, kind, value in env.lex(text):
        inside = kind == "variable_begin" or (inside and kind != "variable_end")
        out.append(value.replace("\\", "\\\\") if inside and kind == "string" else value)
    return "".join(out)


def _template_error(env: jinja2.Environment, text: str) -> str:
    try:
        env.parse(text)
        env.parse(_as_before_2_19(env, text))
    except jinja2.TemplateSyntaxError as exc:
        return f"{exc}: {text}"
    return ""


@pytest.mark.parametrize(
    "path", [FRONT, HPC, SITE_TOKENS, MCP_TOKENS, SIDECAR, ISSUER], ids=lambda p: p.name
)
def test_every_template_parses_on_every_supported_ansible(path: Path) -> None:
    env = jinja2.Environment(extensions=["jinja2.ext.do", "jinja2.ext.loopcontrols"])  # noqa: S701
    tasks = yaml.load(path.read_text(), Loader=_TemplateLoader)  # noqa: S506 - SafeLoader subclass
    texts = [text for text in _templates(tasks) if "{{" in text or "{%" in text]
    assert len(texts) > 10
    assert [error for text in texts if (error := _template_error(env, text))] == []


# --- the content of a key file -----------------------------------------------------

FILTERS = ANSIBLE_DIR / "roles/front_end/filter_plugins"
KEY = {"kty": "OKP", "crv": "Ed25519", "kid": "key-1", "x": "A" * 43}
PRIVATE = "B" * 43


def _problem(content: bytes) -> str:
    check = FilterModule().filters()["site_keys_problem"]
    return check(base64.b64encode(content).decode())


BAD_KEYS = [
    ([], "it has no keys"),
    ({"key-1": KEY}, "it has no keys"),
    (["key-1"], "a key is not an object"),
    ([KEY, {**KEY, "kid": "key-2", "d": PRIVATE}], "a key has a private part"),
    ([{**KEY, "d": None}], "a key has a private part"),
    ([{**KEY, "kty": "EC"}], "a key is not OKP/Ed25519"),
    ([{**KEY, "crv": "X25519"}], "a key is not OKP/Ed25519"),
    ([{**KEY, "kid": ""}], "a key has no kid"),
    ([{**KEY, "kid": 1}], "a key has no kid"),
    ([{k: v for k, v in KEY.items() if k != "x"}], "a key has no usable x"),
    ([{**KEY, "x": "A" * 42}], "a key has no usable x"),
    ([{**KEY, "x": "A" * 42 + "B"}], "a key has no usable x"),
    ([KEY, {**KEY, "x": PRIVATE[:-1] + "A"}], "two keys have the same kid"),
]


@pytest.mark.parametrize(("keys", "problem"), BAD_KEYS)
def test_a_key_file_the_services_refuse_is_named(keys: object, problem: str) -> None:
    found = _problem(json.dumps({"keys": keys}).encode())
    assert found.startswith(problem)
    assert PRIVATE not in found


@pytest.mark.parametrize(
    ("content", "problem"),
    [
        (b"", "it is not JSON"),
        (b'{"keys": [', "it is not JSON"),
        (b"\xff\xfe\xff", "it is not JSON"),
        (b"[" * 200_000, "it is not JSON"),
        (b"[]", "it has no keys"),
    ],
)
def test_a_broken_key_file_is_named(content: bytes, problem: str) -> None:
    assert _problem(content) == problem


def test_a_key_file_with_two_keys_passes() -> None:
    assert _problem(json.dumps({"keys": [KEY, {**KEY, "kid": "key-2"}]}).encode()) == ""


# --- no secret in the output ----------------------------------------------------

SECRET_VALUE = re.compile(
    r"b64decode.*(PASSWORD|SECRET|_KEY)|"
    r"(jwt_secret|hmac_secret|service_key|postgres_password)_effective \}\}|"
    r"(jwt\.secret|litellm\.master_key).*>|> .*(jwt\.secret|master_key)|"
    r"'src': '[^']*(jwt\.secret|master_key|env_file|sidecar\.rccs\.env)",
    re.S,
)
MODULES = ("slurp", "set_fact", "lineinfile", "shell", "template")


def _handles_a_secret(task: dict) -> bool:
    bodies = [task.get(f"ansible.builtin.{m}") for m in MODULES]
    return any(b and SECRET_VALUE.search(str(b) + str(task.get("vars", ""))) for b in bodies)


@pytest.mark.parametrize(
    ("path", "least"), [(FRONT, 9), (HPC, 10), (SIDECAR, 1)], ids=lambda v: getattr(v, "name", "")
)
def test_no_task_that_handles_a_secret_can_print_it(path: Path, least: int) -> None:
    tasks = [task for task in _load(path) if _handles_a_secret(task)]
    assert len(tasks) >= least, [t["name"] for t in tasks]
    assert [t["name"] for t in tasks if t.get("no_log") is not True] == []


# --- the real tasks, run on localhost --------------------------------------------


def _working_ansible() -> str | None:
    path = shutil.which("ansible-playbook")
    if not path:
        return None
    probe = subprocess.run([path, "--version"], capture_output=True, timeout=60, check=False)
    return path if probe.returncode == 0 else None


ANSIBLE = _working_ansible()
if ANSIBLE is None and os.environ.get("R4_REQUIRE_ANSIBLE"):  # the CI step for these tests
    raise RuntimeError("R4_REQUIRE_ANSIBLE is set, and there is no working ansible-playbook")
needs_ansible = pytest.mark.skipif(ANSIBLE is None, reason="no working ansible-playbook")

FAKE_PODMAN = """#!/bin/sh
printf '%s\\n' "$@" > "$PODMAN_ARGS"
"""


def _play(root: Path, tasks: list[dict], variables: dict) -> subprocess.CompletedProcess[str]:
    podman = root / "bin/podman"
    podman.parent.mkdir(exist_ok=True)
    podman.write_text(FAKE_PODMAN)
    podman.chmod(0o755)
    play = {"hosts": "localhost", "connection": "local", "gather_facts": False}
    play |= {"vars": variables, "tasks": tasks}
    (root / "play.yaml").write_text(yaml.safe_dump([play], sort_keys=False))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "ANSIBLE_"))}
    env |= {
        "HOME": str(root),
        "PATH": f"{podman.parent}{os.pathsep}{os.environ['PATH']}",
        "PODMAN_ARGS": str(root / "podman.args"),
        "ANSIBLE_NOCOLOR": "1",
        "ANSIBLE_FILTER_PLUGINS": str(FILTERS),
    }
    return subprocess.run(
        [str(ANSIBLE), "-i", "localhost,", "--diff", "-v", str(root / "play.yaml")],
        cwd=root,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=300,
    )


def _ok(result: subprocess.CompletedProcess[str]) -> str:
    assert result.returncode == 0, result.stdout[-4000:] + result.stderr[-2000:]
    return result.stdout


def _refused(root: Path, result: subprocess.CompletedProcess[str], named: str) -> None:
    """The play failed with this reason and changed nothing."""
    output = " ".join(result.stdout.split())
    assert result.returncode != 0
    assert named in output and "Nothing was changed" in output
    assert "changed=0" in output
    assert (root / "front.env").read_text() == "KEEP=1\n"


def _key_file(root: Path, name: str = "site.json", keys: object = (KEY,)) -> Path:
    path = root / "keys" / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps({"keys": keys}))
    path.chmod(0o644)
    return path


def _site(root: Path, **changes: object) -> dict:
    """A complete set for site alpha; beta-two has none. None drops a key."""
    values: dict[str, object] = {
        "jwt_site_keys_file": str(_key_file(root)),
        "jwt_site_name": "alpha-site",
        "jwt_site_issuer": "https://issuer.test/login",
        **changes,
    }
    keys = {f"umrs_front_alpha_{k}": v for k, v in values.items() if v is not None}
    return {"umrs_front_clusters": ["alpha", "beta-two"], **keys}


def _resolve(
    root: Path, variables: dict, before: tuple[dict, ...] = ()
) -> subprocess.CompletedProcess[str]:
    env_file = root / "front.env"
    if not env_file.exists():
        env_file.write_text("KEEP=1\n")
    write = _task(FRONT, WRITE)
    variables = {
        **variables,
        "umrs_front_env_file": str(env_file),
        "umrs_front_cluster_roster": ["alpha", "beta-two"],
    }
    return _play(root, [*before, *_load(SITE_TOKENS), *_load(SITE_TOKENS), write], variables)


@needs_ansible
def test_unset_settings_leave_the_env_file_alone(tmp_path: Path) -> None:
    variables = {"umrs_front_clusters": ["alpha", "beta-two"]}
    # A key left empty in the inventory is an unset one.
    variables["umrs_front_alpha_jwt_site_name"] = None
    out = _ok(_resolve(tmp_path, variables))
    assert (tmp_path / "front.env").read_text() == "KEEP=1\n"
    assert "changed=0" in out


@needs_ansible
def test_a_site_gets_its_own_lines_and_loses_them_when_unset(tmp_path: Path) -> None:
    options = {
        "jwt_site_max_ttl_sec": 3600,
        "jwt_legacy_hs256": "report",
        "jwt_idp_direct": "refuse",
        "jwt_idp_client_ids": "app-a,app-b",
        "jwt_idp_client_check": "enforce",
        "user_work_requires_record": "report",
    }
    _ok(_resolve(tmp_path, _site(tmp_path, **options)))
    keys = _key_file(tmp_path)
    lines = (tmp_path / "front.env").read_text().splitlines()
    assert sorted(lines) == sorted(
        [
            "KEEP=1",
            f"UMRS_ALPHA_JWT_SITE_KEYS_FILE=/site-keys{keys}",
            f"UMRS_ALPHA_JWT_SITE_KEYS_DIR={keys.parent}",
            "UMRS_ALPHA_JWT_SITE_NAME=alpha-site",
            "UMRS_ALPHA_JWT_SITE_ISSUER=https://issuer.test/login",
            "UMRS_ALPHA_JWT_SITE_MAX_TTL_SEC=3600",
            "UMRS_ALPHA_JWT_LEGACY_HS256=report",
            "UMRS_ALPHA_JWT_IDP_DIRECT=refuse",
            "UMRS_ALPHA_JWT_IDP_CLIENT_IDS=app-a,app-b",
            "UMRS_ALPHA_JWT_IDP_CLIENT_CHECK=enforce",
            "UMRS_ALPHA_USER_WORK_REQUIRES_RECORD=report",
        ]
    )
    _ok(_resolve(tmp_path, {"umrs_front_clusters": '["alpha", "beta-two"]'}))
    assert (tmp_path / "front.env").read_text() == "KEEP=1\n"


CONSOLE = {
    "console_login_issuer_url": "https://login.test/umrs-login",
    "console_login_callback_url": "https://alpha.test/auth/web-login/callback",
}
NO_SITE = dict.fromkeys(("jwt_site_keys_file", "jwt_site_name", "jwt_site_issuer"))


@needs_ansible
def test_the_console_login_goes_to_the_gateway_and_not_to_the_server(tmp_path: Path) -> None:
    """A line in .env would restart the servers, which do not know it."""
    out = _ok(_resolve(tmp_path, _site(tmp_path, jwt_site_max_ttl_sec="0000000060", **CONSOLE)))
    for name, value in zip(CONSOLE_NAMES, CONSOLE.values(), strict=True):
        assert f'"{name}": "{value}"' in out
    lines = (tmp_path / "front.env").read_text()
    assert "CONSOLE_LOGIN" not in lines
    assert "UMRS_ALPHA_JWT_SITE_NAME=alpha-site" in lines


@needs_ansible
@pytest.mark.parametrize(
    ("changes", "named"),
    [
        ({"jwt_site_name": None}, "are set together"),
        ({"jwt_site_name": ""}, "are set together"),
        ({"jwt_site_issuer": None}, "are set together"),
        ({"jwt_site_keys_file": None}, "are set together"),
        ({"jwt_site_keys_file": "/srv/absent/site.json"}, "not a regular file"),
        ({"jwt_site_keys_file": "/srv/../site.json"}, "umrs_front_alpha_jwt_site_keys_file"),
        ({"jwt_site_name": "a b"}, "umrs_front_alpha_jwt_site_name"),
        ({"jwt_site_max_ttl_sec": "31d"}, "umrs_front_alpha_jwt_site_max_ttl_sec"),
        ({"jwt_site_max_ttl_sec": "1" * 11}, "umrs_front_alpha_jwt_site_max_ttl_sec"),
        ({"jwt_site_max_ttl_sec": "00"}, "umrs_front_alpha_jwt_site_max_ttl_sec"),
        ({"console_login_issuer_url": CONSOLE["console_login_issuer_url"]}, "need each other"),
        ({**CONSOLE, "jwt_site_name": "alpha-site,b"}, "one jwt_site_name"),
        ({**CONSOLE, **NO_SITE}, "one jwt_site_name"),
        (
            {**CONSOLE, "console_login_issuer_url": "http://login.test/umrs"},
            "umrs_front_alpha_console_login_issuer_url",
        ),
        (
            {**CONSOLE, "console_login_callback_url": "https://a.test/x/auth/web-login/callback"},
            "umrs_front_alpha_console_login_callback_url",
        ),
        ({"jwt_legacy_hs256": "refused"}, "umrs_front_alpha_jwt_legacy_hs256"),
        ({"jwt_idp_direct": False}, "umrs_front_alpha_jwt_idp_direct"),
        ({"jwt_idp_client_check": "report"}, "needs"),
        ({"user_work_requires_record": "enforced"}, "umrs_front_alpha_user_work_requires_record"),
    ],
)
def test_a_wrong_setting_stops_the_play_before_a_change(
    tmp_path: Path, changes: dict, named: str
) -> None:
    _refused(tmp_path, _resolve(tmp_path, _site(tmp_path, **changes)), named)


@needs_ansible
@pytest.mark.parametrize(
    ("keys", "named"),
    [
        ([], "it has no keys"),
        ([{**KEY, "d": PRIVATE}], "a key has a private part"),
        ([KEY, KEY], "two keys have the same kid"),
    ],
)
def test_a_wrong_key_file_stops_the_play_and_is_not_shown(
    tmp_path: Path, keys: list, named: str
) -> None:
    path = _key_file(tmp_path, "wrong.json", keys)
    result = _resolve(tmp_path, _site(tmp_path, jwt_site_keys_file=str(path)))
    _refused(tmp_path, result, named)
    output = result.stdout + result.stderr
    assert PRIVATE not in output
    assert base64.b64encode(path.read_bytes()).decode() not in output


@needs_ansible
@pytest.mark.parametrize(
    ("other", "shared"), [("alpha-site", "alpha-site"), ("x,b", "b"), ("Alpha-site,x", "")]
)
def test_a_site_name_belongs_to_one_site(tmp_path: Path, other: str, shared: str) -> None:
    variables = _site(tmp_path, jwt_site_name="alpha-site,b")
    keys = _key_file(tmp_path, "beta.json", [{**KEY, "kid": "key-2"}])
    variables |= {
        "umrs_front_beta_two_jwt_site_keys_file": str(keys),
        "umrs_front_beta_two_jwt_site_name": other,
        "umrs_front_beta_two_jwt_site_issuer": "https://issuer.test/login",
    }
    result = _resolve(tmp_path, variables)
    if shared:
        _refused(tmp_path, result, f"configured with the site name {shared} (")
    else:
        _ok(result)


@needs_ansible
@pytest.mark.parametrize(
    ("selinux", "owner", "refused"),
    [("enabled", False, True), ("enabled", True, False), ("disabled", False, False)],
)
def test_selinux_needs_a_key_directory_of_the_deploy_user(
    tmp_path: Path, selinux: str, owner: bool, refused: bool
) -> None:
    fake_id = tmp_path / "bin/id"
    fake_id.parent.mkdir()
    fake_id.write_text(f"#!/bin/sh\necho {os.getuid() if owner else os.getuid() + 1}\n")
    fake_id.chmod(0o755)
    fact = {"selinux": {"status": selinux}, "cacheable": True}  # ansible_facts.selinux
    result = _resolve(tmp_path, _site(tmp_path), ({"ansible.builtin.set_fact": fact},))
    if refused:
        _refused(tmp_path, result, "does not belong to the deploy user")
    else:
        _ok(result)


@needs_ansible
@pytest.mark.parametrize("configured", [True, False])
def test_the_gateway_mounts_the_directory_of_the_key_file(tmp_path: Path, configured: bool) -> None:
    create = _task(SIDECAR, "Create auth sidecar container on loopback")
    variables = {
        "rccs_gateway_sidecar_container": "gw",
        "rccs_gateway_env_dir": "/srv/env",
        "rccs_gateway_sidecar_image": "image",
        "rccs_gateway_sidecar_port_eff": 8083,
        "rccs_gateway_sidecar_exists": False,
    }
    if configured:
        variables["rccs_gateway_token_env"] = {"JWT_SITE_KEYS_DIR": "/srv/keys"}
    _ok(_play(tmp_path, [create], variables))
    args = " ".join((tmp_path / "podman.args").read_text().split())
    mount = "--volume /srv/keys:/site-keys/srv/keys:ro,z " if configured else ""
    assert args == (
        "create --name gw --network host --restart=unless-stopped "
        f"--env-file /srv/env/gateway-sidecar.env {mount}image "
        "python -m uvicorn main:app --host 127.0.0.1 --port 8083"
    )


# --- the project storage key --------------------------------------------------------

PERSIST = {
    FRONT: "Persist umrs-front Gateway JWT secret into .env",
    HPC: "Persist RCCS Gateway JWT secret into harness .env",
}
SLURP = {
    FRONT: "Slurp umrs-front .env for gateway secrets",
    HPC: "Slurp RCCS harness .env for gateway defaults",
}


def _converge_secret(root: Path, path: Path, secret: str) -> tuple[dict[str, str], str]:
    """Read .env, pin the storage key and persist the JWT secret, as the role does."""
    env_file = root / "front.env"
    variables = {
        "umrs_front_env_file": str(env_file),
        "rccs_harness_env_file": str(env_file),
        "umrs_front_gateway_jwt_secret_effective": secret,
        "rccs_gateway_jwt_secret_effective": secret,
    }
    names = (SLURP[path], PIN, PERSIST[path])
    out = _ok(_play(root, [_task(path, name) for name in names], variables))
    pairs = [line.partition("=") for line in env_file.read_text().splitlines()]
    return {key: value for key, _, value in pairs}, out


@needs_ansible
@pytest.mark.parametrize("path", [FRONT, HPC], ids=lambda p: p.name)
@pytest.mark.parametrize(
    ("before", "pinned"),
    [
        ("JWT_SECRET=in-use-1\n", "in-use-1"),
        ("JWT_SECRET='in-use-1'\n", "'in-use-1'"),  # the same text parses to the same value
        ("JWT_SECRET=stale\nJWT_SECRET=in-use-1\n", "in-use-1"),
        ("UMRS_PROJECT_STORAGE_KEY=\nJWT_SECRET=in-use-1\n", "in-use-1"),  # empty is unset
        ('UMRS_PROJECT_STORAGE_KEY= "" \nJWT_SECRET=in-use-1\n', "in-use-1"),
        ("UMRS_PROJECT_STORAGE_KEY=''\nJWT_SECRET=in-use-1\n", "in-use-1"),
        ("UMRS_PROJECT_STORAGE_KEY=own-key\nJWT_SECRET=in-use-1\n", "own-key"),
        ("OTHER=1\n", "next-2"),  # a new installation: nothing is sealed yet
    ],
)
def test_the_storage_key_is_pinned_once(
    tmp_path: Path, path: Path, before: str, pinned: str
) -> None:
    (tmp_path / "front.env").write_text(before)
    env, first = _converge_secret(tmp_path, path, "next-2")
    assert env["UMRS_PROJECT_STORAGE_KEY"] == pinned
    assert env["JWT_SECRET"] == "next-2"
    env, second = _converge_secret(tmp_path, path, "later-3")
    assert env["UMRS_PROJECT_STORAGE_KEY"] == pinned
    assert env["JWT_SECRET"] == "later-3"
    # --diff -v, and the slurped file would be base64: no task shows a result.
    for secret in ("in-use-1", "next-2", "later-3", "own-key", '"content"'):
        assert secret not in first + second


@pytest.mark.parametrize("path", [FRONT, HPC], ids=lambda p: p.name)
def test_the_pin_reads_the_secret_before_it_is_replaced(path: Path) -> None:
    names = [task["name"] for task in _load(path)]
    assert names.index(SLURP[path]) < names.index(PIN) == names.index(PERSIST[path]) - 1
