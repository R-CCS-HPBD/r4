"""One service token per site for the default MCP servers (ADR-137 D-7, 2026-12-25).

* Unset, the unit is what it was and the shared token is minted as before.
* A file that is missing, empty, open to others, expired or of another site
  stops the play before it changes anything.
* No token is in an argument, in the unit or in the output.

What the launcher sends where is tested in
mcp-servers/tests/test_frontend_default_mcp_registration.py. The ansible tests
run the real tasks on localhost against scratch files.
"""

from __future__ import annotations

import base64
import json
import subprocess
import time
from pathlib import Path

import jinja2
import pytest
import yaml
from test_site_token_wiring import ANSIBLE_DIR, FRONT, _load, _ok, _play, _task, needs_ansible

ROLE = ANSIBLE_DIR / "roles/front_end"
TOKENS = ROLE / "tasks/default-mcp-tokens.yaml"
UNIT = ROLE / "templates/default-mcp/umrs-default-mcp.service.j2"
MINT = "Default MCP — mint the registration token (host-local, no_log)"
REMOVE = "Default MCP — remove the shared registration token no gateway needs (no_log)"
NOTE = "Default MCP — note when the registration token could not be minted"
SUMMARY = "Default MCP — registration summary"
RESTART = "Default MCP — enable and (re)start umrs-default-mcp.service"
DAY = 86400
NOW = int(time.time())  # one value, so that the same call gives the same token
EXEC_GOLDEN = (
    "ExecStart=/usr/bin/python3 /srv/code/mcp-servers/scripts/frontend_default_mcp.py "
    "--repo-root /srv/code --gateway-ports 41000,41004 "
    '--packages "platform-tools,rag-search,knowledge-tools"'
)


def _part(data: object) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


def _token(site: str = "alpha-site", days: float = 20) -> str:
    claims = {"aud": site, "sub": "svc", "exp": int(NOW + days * DAY)}
    return f"{_part({'typ': 'umrs-site+jwt', 'alg': 'EdDSA'})}.{_part(claims)}.c2lnbmF0dXJl"


def _file(root: Path, name: str, text: str, mode: int = 0o600) -> Path:
    path = root / f"{name}.token"
    path.write_text(text)
    path.chmod(mode)
    return path


# --- the unit and the order ---------------------------------------------------------


def _unit(args: list[str] | None) -> str:
    env = jinja2.Environment(trim_blocks=True, keep_trailing_newline=True)  # noqa: S701
    env.filters |= {"mandatory": lambda v: v, "bool": bool, "regex_replace": lambda v, *_: v}
    values = {
        "umrs_front_repo_path": "/srv/code",
        "umrs_front_default_mcp_gateway_url": "http://127.0.0.1:41000",
        "umrs_front_default_mcp_gateway_ports": [41000, 41004],
    }
    if args is not None:
        values["umrs_front_default_mcp_token_args"] = args
    return env.from_string(UNIT.read_text()).render(values)


def test_unset_settings_render_the_unit_of_before() -> None:
    assert _unit(None) == _unit([])
    assert f"\n{EXEC_GOLDEN}\nTimeoutStartSec=300\n" in _unit(None)
    assert f"\n{EXEC_GOLDEN} --site-token x\n" in _unit(["--site-token x"])


def test_the_files_are_checked_before_anything_changes() -> None:
    play = yaml.safe_load((ANSIBLE_DIR / "playbooks/umrs-front.yaml").read_text())[0]
    assert play["pre_tasks"][-1]["ansible.builtin.import_role"] == {
        "name": "front_end",
        "tasks_from": TOKENS.name,
    }
    names = [task["name"] for task in _load(FRONT)]
    check = names.index("Default MCP tokens — resolve and check the token file of each site")
    assert check < names.index("Stat .env") < names.index(MINT) < names.index(RESTART)
    assert _load(FRONT)[check]["ansible.builtin.import_tasks"] == TOKENS.name


# --- the real tasks, run on localhost ----------------------------------------------------

SHOW = "ARGS=[{{ umrs_front_default_mcp_token_args | join(' ') }}] SHARED={{ umrs_front_default_mcp_shared_token }}"


def _site(root: Path, label: str, name: str, port: int, file: object = None) -> dict:
    path = file or _file(root, label, _token(name))
    key = f"umrs_front_{label}"
    return {
        f"{key}_default_mcp_token_file": str(path),
        f"{key}_gateway_port": port,
        f"{key}_jwt_site_name": name,
    }


def _resolve(root: Path, settings: dict, extra: list[dict] | None = None):
    variables = {
        "role_path": str(ROLE),
        "umrs_front_default_mcp_enabled": True,
        "umrs_front_default_mcp_gateway_url": "http://127.0.0.1:41000",
        "umrs_front_default_mcp_gateway_ports": [41000, 41004],
        **settings,
    }
    show = {"ansible.builtin.debug": {"msg": SHOW}}
    tasks = [*_load(TOKENS), *_load(TOKENS), show, *(extra or [])]
    return _play(root, tasks, variables)


def _refused(result: subprocess.CompletedProcess[str], named: str) -> None:
    output = " ".join(result.stdout.replace("\\n", " ").split())
    assert result.returncode != 0
    assert named in output and "Nothing was changed" in output and "changed=0" in output


@needs_ansible
@pytest.mark.parametrize("ports", [[41000, 41004], "41000, 41004"])
def test_the_play_gives_each_port_its_file(tmp_path: Path, ports: object) -> None:
    alpha = _site(tmp_path, "alpha", "alpha-site", 41000)
    beta = _site(tmp_path, "beta_two", "beta-site,b", 41004, _file(tmp_path, "b", _token("b")))
    settings = {**alpha, "umrs_front_default_mcp_gateway_ports": ports}
    out = _ok(_resolve(tmp_path, settings))
    first = f"--site-token 41000=alpha-site={tmp_path}/alpha.token"
    assert f"ARGS=[{first}] SHARED=True" in out
    settings |= {**beta, "umrs_front_default_mcp_tools_token_file": "~/alpha.token"}
    out = _ok(_resolve(tmp_path, settings))
    second = f"--site-token 41004=beta-site,b={tmp_path}/b.token"
    assert f"ARGS=[{first} {second} --tools-token alpha-site=~/alpha.token] SHARED=False" in out
    assert "changed=0" in out and "the token in" not in out
    assert _token() not in out and _token("b") not in out


@needs_ansible
def test_unset_settings_check_nothing_and_keep_the_shared_token(tmp_path: Path) -> None:
    unset = {
        "umrs_front_alpha_default_mcp_token_file": None,
        "umrs_front_default_mcp_tools_token_file": None,
    }
    assert "ARGS=[] SHARED=True" in _ok(_resolve(tmp_path, unset))


@needs_ansible
def test_the_play_warns_before_a_token_ends(tmp_path: Path) -> None:
    path = _file(tmp_path, "a", _token(days=3))
    out = _ok(_resolve(tmp_path, _site(tmp_path, "alpha", "alpha-site", 41000, path)))
    assert f"WARNING: the token in {path} for site alpha-site ends in 3.0 days" in out


@needs_ansible
@pytest.mark.parametrize(
    ("change", "named"),
    [
        ({"umrs_front_alpha_default_mcp_token_file": "relative.token"}, "an absolute path"),
        ({"umrs_front_alpha_default_mcp_token_file": "/srv/../a"}, "an absolute path"),
        ({"umrs_front_alpha_default_mcp_token_file": "/srv/a b"}, "an absolute path"),
        ({"umrs_front_alpha_jwt_site_name": None}, "alpha: the token file"),
        ({"umrs_front_alpha_gateway_port": 41999}, "alpha: the token file"),
        ({"umrs_front_alpah_default_mcp_token_file": "/srv/a"}, "alpah: the token file"),
        (
            {
                "umrs_front_default_mcp_tools_token_file": "/srv/a",
                "umrs_front_default_mcp_gateway_url": "https://gateway.test/alpha",
            },
            "umrs_front_default_mcp_tools_token_file: the token file",
        ),
        (
            {
                "umrs_front_default_mcp_tools_token_file": "/srv/a",
                "umrs_front_default_mcp_gateway_url": "http://127.0.0.1:41999",
            },
            "umrs_front_default_mcp_tools_token_file: the token file",
        ),
        ({"umrs_front_alpha_default_mcp_token_file": "/nonexistent/a"}, "it cannot be read"),
    ],
)
def test_a_wrong_setting_stops_the_play(tmp_path: Path, change: dict, named: str) -> None:
    settings = {**_site(tmp_path, "alpha", "alpha-site", 41000), **change}
    _refused(_resolve(tmp_path, settings), named)


@needs_ansible
@pytest.mark.parametrize("beta_has_a_file", [True, False])
@pytest.mark.parametrize("tools_only", [True, False])
def test_one_port_for_two_sites_stops_the_play(
    tmp_path: Path, beta_has_a_file: bool, tools_only: bool
) -> None:
    settings = _site(tmp_path, "alpha", "alpha-site", 41000)
    beta = _site(tmp_path, "beta", "beta-site", 41000)
    if not beta_has_a_file:
        del beta["umrs_front_beta_default_mcp_token_file"]
    if tools_only:
        path = settings.pop("umrs_front_alpha_default_mcp_token_file")
        settings["umrs_front_default_mcp_tools_token_file"] = path
    named = "umrs_front_alpha_gateway_port and umrs_front_beta_gateway_port are both 41000"
    _refused(_resolve(tmp_path, {**settings, **beta}), named)


@needs_ansible
def test_the_tools_gateway_need_not_be_a_registration_port(tmp_path: Path) -> None:
    settings = _site(tmp_path, "alpha", "alpha-site", 41000)
    path = settings.pop("umrs_front_alpha_default_mcp_token_file")
    settings |= {
        "umrs_front_default_mcp_tools_token_file": path,
        "umrs_front_default_mcp_gateway_ports": [41004],
    }
    assert f"ARGS=[--tools-token alpha-site={path}] SHARED=True" in _ok(
        _resolve(tmp_path, settings)
    )


@needs_ansible
def test_the_way_round_an_unusable_file_is_named(tmp_path: Path) -> None:
    way = "-e umrs_front_default_mcp_enabled=false"
    path = _file(tmp_path, "a", _token(days=-1))
    _refused(_resolve(tmp_path, _site(tmp_path, "alpha", "alpha-site", 41000, path)), way)
    assert way in (ANSIBLE_DIR / "README.md").read_text()


@needs_ansible
@pytest.mark.parametrize("with_file", [True, False])
def test_a_missing_shared_token_is_explained(tmp_path: Path, with_file: bool) -> None:
    settings = _site(tmp_path, "alpha", "alpha-site", 41000) if with_file else {}
    settings |= {
        "default_mcp_register_container": "umrs-server-alpha",
        "default_mcp_register_jwt": {"rc": 1},
        "default_mcp_runtime": {"stat": {"exists": True}},
        "default_mcp_exit": {"stdout": "3"},
    }
    out = _ok(_resolve(tmp_path, settings, [_task(FRONT, NOTE), _task(FRONT, SUMMARY)]))
    assert ("otherwise a gateway without a token file is not registered" in out) is with_file
    assert ("or a gateway without a file has no shared token" in out) is with_file
    old = "(umrs-server-alpha admin CLI rc=1); the launcher falls back to R4_GATEWAY_TOKEN"
    assert (old in out) is not with_file
    assert ("registered — provision R4_GATEWAY_TOKEN in" in out) is not with_file


@needs_ansible
def test_a_token_of_another_site_stops_the_play_and_is_not_shown(tmp_path: Path) -> None:
    path = _file(tmp_path, "a", _token("beta-site"))
    result = _resolve(tmp_path, _site(tmp_path, "alpha", "alpha-site", 41000, path))
    _refused(result, "its token is for the site beta-site")
    assert path.read_text() not in result.stdout + result.stderr


@needs_ansible
@pytest.mark.parametrize("both", [True, False])
def test_the_shared_token_goes_when_no_gateway_needs_it(tmp_path: Path, both: bool) -> None:
    env_file = tmp_path / ".config/umrs/default-mcp.env"
    env_file.parent.mkdir(parents=True)
    env_file.write_text("R4_GATEWAY_TOKEN=own\nUMRS_MCP_REGISTER_TOKEN=shared\n")
    settings = _site(tmp_path, "alpha", "alpha-site", 41000)
    if both:
        settings |= _site(tmp_path, "beta", "beta-site", 41004)
    settings |= {
        "default_mcp_user_home": str(tmp_path),
        "default_mcp_user_uid": "1",
        "default_mcp_register_container": "umrs-server-alpha",
        "default_mcp_runtime": {"stat": {"exists": True}},
    }
    out = _ok(_resolve(tmp_path, settings, [_task(FRONT, MINT), _task(FRONT, REMOVE)]))
    assert (tmp_path / "podman.args").exists() is not both
    assert ("UMRS_MCP_REGISTER_TOKEN" in env_file.read_text()) is not both
    assert env_file.read_text().startswith("R4_GATEWAY_TOKEN=own\n")
    assert "shared\n" not in out
