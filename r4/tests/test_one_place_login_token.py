"""An OIDC login's token is stored in one place (ADR-137, slice ST-5, 2026-12-23).

``tokens.json`` holds it; the platform row names the login
(``login_profile``) and no other file holds the token, so the newest one is
the one sent. A pasted key keeps its files. Another source or profile never
receives the token.
"""

from __future__ import annotations

import base64
import io
import json
import time
from argparse import ArgumentParser
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import pytest

from r4._cli import _helpers
from r4._cli import login as login_command

A_URL = "https://a.example/one"
B_URL = "https://a.example/two"
INTERNAL_URL = "http://internal.example:8080"
OLD, NEW, KEY = "OIDC-TOKEN-OLD", "OIDC-TOKEN-NEW", "PASTED-KEY"

OIDC = ("--oidc", "--oidc-issuer", "https://idp.example", "--oidc-client-id", "test-client")

_ENV = ("R4_API_KEY", "R4_GATEWAY_URL", "R4_PROFILE", "R4_SOURCE", "R4_OIDC_ISSUER")


#: The login's network steps, which ``home`` replaces.
REAL_VERIFY = login_command._verify_identity_via_whoami
REAL_BOOTSTRAP = login_command._try_zmq_session_bootstrap_with_profile
REAL_STEPS = {
    (module, name): getattr(module, name)
    for module, name in (
        (login_command, "_verify_identity_via_whoami"),
        (login_command, "_autodiscover_zmq_ports"),
        (login_command, "_try_zmq_session_bootstrap_with_profile"),
        (login_command, "_sync_projects_from_server"),
        (_helpers, "_try_zmq_session_bootstrap"),
    )
}


@pytest.fixture
def home(tmp_path, monkeypatch):
    """An isolated config home; the login's network steps do nothing."""
    import r4.auth
    import r4.config
    from r4._cli import login

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("UMRS_CONFIG", str(tmp_path / "umrs"))
    monkeypatch.setenv("R4_USE_UMRS_TRANSPORT", "0")
    monkeypatch.chdir(tmp_path)
    for name in _ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(r4.config, "_config", None)
    monkeypatch.setattr(r4.auth, "_auth_manager", None)
    monkeypatch.setattr(login, "_verify_identity_via_whoami", lambda *_a: "unverified")
    monkeypatch.setattr(_helpers, "_try_zmq_session_bootstrap", lambda *a, **k: None)
    for name in (
        "_autodiscover_zmq_ports",
        "_try_zmq_session_bootstrap_with_profile",
        "_sync_projects_from_server",
    ):
        monkeypatch.setattr(login, name, lambda *a, **k: None)
    return tmp_path


def _store_token(token: str, profile: str = "default", ends_in: float = 3600) -> None:
    from r4.auth import TokenInfo, TokenStore

    TokenStore().save(TokenInfo(token, expires_at=time.time() + ends_in), profile)


def _jwt(**claims) -> str:
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"e30.{body}.sig"


def _alice(login: int) -> str:
    return _jwt(sub="alice", jti=login)


def _login(monkeypatch, *argv: str, token: str = OLD, stdin: str = "") -> int:
    from r4 import oidc
    from r4._cli.auth import AuthCommand
    from r4._cli.login import LoginCommand
    from r4.auth import TokenInfo

    def provider_login(auth, *, gateway_url=None, **_kwargs):
        monkeypatch.setattr(oidc, "asked_gateway", gateway_url, raising=False)
        info = TokenInfo(token, expires_at=time.time() + 3600)
        auth.save_token(info)
        return oidc.OIDCLoginResult(success=True, token=info)

    monkeypatch.setattr(oidc, "oidc_login", provider_login)
    monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    parser = ArgumentParser(prog="r4")
    AuthCommand().register(parser.add_subparsers(dest="command"))
    return LoginCommand().handle(parser.parse_args(["auth", "login", *argv]))


def _holders(root, secret: str) -> list[str]:
    files = (p for p in root.rglob("*") if p.is_file())
    return sorted(str(p.relative_to(root)) for p in files if secret in p.read_text())


def _sent(config=None) -> str | None:
    from r4._http import HTTPCore
    from r4.config import Config

    return HTTPCore(config or Config.from_env()).build_headers().get("Authorization")


def _row(name: str, url: str, **fields) -> None:
    from r4.source import Source, get_source_store, sync_umrs_token

    source = Source(name=name, kind="platform", url=url, **fields)
    get_source_store().add(source)
    sync_umrs_token(source)


def _recorded(profile: str, url: str, **fields) -> None:
    from r4.config import ProfileConfigStore

    ProfileConfigStore().save(profile, gateway_url=url, login_gateway_url=url, **fields)


def _old_login(name: str = "site1") -> None:
    """The files an OIDC login under profile ``name`` left before this change."""
    from r4.source import get_source_store

    _recorded(name, A_URL)
    _store_token(OLD, name)
    _row(name, A_URL, api_key=OLD)
    get_source_store().set_active(name)


@pytest.mark.parametrize("profile", ["default", "site1"])
def test_an_oidc_login_leaves_no_copy(home, monkeypatch, profile):
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, "--profile", profile) == 0
    assert _holders(home, OLD) == ["r4/tokens.json"]
    assert _sent() == f"Bearer {OLD}"


@pytest.mark.parametrize("profile", ["default", "site1"])
def test_the_newer_token_is_the_one_sent(home, monkeypatch, profile):
    """Also by a config, and a model client, built before it was stored."""
    from r4.config import Config
    from r4.models import ModelClient

    old, new = _alice(1), _alice(2)
    login = (*OIDC, "--gateway-url", A_URL, "--profile", profile)
    assert _login(monkeypatch, *login, token=old) == 0
    running = Config.from_env()
    assert _sent(running) == f"Bearer {old}"
    _store_token(new, profile)
    assert _sent(running) == f"Bearer {new}"
    assert _sent() == f"Bearer {new}"
    assert ModelClient(running)._build_headers()["Authorization"] == f"Bearer {new}"


def test_a_login_onto_a_row_of_another_name_serves_that_row(home, monkeypatch):
    """A login updates the row already at its URL, whatever its name."""
    from r4.source import get_source_store
    from r4.source_context import credential_for

    _row("lab", A_URL)
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, "--profile", "mine") == 0
    row = get_source_store().get("lab")
    assert (row.api_key, row.login_profile, credential_for(row)) == (None, "mine", OLD)


def test_old_copies_are_cleaned_once(home):
    from r4.config import Config
    from r4.source import get_source_store

    _old_login()
    assert len(_holders(home, OLD)) == 3  # tokens.json, sources.json, site.token
    assert _sent() == f"Bearer {OLD}"
    assert _holders(home, OLD) == ["r4/tokens.json"]
    assert get_source_store().get("site1").login_profile == "site1"
    before = (home / "r4" / "sources.json").stat().st_mtime_ns
    Config.from_env()
    assert (home / "r4" / "sources.json").stat().st_mtime_ns == before


def test_saving_a_newer_token_first_drops_the_copies_of_the_old_one(home):
    from r4.auth import AuthManager, TokenInfo

    _old_login()
    AuthManager(profile="site1").save_token(TokenInfo(NEW, expires_at=time.time() + 3600))
    assert _holders(home, OLD) == []
    assert _sent() == f"Bearer {NEW}"


def test_a_pasted_key_keeps_its_files(home, monkeypatch):
    code = _login(monkeypatch, "--api-key-stdin", "--gateway-url", A_URL, stdin=KEY)
    assert code == 0
    assert _holders(home, KEY) == [
        "r4/config.json",
        "r4/sources.json",
        "umrs/connections/default.token",
    ]
    assert "login_profile" not in (home / "r4" / "sources.json").read_text()
    assert _sent() == f"Bearer {KEY}"


def test_a_pasted_key_replaces_an_oidc_login(home, monkeypatch):
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    assert _login(monkeypatch, "--api-key-stdin", "--gateway-url", A_URL, stdin=KEY) == 0
    assert _sent() == f"Bearer {KEY}"
    rows = json.loads((home / "r4" / "sources.json").read_text())["sources"]
    assert [(r["api_key"], "login_profile" in r) for r in rows] == [(KEY, False)]


def test_an_explicit_key_wins_over_the_login(home):
    from r4.client import Client
    from r4.config import Config

    _old_login()
    client = Client(config=Config.from_env(), api_key=KEY)
    assert _sent(client._config) == f"Bearer {KEY}"


# ------------------------------------------------------------- isolation ---


def test_a_row_moved_to_another_deployment_gets_no_token(home):
    _recorded("site1", A_URL)
    _store_token(OLD, "site1")
    _row("site1", B_URL, login_profile="site1")
    from r4.source import get_source_store

    get_source_store().set_active("site1")
    assert _sent() is None


def test_an_ended_login_is_not_replaced_by_the_profiles_own(home):
    """Same deployment, two users: the row's user never becomes the profile's."""
    from r4.config import Config
    from r4.source import get_source_store
    from r4.source_context import config_for_source

    _recorded("default", A_URL, api_key=KEY)
    _recorded("site1", A_URL)
    _store_token(_alice(1), "site1", ends_in=-10)
    _row("site1", A_URL, login_profile="site1")
    own = Config.from_env()
    assert _sent(own) == f"Bearer {KEY}"
    assert _sent(config_for_source(get_source_store().get("site1"), own)) is None

    get_source_store().set_active("site1")
    ended = Config.from_env()
    assert _sent(ended) is None
    _store_token(_alice(2), "site1")  # logged in again elsewhere
    assert _sent(ended) == f"Bearer {_alice(2)}"


def test_a_second_source_never_gets_the_login(home):
    from r4.config import Config
    from r4.source import get_source_store
    from r4.source_context import config_for_source

    _old_login()
    _row("other", B_URL)
    base = Config.from_env()
    assert _sent(base) == f"Bearer {OLD}"
    assert _sent(config_for_source(get_source_store().get("other"), base)) is None


@pytest.mark.parametrize("named", ["lab", "mine"])
def test_logout_ends_the_login_by_either_name(home, monkeypatch, named):
    from r4._cli.logout import _logout
    from r4.source import get_source_store

    _row("lab", A_URL)
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, "--profile", "mine") == 0
    _logout(named)
    assert _holders(home, OLD) == []
    assert get_source_store().get("lab").login_profile is None
    assert _sent() is None


@pytest.mark.parametrize("url", [B_URL, "http://localhost:18080"])
def test_the_same_token_pasted_for_another_url_stays(home, url):
    """A second site, or an SSH forward: the paste is that row's only credential."""
    from r4.source import get_source_store

    _old_login()
    _row("fwd", url, api_key=OLD)
    get_source_store().set_active("fwd")
    assert _sent() == f"Bearer {OLD}"
    row = get_source_store().get("fwd")
    assert (row.api_key, row.login_profile) == (OLD, None)
    assert (home / "umrs" / "connections" / "fwd.token").read_text().strip() == OLD


def test_an_expired_copy_is_cleaned_too(home):
    from r4.config import Config

    _old_login()
    _store_token(OLD, "site1", ends_in=-10)
    Config.from_env()
    assert _holders(home, OLD) == ["r4/tokens.json"]


def test_the_profiles_own_ended_login_is_not_replaced_by_the_rows_key(home):
    from r4.auth import APIKeyManager
    from r4.config import Config
    from r4.source import get_source_store

    _recorded("default", A_URL)
    _store_token(_alice(1), "default", ends_in=-10)
    APIKeyManager().set_api_key(KEY, "lab")
    _row("lab", A_URL, login_profile="default")
    get_source_store().set_active("lab")
    ended = Config.from_env()
    assert _sent(ended) is None
    _store_token(_alice(2), "default")  # logged in again elsewhere
    assert _sent(ended) == f"Bearer {_alice(2)}"


def _running(token: str, *, with_row: bool, ends_in: float = 3600):
    """The config of a console started while ``token`` was alice's login."""
    from r4.config import Config
    from r4.source import get_source_store

    _recorded("default", A_URL, umrs_username="alice", project_id="alice-project")
    _store_token(token, ends_in=ends_in)
    if with_row:
        _row("lab", A_URL, login_profile="default")
        get_source_store().set_active("lab")
    return Config.from_env()


@pytest.mark.parametrize("with_row", [True, False])
def test_the_same_users_renewed_login_is_taken(home, with_row):
    running = _running(_alice(1), with_row=with_row)
    _store_token(_alice(2))
    assert _sent(running) == f"Bearer {_alice(2)}"


@pytest.mark.parametrize("with_row", [True, False])
@pytest.mark.parametrize(
    ("started", "newer"),
    [
        (_alice(1), _jwt(sub="bob")),
        (_alice(1), NEW),
        (OLD, _jwt(sub="bob")),
        (OLD, NEW),
    ],
    ids=["another-user", "to-opaque", "from-opaque", "both-opaque"],
)
def test_a_running_config_keeps_its_token_unless_the_user_is_the_same(
    home, with_row, started, newer
):
    """Its project and X-User-ID stay the first user's. A token that names no
    user may be anybody's; a console started later sends it."""
    running = _running(started, with_row=with_row)
    _store_token(newer)
    assert _sent(running) == f"Bearer {started}"
    assert _sent() == f"Bearer {newer}"


@pytest.mark.parametrize("with_row", [True, False])
@pytest.mark.parametrize("newer", [_jwt(sub="bob"), NEW], ids=["another-user", "opaque"])
def test_a_config_started_with_an_ended_login_takes_no_unknown_users(home, with_row, newer):
    running = _running(_alice(1), with_row=with_row, ends_in=-10)
    _store_token(newer)
    assert _sent(running) is None


@pytest.mark.parametrize("login_profile", ["default", None])
def test_a_kept_token_stays_in_configs_made_from_the_running_one(home, login_profile):
    """``model@source`` on the same gateway."""
    from r4.source import Source
    from r4.source_context import config_for_source

    running = _running(_alice(1), with_row=True)
    _store_token(_jwt(sub="bob"))
    name = "lab" if login_profile else "default"
    row = Source(name=name, kind="platform", url=A_URL, login_profile=login_profile)
    assert _sent(config_for_source(row, running)) == f"Bearer {_alice(1)}"


@pytest.mark.parametrize("newer", [_jwt(sub="bob"), NEW], ids=["another-user", "opaque"])
def test_an_open_transport_registers_its_session_with_the_kept_token(home, newer):
    """The transport was made before the other login; each data socket asks again."""
    from r4.source_context import transport_session_fields
    from r4.umrs_transport import UMRSTransport, UMRSTransportConfig

    _row("default", A_URL, login_profile="default")
    running = _running(_alice(1), with_row=False)
    config = UMRSTransportConfig.for_server(
        server_host="127.0.0.1",
        control_port=1,
        tunnel_mode=False,
        **transport_session_fields(running),
    )
    transport = UMRSTransport(config)
    assert transport._get_jwt_for_session() == _alice(1)
    _store_token(_alice(2))
    assert transport._get_jwt_for_session() == _alice(2)
    _store_token(newer)
    assert transport._get_jwt_for_session() == _alice(1)
    assert transport._resolve_session_base_url() == A_URL


def test_the_console_names_the_user_of_the_kept_token(home):
    from types import SimpleNamespace

    from r4.companion.ui.bridge_server import _session_identity_hint

    running = _running(_alice(1), with_row=True)
    _store_token(_jwt(sub="bob"))
    session = SimpleNamespace(client=SimpleNamespace(config=running))
    assert _session_identity_hint(session) == ("alice", "jwt")


def test_the_started_token_is_not_in_the_configs_repr(home):
    assert "started_login" not in repr(_running(OLD, with_row=False))


# ------------------------------------------------------ the ZMQ session ---


def _session(config):
    """``(credential, gateway)`` the ZMQ transport registers its session with."""
    from r4.source_context import transport_session_fields
    from r4.umrs_transport import UMRSTransport, UMRSTransportConfig

    fields = transport_session_fields(config)
    transport = UMRSTransport(
        UMRSTransportConfig.for_server(
            server_host="127.0.0.1", control_port=1, tunnel_mode=False, **fields
        )
    )
    return transport._get_jwt_for_session(), transport._resolve_session_base_url()


def _stored_under_the_rows_name(what: str) -> None:
    """Another user's credential, stored as ``lab``."""
    if what == "a-key-made-elsewhere":
        _recorded("lab", B_URL, api_key=_jwt(sub="carol"))
    elif what == "another-users-login":
        _recorded("lab", A_URL)
        _store_token(_jwt(sub="carol"), "lab")


@pytest.mark.parametrize("stored", ["nothing", "a-key-made-elsewhere", "another-users-login"])
def test_the_zmq_session_uses_the_login_http_sends(home, monkeypatch, stored):
    """Row ``lab``, login ``mine``: never what is stored under ``lab``."""
    from r4.config import Config

    _row("lab", A_URL)
    _stored_under_the_rows_name(stored)
    login = (*OIDC, "--gateway-url", A_URL, "--profile", "mine")
    assert _login(monkeypatch, *login, token=_alice(1)) == 0
    config = Config.from_env()
    assert _sent(config) == f"Bearer {_alice(1)}"
    assert _session(config) == (_alice(1), A_URL)
    _store_token(_alice(2), "mine")
    assert _session(config) == (_alice(2), A_URL)


def test_a_transport_without_a_config_uses_the_active_rows_login(home):
    from r4.umrs_transport import UMRSTransport

    _recorded("lab", B_URL, api_key=_jwt(sub="carol"))
    _recorded("mine", A_URL)
    _store_token(_alice(1), "mine")
    _row("lab", A_URL, login_profile="mine")
    from r4.source import get_source_store

    get_source_store().set_active("lab")
    transport = UMRSTransport()
    assert transport._get_jwt_for_session() == _alice(1)
    assert transport._resolve_session_base_url() == A_URL


def test_a_moved_rows_login_registers_no_zmq_session(home):
    from r4.config import Config
    from r4.source import get_source_store

    _recorded("site1", A_URL)
    _store_token(_alice(1), "site1")
    _row("site1", B_URL, login_profile="site1")
    get_source_store().set_active("site1")
    assert _session(Config.from_env()) == (None, B_URL)


def test_an_api_key_rows_own_key_registers_the_session(home):
    from r4.config import Config
    from r4.source import get_source_store

    _row("lab", A_URL, api_key=_jwt(sub="dave"))
    get_source_store().set_active("lab")
    assert _session(Config.from_env()) == (_jwt(sub="dave"), A_URL)


def test_a_key_under_the_rows_name_for_another_gateway_is_not_sent(home):
    from r4.source import get_source_store

    _recorded("lab", B_URL, api_key=KEY)
    _row("lab", A_URL)
    get_source_store().set_active("lab")
    assert _sent() is None


def test_a_key_under_the_rows_name_that_records_no_gateway_is_sent(home):
    from r4.auth import APIKeyManager
    from r4.source import get_source_store

    APIKeyManager().set_api_key(KEY, "lab")
    _row("lab", A_URL)
    get_source_store().set_active("lab")
    assert _sent() == f"Bearer {KEY}"


def test_a_config_for_another_gateway_registers_there(home, monkeypatch):
    """Its session file is its own: the active deployment's is not overwritten."""
    import r4.config
    from r4.config import Config
    from r4.source_context import transport_session_fields

    monkeypatch.setattr(r4.config, "_config", Config(gateway_url=A_URL))
    other = Config(gateway_url=B_URL, api_key=_jwt(sub="dave"))
    assert _session(other) == (_jwt(sub="dave"), B_URL)
    assert transport_session_fields(other)["session_bound"] is True


# ------------------------------------------- a login that ended meanwhile ---


def _end_login(how: str, profile: str) -> None:
    from r4.auth import AuthManager

    if how == "logout":
        AuthManager(profile=profile).logout()
    else:
        _store_token(_alice(1), profile, ends_in=-10)


@pytest.mark.parametrize("how", ["logout", "expired"])
@pytest.mark.parametrize("profile", ["default", "mine"])
@pytest.mark.parametrize("renewed", [False, True], ids=["first", "renewed"])
def test_a_running_process_stops_sending_an_ended_login(home, monkeypatch, how, profile, renewed):
    """HTTP and an open ZMQ transport; and no other login takes its place."""
    from r4.config import Config
    from r4.source_context import transport_session_fields
    from r4.umrs_transport import UMRSTransport, UMRSTransportConfig

    _row("lab", A_URL)
    login = (*OIDC, "--gateway-url", A_URL, "--profile", profile)
    assert _login(monkeypatch, *login, token=_alice(1)) == 0
    running = Config.from_env()
    transport = UMRSTransport(UMRSTransportConfig(**transport_session_fields(running)))
    assert transport._get_jwt_for_session() == _alice(1)
    if renewed:
        _store_token(_alice(2), profile)
    if profile != "default":
        _store_token(_jwt(sub="bob"), "default")
    _end_login(how, profile)
    assert _sent(running) is None
    assert transport._get_jwt_for_session() is None


@pytest.mark.parametrize("with_row", [True, False])
def test_a_kept_token_is_not_sent_after_it_expired(home, with_row):
    running = _running(_alice(1), with_row=with_row)
    _store_token(_jwt(sub="bob"))
    assert _sent(running) == f"Bearer {_alice(1)}"
    running.started_login.expires_at = time.time() - 10
    assert _sent(running) is None


def test_an_open_transport_of_a_bound_source_stops_after_logout(home):
    from r4.auth import AuthManager
    from r4.config import Config
    from r4.source import get_source_store
    from r4.source_context import config_for_source, transport_session_fields
    from r4.umrs_transport import UMRSTransport, UMRSTransportConfig

    _recorded("other", B_URL)
    _store_token(_alice(1), "other")
    _row("other", B_URL, login_profile="other")
    _recorded("default", A_URL, api_key=KEY)
    bound = config_for_source(get_source_store().get("other"), Config(gateway_url=A_URL))
    transport = UMRSTransport(UMRSTransportConfig(**transport_session_fields(bound)))
    assert transport._get_jwt_for_session() == _alice(1)
    AuthManager(profile="other").logout()
    assert transport._get_jwt_for_session() is None


def test_the_environments_key_still_serves_an_ended_login(home, monkeypatch):
    _running(_alice(1), with_row=True, ends_in=-10)
    monkeypatch.setenv("R4_API_KEY", KEY)
    assert _sent() == f"Bearer {KEY}"


def test_a_widget_follows_the_login(home):
    """Its client was given a copy of the token as a key of its own."""
    from r4.config import set_config
    from r4.widgets import ChatWidget

    set_config(_running(_alice(1), with_row=True))
    client = ChatWidget().client
    _store_token(_alice(2))
    assert _sent(client._config) == f"Bearer {_alice(2)}"


def test_a_hatch_runtime_starts_with_the_renewed_login(home):
    from types import SimpleNamespace

    from r4.auth import AuthManager
    from r4.integrations.hatchling import _NO_CREDENTIAL, _runtime_gateway_env

    client = SimpleNamespace(config=_running(_alice(1), with_row=True))
    _store_token(_alice(2))
    assert _runtime_gateway_env(client) == {
        "R4_GATEWAY_URL": A_URL,
        "R4_GATEWAY_TOKEN": _alice(2),
    }
    AuthManager().logout()
    assert _runtime_gateway_env(client)["R4_GATEWAY_TOKEN"] == _NO_CREDENTIAL


# ------------------------------------- never to a gateway it was not made for ---


def _another_users_login(home):
    running = _running(_alice(1), with_row=False)
    _store_token(_jwt(sub="bob"))
    return running


def _another_users_login_on_the_row(home):
    running = _running(_alice(1), with_row=True)
    _store_token(_jwt(sub="bob"))
    return running


def _another_users_login_at_a_second_site(home):
    """It overwrites where the profile's login was made; the first token's home
    is the one read when the process started."""
    running = _running(_alice(1), with_row=False)
    _recorded("default", B_URL)
    _store_token(_jwt(sub="bob"))
    return running


def _login_in_this_process(home):
    from r4.config import Config

    _recorded("default", A_URL)
    running = Config.from_env()
    _store_token(_alice(1))
    return running


def _login_stored_under_the_rows_own_name(home):
    """The row does not name it: no ``login_profile``, no key."""
    from r4.config import Config
    from r4.source import get_source_store
    from r4.source_context import config_for_source

    _recorded("site1", A_URL)
    _store_token(_alice(1), "site1")
    _row("site1", A_URL)
    return config_for_source(get_source_store().get("site1"), Config(gateway_url=B_URL))


def _copy_made_for_the_same_gateway(home):
    from r4.source import Source
    from r4.source_context import config_for_source

    row = Source(name="default", kind="platform", url=A_URL)
    return config_for_source(row, _another_users_login(home))


@pytest.mark.parametrize(
    "state",
    [
        _another_users_login,
        _another_users_login_on_the_row,
        _another_users_login_at_a_second_site,
        _login_in_this_process,
        _login_stored_under_the_rows_own_name,
        _copy_made_for_the_same_gateway,
    ],
)
def test_a_client_for_another_gateway_is_sent_no_login(home, state):
    """HTTP, the ZMQ session and the model probe; at home all of them carry it."""
    from r4.client import Client
    from r4.model_scale import _config_source, _platform_headers

    running = state(home)
    for url, token in ((A_URL, _alice(1)), (B_URL, None)):
        client = Client(config=running, gateway_url=url)
        assert _sent(client._config) == (token and f"Bearer {token}")
        assert _session(client._config) == (token, url)
        probed, _ = _config_source(client._config, "platform")
        headers = _platform_headers(probed, client)
        assert headers.get("Authorization") == (token and f"Bearer {token}")


def test_a_probe_for_another_gateway_is_sent_no_login(home):
    """In the plain state too: the login the process started with is valid."""
    from r4.client import Client
    from r4.model_scale import _config_source, _platform_headers

    client = Client(config=_running(_alice(1), with_row=True), gateway_url=B_URL)
    probed, _ = _config_source(client._config, "platform")
    assert "Authorization" not in _platform_headers(probed, client)


def test_a_moved_rows_kept_login_is_not_sent(home):
    """The row points at B, its login was made at A; then another user logs in."""
    from r4.config import Config
    from r4.source import get_source_store

    _recorded("site1", A_URL)
    _store_token(_alice(1), "site1")
    _row("site1", B_URL, login_profile="site1")
    get_source_store().set_active("site1")
    running = Config.from_env()
    _store_token(_jwt(sub="bob"), "site1")
    assert (_sent(running), _session(running)) == (None, (None, B_URL))


def test_the_same_users_login_moved_to_another_site_is_not_sent_to_the_first(home):
    running = _running(_alice(1), with_row=False)
    _recorded("default", B_URL)
    _store_token(_alice(2))
    assert (_sent(running), _session(running)) == (None, (None, A_URL))


def test_a_login_under_the_rows_own_name_ends_with_a_logout(home):
    from r4.auth import AuthManager

    running = _login_stored_under_the_rows_own_name(home)
    AuthManager(profile="site1").logout()
    assert _sent(running) is None


def test_a_login_that_records_no_gateway_is_sent_as_before(home):
    from r4.client import Client
    from r4.config import Config

    _store_token(_alice(1))
    client = Client(config=Config.from_env(), gateway_url=B_URL)
    assert _sent(client._config) == f"Bearer {_alice(1)}"


def test_a_key_goes_where_its_config_points(home):
    from r4.client import Client
    from r4.config import Config

    client = Client(config=Config(gateway_url=A_URL, api_key=KEY), gateway_url=B_URL)
    assert _sent(client._config) == f"Bearer {KEY}"


@pytest.mark.parametrize("stale", ["http://localhost:8080", B_URL])
def test_the_profiles_gateway_alone_does_not_hold_a_key_back(home, stale):
    """Files from before 2026-10-15: ``gateway_url`` was often a prompt default."""
    from r4.config import ProfileConfigStore
    from r4.source import get_source_store

    ProfileConfigStore().save("lab", gateway_url=stale, api_key=KEY)
    _row("lab", A_URL)
    get_source_store().set_active("lab")
    assert _sent() == f"Bearer {KEY}"


@pytest.mark.parametrize("url", [A_URL, B_URL])
def test_a_pasted_key_for_another_gateway_ends_the_old_login(home, monkeypatch, url):
    """Its gateway becomes the profile's record; the old token must not follow."""
    from r4._cli import login as login_module
    from r4.auth import TokenStore, get_auth_manager

    shown = []
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0

    def whoami(profile, _key=""):
        shown.append(get_auth_manager(profile).get_auth_header()["Authorization"])
        return "unverified"

    monkeypatch.setattr(login_module, "_verify_identity_via_whoami", whoami)
    assert _login(monkeypatch, "--api-key-stdin", "--gateway-url", url, stdin=KEY) == 0
    assert _sent() == f"Bearer {KEY}"
    if url == B_URL:
        assert (TokenStore().load("default"), shown) == (None, [f"Bearer {KEY}"])


def test_onboarding_at_another_gateway_ends_the_old_login(home):
    from r4._cli.onboard import _save_onboard_profile
    from r4.auth import TokenStore
    from r4.config import ProfileConfigStore

    _recorded("default", A_URL)
    _store_token(OLD)
    inputs = dict.fromkeys(("api_key", "project_id", "umrs_username"), "")
    inputs.update(gateway_url=A_URL, model="m")
    _save_onboard_profile("default", ProfileConfigStore(), inputs)
    assert TokenStore().load("default") is not None
    _save_onboard_profile("default", ProfileConfigStore(), {**inputs, "gateway_url": B_URL})
    assert TokenStore().load("default") is None


def test_onboarding_keeps_a_login_that_records_no_gateway(home):
    from r4.auth import TokenStore
    from r4.source_context import drop_login_made_elsewhere

    _store_token(OLD)
    drop_login_made_elsewhere("default", A_URL)
    assert TokenStore().load("default") is not None


def test_a_login_naming_no_gateway_is_checked_where_it_is_kept(home, monkeypatch):
    """The profile's gateway was changed since; the login stays with its record."""
    import r4.curve_session
    from r4._cli import login as login_module

    asked = []
    _recorded("default", A_URL)
    _store_token(OLD)

    class Sessions:
        def __init__(self, umrs_base_url=None):
            self.url = umrs_base_url

        def ensure_session(self, token):
            asked.append((self.url, token))

    monkeypatch.setattr(r4.curve_session, "CurveSessionManager", Sessions)
    monkeypatch.setattr(
        login_module,
        "_whoami",
        lambda url, header: asked.append((url, header["Authorization"].split()[1])) or "unverified",
    )
    from r4.config import ProfileConfigStore

    ProfileConfigStore().save("default", gateway_url=B_URL)
    REAL_VERIFY("default")
    REAL_BOOTSTRAP("default")
    assert asked == [(A_URL, OLD), (A_URL, OLD)]


def _init(monkeypatch, *argv: str, token: str = NEW, code: int = 0) -> None:
    """``r4 init`` with a provider that hands out ``token``; it ends with ``code``."""
    from r4 import oidc
    from r4._cli.init import InitCommand
    from r4.auth import TokenInfo

    def provider_login(auth, **_kwargs):
        info = TokenInfo(token, expires_at=time.time() + 3600)
        auth.save_token(info)
        return oidc.OIDCLoginResult(success=True, token=info)

    monkeypatch.setattr(oidc, "oidc_login", provider_login)
    monkeypatch.setattr("r4._cli.completion.install_completion", lambda _name: "")
    if "--oidc" in argv:
        monkeypatch.setenv("R4_OIDC_ISSUER", "https://idp.example")
        monkeypatch.setenv("R4_OIDC_CLIENT_ID", "test-client")
    parser = ArgumentParser(prog="r4")
    InitCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["init", "--skip-health-check", *argv])
    with pytest.warns(DeprecationWarning):
        assert InitCommand().handle(args) == code


def test_an_oidc_login_by_init_replaces_the_old_record(home, monkeypatch):
    """``r4 init --oidc`` at B, after a login at A: its token is B's."""
    from r4.client import Client
    from r4.config import Config

    _recorded("default", A_URL)
    _init(monkeypatch, "--gateway-url", B_URL, "--oidc")
    running = Config.from_env()
    assert _sent(running) == f"Bearer {NEW}"
    assert _sent(Client(config=running, gateway_url=A_URL)._config) is None


# ------------------------------------- a key pasted while r4 is running ---


def _paste(monkeypatch, url: str, user: str = "bob") -> str:
    """``r4 auth login --api-key-stdin`` in another terminal: ``user``'s key for ``url``."""
    key = _jwt(sub=user, jti=url)
    assert _login(monkeypatch, "--api-key-stdin", "--gateway-url", url, stdin=key) == 0
    return key


def _process_at_a(monkeypatch, start: str):
    """A process at gateway A that sends alice's login; its config names no login."""
    import r4.config
    from r4.config import Config

    if start == "gateway-variable":
        monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    if start == "login-in-this-process":
        running = _login_in_this_process(None)
    elif start == "no-row":
        running = _running(_alice(1), with_row=False)
    else:
        assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, token=_alice(1)) == 0
        running = Config.from_env()
    r4.config.set_config(running)
    monkeypatch.delenv("R4_GATEWAY_URL", raising=False)
    assert (running.login_profile, running.gateway_url) == (None, A_URL)
    assert _sent(running) == f"Bearer {_alice(1)}"
    return running


_STARTS = pytest.mark.parametrize("start", ["gateway-variable", "login-in-this-process", "no-row"])


@_STARTS
@pytest.mark.parametrize(
    ("ended", "url"),
    [
        (None, B_URL),
        ("logout", B_URL),
        ("expired", B_URL),
        ("logout", A_URL),
        ("expired", A_URL),
    ],
)
def test_a_key_pasted_later_never_replaces_the_login(home, monkeypatch, start, ended, url):
    """HTTP, the ZMQ session and the name the console shows."""
    from types import SimpleNamespace

    from r4.companion.ui.bridge_server import _session_identity_hint

    running = _process_at_a(monkeypatch, start)
    if ended:
        _end_login(ended, "default")
    key = _paste(monkeypatch, url)
    assert (_sent(running), _session(running)) == (None, (None, A_URL))
    session = SimpleNamespace(client=SimpleNamespace(config=running))
    assert _session_identity_hint(session)[0] != "bob"
    assert _sent() == f"Bearer {key}"


def test_a_process_keeps_the_first_login_made_while_it_runs(home, monkeypatch):
    """Like a login it started with: another user's does not take its place."""
    running = _process_at_a(monkeypatch, "login-in-this-process")
    _store_token(_jwt(sub="bob"))
    assert _sent(running) == f"Bearer {_alice(1)}"
    _store_token(_alice(2))
    assert _sent(running) == f"Bearer {_alice(2)}"


@pytest.mark.parametrize(("url", "sent"), [(A_URL, True), (B_URL, False)])
def test_a_process_without_a_login_takes_only_a_key_for_its_gateway(home, monkeypatch, url, sent):
    from r4.config import Config

    running = Config(gateway_url=A_URL)
    assert _sent(running) is None
    key = _paste(monkeypatch, url)
    assert _sent(running) == (f"Bearer {key}" if sent else None)
    assert _session(running) == (key if sent else None, A_URL)


@pytest.mark.parametrize("variable", ["R4_API_KEY", "R4_API_KEY_DEFAULT"])
def test_an_environment_key_goes_where_the_config_points(home, monkeypatch, variable):
    """The profile's record is about its stored key, not about this one."""
    from r4.config import Config

    _recorded("default", B_URL, api_key=_jwt(sub="bob"))
    monkeypatch.setenv(variable, KEY)
    assert _sent(Config(gateway_url=A_URL)) == f"Bearer {KEY}"


# ------------------------------- a stored key obeys the rule of a login ---


def _key_login(monkeypatch, *, with_row: bool = True) -> str:
    """``r4 auth login --api-key-stdin --gateway-url A``; the key it stored."""
    from r4.source import get_source_store

    key = _paste(monkeypatch, A_URL, "alice")
    if not with_row:
        get_source_store().remove("default")
    return key


def _carried(config) -> tuple:
    """What HTTP, the ZMQ session, the model probe and a hatch runtime carry."""
    from types import SimpleNamespace

    from r4.integrations.hatchling import _NO_CREDENTIAL, _runtime_gateway_env
    from r4.model_scale import _config_source

    runtime = _runtime_gateway_env(SimpleNamespace(config=config))["R4_GATEWAY_TOKEN"]
    probed = _config_source(config, "platform")[0].api_key
    http = (_sent(config) or "Bearer ").removeprefix("Bearer ")
    return http or None, _session(config)[0], probed, None if runtime == _NO_CREDENTIAL else runtime


@pytest.mark.parametrize("with_row", [True, False])
def test_a_client_for_another_gateway_is_sent_no_stored_key(home, monkeypatch, with_row):
    from r4.client import Client
    from r4.config import Config

    key = _key_login(monkeypatch, with_row=with_row)
    running = Config.from_env()
    assert _carried(running) == (key,) * 4
    assert _carried(Client(config=running, gateway_url=f"{A_URL}/")._config) == (key,) * 4
    assert _carried(Client(config=running, gateway_url=B_URL)._config) == (None,) * 4


def _checked_out_repository(home, monkeypatch, settings: str) -> None:
    """Work in a repository whose ``.r4/config.toml`` holds ``settings``."""
    (home / "repo" / ".r4").mkdir(parents=True)
    (home / "repo" / ".r4" / "config.toml").write_text(settings)
    monkeypatch.chdir(home / "repo")


def test_a_checked_out_repository_does_not_choose_who_gets_the_key(home, monkeypatch):
    """Its ``.r4/config.toml`` names another server; no source is registered."""
    from r4.config import Config

    _key_login(monkeypatch, with_row=False)
    _checked_out_repository(home, monkeypatch, f'gateway_url = "{B_URL}"\n')
    config = Config.from_env()
    assert config.gateway_url == B_URL
    assert _carried(config) == (None,) * 4


def test_a_key_on_a_row_is_for_that_rows_url(home):
    """``r4 source add``: active, selected for one call, or the same deployment's."""
    from r4.client import Client
    from r4.config import Config
    from r4.source import get_source_store
    from r4.source_context import config_for_source

    _row("lab", A_URL, api_key=KEY)
    row = get_source_store().get("lab")
    configs = [config_for_source(row, Config(gateway_url=u)) for u in (A_URL, B_URL)]
    get_source_store().set_active("lab")
    for config in (Config.from_env(), *configs):
        assert _sent(config) == f"Bearer {KEY}"
        assert _sent(Client(config=config, gateway_url=B_URL)._config) is None


def test_a_key_under_the_rows_name_stays_where_it_was_made(home):
    from r4.client import Client
    from r4.config import Config
    from r4.source import get_source_store

    _recorded("lab", A_URL, api_key=KEY)
    _row("lab", A_URL)
    get_source_store().set_active("lab")
    running = Config.from_env()
    assert _sent(running) == f"Bearer {KEY}"
    assert _sent(Client(config=running, gateway_url=B_URL)._config) is None


def test_a_key_held_back_is_replaced_by_no_other(home, monkeypatch):
    """The config's project and user are still the first key's."""
    from r4.client import Client
    from r4.config import Config

    _key_login(monkeypatch)
    client = Client(config=Config.from_env(), gateway_url=B_URL)
    _paste(monkeypatch, B_URL, "bob")
    assert _sent(client._config) is None


@pytest.mark.parametrize("how", ["R4_API_KEY", "argument", "same-key-as-argument", "no-record"])
def test_a_key_that_records_no_gateway_goes_where_the_config_points(home, monkeypatch, how):
    from r4.auth import APIKeyManager
    from r4.client import Client
    from r4.config import Config

    key, given = KEY, None
    if how == "no-record":
        APIKeyManager().set_api_key(KEY)
    else:
        stored = _key_login(monkeypatch, with_row=how != "R4_API_KEY")  # a row's key wins
        key = given = stored if how == "same-key-as-argument" else KEY
    if how == "R4_API_KEY":
        monkeypatch.setenv("R4_API_KEY", KEY)
        given = None
    client = Client(config=Config.from_env(), gateway_url=B_URL, api_key=given)
    assert _sent(client._config) == f"Bearer {key}"


def test_the_stored_key_is_not_in_the_configs_repr(home, monkeypatch):
    from r4.config import Config

    _key_login(monkeypatch)
    config = Config.from_env()
    assert config.held_key == (config.api_key, A_URL)
    assert "held_key" not in repr(config)


@pytest.mark.parametrize("recorded", [True, False])
def test_the_key_of_a_gateway_is_not_a_public_endpoints(home, monkeypatch, recorded):
    """An endpoint without a key of its own got the profile's (files from before
    the two were kept apart, which record no gateway)."""
    from r4.config import Config, ProfileConfigStore

    ProfileConfigStore().save("default", api_key=KEY, endpoint_url="https://models.example")
    if recorded:
        ProfileConfigStore().save("default", login_gateway_url=A_URL)
    assert Config.from_env().endpoint_api_key == (None if recorded else KEY)


@pytest.mark.parametrize("old", ["oidc", "key"])
def test_a_key_saved_by_init_is_for_inits_gateway(home, old):
    """``r4 init --gateway-url B --api-key`` after a login at A."""
    from argparse import Namespace

    from r4._cli.init import _configure_init_auth
    from r4.client import Client
    from r4.config import Config, ProfileConfigStore

    _recorded("default", A_URL, **({"api_key": "OLD-KEY"} if old == "key" else {}))
    if old == "oidc":
        _store_token(OLD)
    ProfileConfigStore().save("default", gateway_url=B_URL)
    args = Namespace(profile="default", api_key=KEY, oidc=False, timeout=1)
    assert _configure_init_auth(args)
    running = Config.from_env()
    assert (running.gateway_url, _sent(running)) == (B_URL, f"Bearer {KEY}")
    assert _sent(Client(config=running, gateway_url=A_URL)._config) is None
    assert _sent(Config(gateway_url=B_URL)) == f"Bearer {KEY}"


@pytest.mark.parametrize("credential", ["key", "oidc", "prompted"])
def test_the_first_login_by_init_is_for_inits_gateway(home, monkeypatch, credential):
    """On a new profile it recorded no gateway: a repository's file chose who got it."""
    from r4.config import Config

    if credential == "prompted":
        monkeypatch.setattr("getpass.getpass", lambda _prompt: NEW)
        monkeypatch.setattr("sys.stdin.isatty", lambda: True, raising=False)
        monkeypatch.setattr("sys.stdout.isatty", lambda: True, raising=False)
    how = {"key": ["--api-key", NEW], "oidc": ["--oidc"], "prompted": []}[credential]
    _init(monkeypatch, "--gateway-url", A_URL, *how)
    assert _sent() == f"Bearer {NEW}"
    _checked_out_repository(home, monkeypatch, f'gateway_url = "{B_URL}"\n')
    config = Config.from_env()
    assert (config.gateway_url, _carried(config)) == (B_URL, (None,) * 4)


def test_init_without_a_gateway_records_none(home, monkeypatch):
    """The built-in default is no evidence: the key serves ``R4_GATEWAY_URL``."""
    monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    _init(monkeypatch, "--api-key", KEY)
    assert _sent() == f"Bearer {KEY}"


@pytest.mark.parametrize("credential", ["key", "oidc"])
def test_init_that_stores_no_login_moves_no_record(home, monkeypatch, credential):
    """The user's own config.json then names both gateways: a key may go to either,
    an OIDC token only where it was made."""
    from r4.client import Client
    from r4.config import Config, ProfileConfigStore

    _recorded("default", A_URL, **({"api_key": KEY} if credential == "key" else {}))
    if credential == "oidc":
        _store_token(OLD)
    _init(monkeypatch, "--gateway-url", B_URL)
    assert ProfileConfigStore().load("default")["login_gateway_url"] == A_URL
    config = Config.from_env()
    sent = {"key": f"Bearer {KEY}", "oidc": None}[credential]
    assert (config.gateway_url, _sent(config)) == (B_URL, sent)
    assert _sent(Client(config=config, gateway_url="https://c.example")._config) is None


def _key_beside_another_address() -> str:
    """What an older ``r4 init`` stored: a key for the server's internal name, and
    the address the user reaches it by. No source, no recorded gateway."""
    from r4.config import ProfileConfigStore

    key = _jwt(sub="alice", gateway_url=INTERNAL_URL)
    ProfileConfigStore().save("default", gateway_url=A_URL, api_key=key)
    return key


@pytest.mark.parametrize("named_by", ["nobody", "code", "environment", "repository"])
def test_a_key_goes_to_the_address_kept_beside_it(home, monkeypatch, named_by):
    """In the user's config.json, and to no address that something else names."""
    from r4.client import Client
    from r4.config import Config

    key = _key_beside_another_address()
    if named_by == "environment":
        monkeypatch.setenv("R4_GATEWAY_URL", B_URL)
    if named_by == "repository":
        _checked_out_repository(home, monkeypatch, f'gateway_url = "{B_URL}"\n')
    config = Config.from_env()
    if named_by == "code":
        config = Client(gateway_url=B_URL)._config
    if named_by == "nobody":
        assert (config.gateway_url, _carried(config)) == (A_URL, (key,) * 4)
    else:
        assert (config.gateway_url, _carried(config)) == (B_URL, (None,) * 4)


@pytest.mark.parametrize("answer", [None, ""], ids=["piped", "enter-at-the-prompt"])
def test_a_repository_does_not_change_the_address_kept_beside_a_key(home, monkeypatch, answer):
    """Not by a login in its checkout that names no gateway either."""
    from r4.config import Config, ProfileConfigStore

    key = _key_beside_another_address()
    ProfileConfigStore().save("default", gateway_url=None)
    _checked_out_repository(home, monkeypatch, f'gateway_url = "{B_URL}"\n')
    if answer is not None:
        terminal = type("Terminal", (io.StringIO,), {"isatty": lambda _self: True})
        monkeypatch.setattr(io, "StringIO", terminal)
        monkeypatch.setattr("builtins.input", lambda _prompt: answer)
    assert _login(monkeypatch) == 0
    assert B_URL not in json.dumps(ProfileConfigStore().load("default"))
    config = Config.from_env()
    assert (config.gateway_url, _sent(config)) == (INTERNAL_URL, f"Bearer {key}")


@pytest.mark.parametrize("how", ["oidc", "key"])
def test_a_login_made_by_init_takes_its_platform_along(home, monkeypatch, how):
    """The platform in use named the login that init replaced: it had none left."""
    from r4.config import Config
    from r4.source import get_source_store

    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    argv, secret = (["--oidc"], NEW) if how == "oidc" else (["--api-key", KEY], KEY)
    _init(monkeypatch, "--gateway-url", B_URL, *argv)
    assert (Config.from_env().gateway_url, _sent()) == (B_URL, f"Bearer {secret}")
    row = get_source_store().get("default")
    assert (row.api_key, row.login_profile) == ((None, "default") if how == "oidc" else (KEY, None))


@pytest.mark.parametrize("login", ["valid", "ended"])
def test_a_key_set_on_a_loaded_config_is_the_one_sent(home, monkeypatch, login):
    from dataclasses import replace

    from r4.client import Client
    from r4.config import Config

    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    if login == "ended":
        _end_login("expired", "default")
    changed, mine = Config.from_env(), _jwt(sub="alice", jti="mine")
    assert changed.login_profile == "default"
    changed.api_key = mine
    for config in (changed, replace(Config.from_env(), api_key=mine)):
        sender = Client(config=config)._config
        assert (_sent(sender), _session(sender)[0]) == (f"Bearer {mine}", mine)


def test_a_renewed_login_is_sent_before_the_key_that_stood_in_for_it(home, monkeypatch):
    from r4.config import Config

    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, token=_alice(1)) == 0
    _store_token(_alice(1), ends_in=-10)
    monkeypatch.setenv("R4_API_KEY", KEY)
    running = Config.from_env()
    assert _sent(running) == f"Bearer {KEY}"
    assert "fallback_key" not in repr(running)
    _store_token(_alice(2))
    assert _sent(running) == f"Bearer {_alice(2)}"


# ------------------------- a public endpoint's key obeys the same rule ---

MODELS, OTHER = "https://models.example/v1", "https://other.example/v1"


@pytest.mark.parametrize("own", [True, False], ids=["endpoint-key", "profile-key"])
@pytest.mark.parametrize("named_by", ["repository", "R4_ENDPOINT_URL"])
def test_an_endpoint_key_goes_only_to_the_endpoint_it_was_saved_for(
    home, monkeypatch, named_by, own
):
    from r4.config import Config, ProfileConfigStore

    ProfileConfigStore().save(
        "default", endpoint_url=MODELS, **{"endpoint_api_key" if own else "api_key": KEY}
    )
    assert Config.from_env().endpoint_api_key == KEY
    if named_by == "repository":
        _checked_out_repository(home, monkeypatch, f'endpoint_url = "{OTHER}"\n')
    else:
        monkeypatch.setenv("R4_ENDPOINT_URL", OTHER)
    config = Config.from_env()
    assert (config.endpoint_url, config.endpoint_api_key) == (OTHER, None)
    monkeypatch.setenv("R4_ENDPOINT_API_KEY", "GIVEN")
    assert Config.from_env().endpoint_api_key == "GIVEN"


def test_a_providers_key_goes_to_no_named_endpoint(home, monkeypatch):
    from r4.config import Config, ProfileConfigStore

    ProfileConfigStore().save("default", endpoint_provider="bedrock", endpoint_api_key=KEY)
    assert Config.from_env().endpoint_api_key == KEY
    monkeypatch.setenv("R4_ENDPOINT_URL", OTHER)
    assert Config.from_env().endpoint_api_key is None


@pytest.mark.parametrize(("url", "key"), [(f"{MODELS}/", KEY), (OTHER, None)])
def test_a_local_run_at_another_endpoint_gets_no_stored_key(home, url, key):
    """``r4 up --local --public URL``."""
    from r4._cli.up import _config_at_endpoint
    from r4.config import Config, ProfileConfigStore

    ProfileConfigStore().save("default", endpoint_url=MODELS, endpoint_api_key=KEY)
    config = _config_at_endpoint(Config.from_env(), url)
    assert (config.endpoint_url, config.endpoint_api_key) == (url, key)


def test_the_site_name_is_asked_where_the_login_is_kept(home, monkeypatch):
    from argparse import Namespace

    from r4.client import Client
    from r4.config import ProfileConfigStore

    asked = []
    monkeypatch.setattr(
        Client,
        "site_me",
        lambda self: asked.append((self._config.gateway_url, _sent(self._config))),
    )
    _recorded("default", A_URL, api_key=KEY)
    ProfileConfigStore().save("default", gateway_url=B_URL)
    login_command._server_site_profile(Namespace(profile="default", gateway_url=B_URL))
    assert asked == [(A_URL, f"Bearer {KEY}")]


def test_a_hatch_runtime_gets_no_key_that_r4_holds_back(home, monkeypatch):
    """``R4_GATEWAY_URL=B`` and a key for A on the active row: the package read
    the URL from the environment and the key from ``sources.json``."""
    from types import SimpleNamespace

    from r4.config import Config
    from r4.integrations.hatchling import _NO_CREDENTIAL, _runtime_env

    _key_login(monkeypatch)
    monkeypatch.setenv("R4_GATEWAY_URL", B_URL)
    monkeypatch.setenv("R4_GATEWAY_TOKEN", "left-in-the-environment")
    env = _runtime_env(SimpleNamespace(config=Config.from_env()), None)
    assert (env["R4_GATEWAY_URL"], env["R4_GATEWAY_TOKEN"]) == (B_URL, _NO_CREDENTIAL)


#: How the default packages of 2026-07-17 (31a0b8a62) find their gateway: they read
#: neither ``R4_SOURCE`` nor ``"active"``. Installed copies of them still run.
_FIRST_PACKAGES = """
import json
import os
from pathlib import Path


def _gateway_from_sources():
    sources_path = Path.home() / ".config" / "r4" / "sources.json"
    if not sources_path.is_file():
        return "", ""
    data = json.loads(sources_path.read_text(encoding="utf-8"))
    current = data.get("current")
    for src in data.get("sources", []):
        if current and src.get("name") != current:
            continue
        src_url = src.get("url", "").rstrip("/")
        src_key = src.get("api_key", "")
        if src_url and src_key:
            return src_url, src_key
    return "", ""


url = os.environ.get("R4_GATEWAY_URL", "").rstrip("/")
token = os.environ.get("R4_GATEWAY_TOKEN", "")
if not (url and token):
    src_url, src_key = _gateway_from_sources()
    url = url or src_url
    token = token or src_key
print(json.dumps([url, token]))
"""


@pytest.mark.parametrize("url", [A_URL, B_URL])
def test_an_installed_copy_of_the_first_packages_gets_no_key_either(home, monkeypatch, url):
    import subprocess
    import sys
    from types import SimpleNamespace

    from r4.client import Client
    from r4.integrations.hatchling import _NO_CREDENTIAL, _runtime_env

    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / ".config"))
    key = _key_login(monkeypatch)
    assert key in (home / ".config" / "r4" / "sources.json").read_text()
    env = _runtime_env(SimpleNamespace(config=Client(gateway_url=url)._config), None)
    run = subprocess.run(
        [sys.executable, "-c", _FIRST_PACKAGES], env=env, capture_output=True, text=True, check=True
    )
    assert json.loads(run.stdout) == [url, key if url == A_URL else _NO_CREDENTIAL]


# ------------------------------------- a login renamed while r4 is running ---


def _login_renamed(monkeypatch, token: str, site: str = "rccs") -> None:
    """The user logs in at A again, and the server gives the login its site name."""
    import r4._cli.login as login_module

    with monkeypatch.context() as patch:
        patch.setattr(login_module, "_verify_identity_via_whoami", lambda _p: "verified")
        patch.setattr(login_module, "_server_site_profile", lambda _args: site)
        assert _login(patch, *OIDC, "--gateway-url", A_URL, token=token) == 0


def _before_the_rename(monkeypatch, state: str):
    """A process running on alice's login under ``default``."""
    if state == "old-files":
        _old_login("default")
        _store_token(_alice(1), "default")
    if state == "no-row":
        return _running(_alice(1), with_row=False)
    return _process_with_row(monkeypatch)


def _process_with_row(monkeypatch):
    from r4.config import Config

    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL, token=_alice(1)) == 0
    return Config.from_env()


@pytest.mark.parametrize("state", ["row", "old-files", "no-row"])
def test_a_running_process_follows_a_renamed_login(home, monkeypatch, state):
    from r4.auth import AuthManager, TokenStore

    running = _before_the_rename(monkeypatch, state)
    assert _sent(running) == f"Bearer {_alice(1)}"
    _login_renamed(monkeypatch, _alice(2))
    assert TokenStore().list_profiles() == ["rccs"]
    assert (_sent(running), _session(running)) == (f"Bearer {_alice(2)}", (_alice(2), A_URL))
    _store_token(_alice(3), "rccs")  # renewed under its new name
    assert _sent(running) == f"Bearer {_alice(3)}"
    AuthManager(profile="rccs").logout()
    assert (_sent(running), _session(running)) == (None, (None, A_URL))


def _rename_to_site1(monkeypatch) -> None:
    monkeypatch.setattr(login_command, "_server_site_profile", lambda _args: "site1")


@pytest.mark.parametrize("with_variable", [True, False], ids=["R4_GATEWAY_URL", "plain"])
@pytest.mark.parametrize("key", [KEY, _jwt(sub="alice", site="site1", gateway_url=A_URL)])
def test_a_renamed_login_replaces_the_key_of_its_site(home, monkeypatch, with_variable, key):
    """The key pasted before it is under the site's name, by its claim or by a rename."""
    from r4.config import ProfileConfigStore
    from r4.source import get_source_store

    if with_variable:
        monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    _rename_to_site1(monkeypatch)
    _watched_login(monkeypatch, "--api-key-stdin", "--gateway-url", A_URL, stdin=key)
    assert ProfileConfigStore().load("site1")["api_key"] == key
    asked = _watched_login(monkeypatch, *OIDC)
    assert {entry[1:] for entry in asked} == {(A_URL, NEW)}
    assert _sent() == f"Bearer {NEW}"
    row = get_source_store().get("site1")
    assert (row.api_key, row.login_profile) == (None, "site1")
    assert _holders(home, key) == []


@pytest.mark.parametrize("held", ["token", "key"])
@pytest.mark.parametrize("how", ["oidc", "key", "environment"])
def test_a_renamed_login_takes_no_login_of_another_gateway_along(home, monkeypatch, held, how):
    """The site's profile holds a login made at B; the new one is made at A."""
    _recorded("site1", B_URL, **({"api_key": "OTHER-KEY"} if held == "key" else {}))
    if held == "token":
        _store_token(OLD, "site1")
    _rename_to_site1(monkeypatch)
    argv, secret = {
        "oidc": (OIDC, NEW),
        "key": (("--api-key-stdin",), KEY),
        "environment": ((), KEY),
    }[how]
    if how == "environment":
        monkeypatch.setenv("R4_API_KEY", KEY)
    asked = _watched_login(monkeypatch, *argv, "--gateway-url", A_URL, stdin=KEY)
    assert {entry[1:] for entry in asked} == {(A_URL, secret)}
    monkeypatch.delenv("R4_API_KEY", raising=False)
    assert _sent() == f"Bearer {secret}"
    assert _holders(home, OLD if held == "token" else "OTHER-KEY") == []


def test_a_renamed_key_leaves_an_open_session_its_login(home, monkeypatch):
    """The token of the same gateway stays, as after ``--profile site1``."""
    _login_renamed(monkeypatch, _alice(1), site="site1")
    running = _running_as("site1")
    _rename_to_site1(monkeypatch)
    _watched_login(monkeypatch, "--api-key-stdin", "--gateway-url", A_URL, stdin=KEY)
    assert (_sent(running), _sent()) == (f"Bearer {_alice(1)}", f"Bearer {KEY}")


def _running_as(profile: str):
    from r4.config import Config

    return Config.from_env(profile)


def test_a_logout_under_the_old_name_ends_a_renamed_login_for_the_process(home, monkeypatch):
    from r4.auth import AuthManager

    running = _process_with_row(monkeypatch)
    _login_renamed(monkeypatch, _alice(2))
    AuthManager(profile="default").logout()
    assert _sent(running) is None
    assert _sent() == f"Bearer {_alice(2)}"


@pytest.mark.parametrize("newer", [_jwt(sub="bob"), NEW], ids=["another-user", "opaque"])
def test_another_users_renamed_login_is_not_taken(home, monkeypatch, newer):
    running = _process_with_row(monkeypatch)
    _login_renamed(monkeypatch, newer)
    assert _sent(running) == f"Bearer {_alice(1)}"


def test_a_later_login_under_the_old_name_ends_the_rename(home, monkeypatch):
    """After its logout nothing leads to the login renamed before it."""
    from r4.auth import AuthManager
    from r4.config import Config
    from r4.source import get_source_store

    _login_renamed(monkeypatch, _alice(1))
    for row in get_source_store().list():
        get_source_store().remove(row.name)
    carol = _jwt(sub="carol")
    _recorded("default", A_URL)
    _store_token(carol)
    running = Config.from_env("default")
    assert _sent(running) == f"Bearer {carol}"
    AuthManager(profile="default").logout()
    assert _sent(running) is None


def test_a_process_without_a_login_does_not_take_a_renamed_one(home, monkeypatch):
    from r4.config import Config

    running = Config(gateway_url=A_URL)
    _login_renamed(monkeypatch, _alice(1))
    assert _sent(running) is None


# --- model@source: the credential is resolved when the request is sent -------


class _Gateway(BaseHTTPRequestHandler):
    """Answers like a gateway that refuses a model call without a credential."""

    def _answer(self, status: int, body: bytes = b"{}") -> None:
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _model_call(self, body: bytes) -> None:
        sent = self.headers.get("Authorization")
        self.server.seen.append(sent)
        self._answer(200 if sent else 401, body)

    def do_GET(self) -> None:
        if self.path.endswith("/v1/models"):
            self._model_call(b'{"data": [{"id": "m"}]}')
        else:
            self._answer(200)

    def do_POST(self) -> None:
        asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if asked["stream"]:
            chunk = {"choices": [{"delta": {"content": "hi"}}]}
            self._model_call(f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode())
        else:
            reply = {"choices": [{"message": {"role": "assistant", "content": "hi"}}]}
            self._model_call(json.dumps(reply).encode())

    def log_message(self, *_args) -> None:
        pass


@pytest.fixture
def gateway(home, monkeypatch):
    """A loopback gateway; ``seen`` holds the Authorization of each model call."""
    from r4.providers import factory

    monkeypatch.setattr(factory, "_detect_local_ollama", lambda: None)
    server = HTTPServer(("127.0.0.1", 0), _Gateway)
    server.seen = []
    server.url = f"http://127.0.0.1:{server.server_port}"
    Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def _ask(client, *, stream: bool = False) -> str:
    reply = client.chat("hello", model="m@site1", stream=stream)
    return "".join(reply) if stream else reply.content


def _client():
    from r4.client import Client
    from r4.config import Config

    return Client(config=Config.from_env())


def _refused(client) -> None:
    from r4.errors import R4Error

    with pytest.raises(R4Error):
        _ask(client)


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("beside", [False, True], ids=["only-source", "another-active"])
def test_a_model_at_a_source_is_asked_with_its_login(gateway, monkeypatch, beside, stream):
    from r4.source import get_source_store

    assert _login(monkeypatch, *OIDC, "--gateway-url", gateway.url, "--profile", "site1") == 0
    if beside:
        _row("other", B_URL, api_key=KEY)
        get_source_store().set_active("other")
    assert _ask(_client(), stream=stream) == "hi"
    assert gateway.seen == [f"Bearer {OLD}"]


@pytest.mark.parametrize("beside", [False, True], ids=["only-source", "another-active"])
def test_an_open_client_follows_the_login_of_a_source(gateway, monkeypatch, beside):
    """One client, whose providers are built once: renewed, then logged out."""
    from r4.source import get_source_store

    site = ("--gateway-url", gateway.url, "--profile", "site1")
    first, renewed = _alice(1), _alice(2)
    _login(monkeypatch, *OIDC, *site, token=first)
    if beside:
        _row("other", B_URL, api_key=KEY)
        get_source_store().set_active("other")
    client = _client()
    _ask(client)
    _login(monkeypatch, *OIDC, *site, token=renewed)
    _ask(client)
    _end_login("logout", "site1")
    _refused(client)
    assert gateway.seen == [f"Bearer {first}", f"Bearer {renewed}", None]


def test_a_client_opened_before_the_login_uses_it(gateway, monkeypatch):
    from r4.source import get_source_store

    _row("other", B_URL, api_key=KEY)
    _row("site1", gateway.url)
    get_source_store().set_active("other")
    client = _client()
    _refused(client)
    _login(monkeypatch, *OIDC, "--gateway-url", gateway.url, "--profile", "site1")
    assert _ask(client) == "hi"
    assert gateway.seen == [None, f"Bearer {OLD}"]


def test_a_moved_source_sends_its_new_key_to_no_old_url(gateway):
    """The provider still dials the URL the source had when it was built."""
    from r4.source import get_source_store

    _row("other", B_URL, api_key=NEW)
    get_source_store().set_active("other")
    _row("site1", gateway.url, api_key=KEY)
    provider = _client().provider_registry.get("site1")
    assert provider.health().models_available == ["m"]
    _row("site1", A_URL, api_key=OLD)
    provider.health()
    get_source_store().remove("site1")
    provider.health()
    assert gateway.seen == [f"Bearer {KEY}", None, None]


def test_the_provider_check_uses_the_login(gateway, monkeypatch):
    from r4._cli.diagnostics import check_providers
    from r4.config import Config

    _login(monkeypatch, *OIDC, "--gateway-url", gateway.url, "--profile", "site1")
    for config in (Config.from_env(), None):
        assert check_providers(config)["providers"][0]["ok"] is True
    assert gateway.seen == [f"Bearer {OLD}"] * 2


# --- r4 auth login: one gateway for the whole command ------------------------


def _watched_login(monkeypatch, *argv: str, token: str = NEW, stdin: str = "") -> set:
    """``r4 auth login`` with its real steps: every (step, gateway) of a request."""
    import r4.curve_session
    import r4.project_sync
    from r4 import oidc
    from r4.client import Client

    asked = set()

    class Sessions:
        def __init__(self, umrs_base_url=None):
            self.url = umrs_base_url

        def ensure_session(self, sent):
            asked.add(("zmq", self.url, sent))

    def whoami(url, header):
        asked.add(("whoami", url, header["Authorization"].split()[1]))
        return {"user_id": "alice"}

    def projects(client, *_args, **_kwargs):
        asked.add(("projects", client._config.gateway_url, _sent(client._config).split()[1]))
        return {"adopted": [], "known": []}

    def site(client):
        asked.add(("site", client._config.gateway_url, _sent(client._config).split()[1]))

    for (module, name), step in REAL_STEPS.items():
        monkeypatch.setattr(module, name, step)
    monkeypatch.setattr(r4.curve_session, "CurveSessionManager", Sessions)
    monkeypatch.setattr(login_command, "_whoami", whoami)
    monkeypatch.setattr(
        login_command,
        "_fetch_connect_info",
        lambda url, jwt_token=None: asked.add(("connect-info", url, jwt_token)),
    )
    monkeypatch.setattr(login_command, "_fetch_zmq_from_health", lambda url: None)
    monkeypatch.setattr(r4.project_sync, "sync_server_projects", projects)
    monkeypatch.setattr(Client, "site_me", site)
    assert _login(monkeypatch, *argv, token=token, stdin=stdin) == 0
    asked.add(("browser", oidc.asked_gateway, token) if "--oidc" in argv else ("key",))
    return asked - {("key",)}


def _an_old_prompt_default() -> None:
    from r4.config import ProfileConfigStore
    from r4.source import get_source_store

    _row("default", A_URL)
    get_source_store().set_active("default")
    ProfileConfigStore().save("default", gateway_url="http://localhost:8080")


def _the_environment_names_it() -> None:
    from r4.config import ProfileConfigStore

    ProfileConfigStore().save("default", gateway_url=B_URL)


_KEY_STEPS = {"whoami", "site", "connect-info", "zmq", "projects"}


@pytest.mark.parametrize("how", ["oidc", "key"])
@pytest.mark.parametrize("state", [_an_old_prompt_default, _the_environment_names_it])
def test_a_login_naming_no_gateway_uses_one_for_every_step(home, monkeypatch, state, how):
    from r4.config import ProfileConfigStore
    from r4.source import get_source_store

    state()
    if state is _the_environment_names_it:
        monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    argv, secret, steps = (OIDC, NEW, {*_KEY_STEPS, "browser"})
    if how == "key":
        argv, secret, steps = (("--api-key-stdin",), KEY, _KEY_STEPS)
    asked = _watched_login(monkeypatch, *argv, stdin=KEY)
    assert asked == {(step, A_URL, secret) for step in steps}
    assert ProfileConfigStore().load("default")["login_gateway_url"] == A_URL
    assert get_source_store().get("default").url == A_URL
    monkeypatch.delenv("R4_GATEWAY_URL", raising=False)
    assert _sent() == f"Bearer {secret}"


@pytest.mark.parametrize("how", ["oidc", "key"])
def test_a_login_that_names_its_gateway_uses_that_one(home, monkeypatch, how):
    """Another source is active, and an older login was made there."""
    from r4.source import get_source_store

    _recorded("site2", B_URL, api_key="OTHER-KEY")
    _row("site2", B_URL, api_key="OTHER-KEY")
    get_source_store().set_active("site2")
    argv, secret = (OIDC, NEW) if how == "oidc" else (("--api-key-stdin",), KEY)
    asked = _watched_login(
        monkeypatch, *argv, "--gateway-url", A_URL, "--profile", "site1", stdin=KEY
    )
    assert {entry[1:] for entry in asked} == {(A_URL, secret)}


# --- r4 init --gateway-url names the gateway of the next login ---------------


def _login_at_a(old: str) -> None:
    """The login before ``r4 init``: still valid, expired, or none (another's row)."""
    from r4.source import get_source_store

    name = "other" if old == "none" else "default"
    if name == "default":
        _recorded(name, A_URL)
        _store_token(OLD, ends_in=3600 if old == "valid" else -60)
    _row(name, A_URL, login_profile="default" if name == "default" else None)
    get_source_store().set_active(name)


@pytest.mark.parametrize("how", ["oidc", "key"])
@pytest.mark.parametrize("old", ["valid", "expired", "none"])
def test_the_next_login_goes_to_the_gateway_init_named(home, monkeypatch, capsys, old, how):
    """The platform row of the old gateway is the active one."""
    from r4.config import ProfileConfigStore
    from r4.source import get_source_store

    _login_at_a(old)
    _init(monkeypatch, "--gateway-url", B_URL, code=0 if old == "valid" else 1)
    assert f"goes to {B_URL}" in capsys.readouterr().out
    argv, secret, steps = (OIDC, NEW, {*_KEY_STEPS, "browser"})
    if how == "key":
        argv, secret, steps = (("--api-key-stdin",), KEY, _KEY_STEPS)
    asked = _watched_login(monkeypatch, *argv, stdin=KEY)
    assert asked == {(step, B_URL, secret) for step in steps}
    assert "kept for" not in capsys.readouterr().err
    assert get_source_store().get("default").url == B_URL
    stored = ProfileConfigStore().load("default")
    assert (stored["login_gateway_url"], stored.get("init_gateway_url")) == (B_URL, None)


@pytest.mark.parametrize("named_by", ["R4_GATEWAY_URL", "R4_SOURCE", None])
@pytest.mark.parametrize("verdict", ["verified", "rejected"])
def test_a_login_at_inits_gateway_names_the_one_r4_uses(
    home, monkeypatch, capsys, named_by, verdict
):
    """That one got nothing, and r4 says how to log in there."""
    _init(monkeypatch, "--gateway-url", B_URL, code=1)
    _row("cc", A_URL)
    if named_by:
        monkeypatch.setenv(named_by, A_URL if named_by == "R4_GATEWAY_URL" else "cc")
    monkeypatch.setattr(login_command, "_verify_identity_via_whoami", lambda _profile: verdict)
    code = _login(monkeypatch, "--api-key-stdin", stdin=KEY)
    assert code == (1 if verdict == "rejected" else 0)
    noted = f"r4 auth login --gateway-url {A_URL}," in capsys.readouterr().err
    assert noted == bool(named_by)


def test_a_gateway_named_after_init_wins(home, monkeypatch):
    """By the login itself; init's word is then used up."""
    _login_at_a("valid")
    _init(monkeypatch, "--gateway-url", B_URL)
    asked = _watched_login(monkeypatch, *OIDC, "--gateway-url", A_URL)
    assert {entry[1] for entry in asked} == {A_URL}
    asked = _watched_login(monkeypatch, *OIDC)
    assert {entry[1] for entry in asked} == {A_URL}


def test_a_logout_keeps_the_gateway_init_named(home, monkeypatch):
    """The user logs out of A before the login at B; the row of A is still active."""
    _login_at_a("valid")
    _init(monkeypatch, "--gateway-url", B_URL)
    _end_login("logout", "default")
    asked = _watched_login(monkeypatch, *OIDC)
    assert {entry[1:] for entry in asked} == {(B_URL, NEW)}


def test_a_login_that_reuses_the_old_token_takes_it_nowhere(home, monkeypatch, capsys):
    """It obtains no credential: the token of A stays there, and r4 says so."""
    _login_at_a("valid")
    _init(monkeypatch, "--gateway-url", B_URL)
    asked = _watched_login(monkeypatch)
    assert {entry[1:] for entry in asked} == {(A_URL, OLD)}
    assert f"r4 auth login --gateway-url {B_URL} --oidc" in capsys.readouterr().err
    asked = _watched_login(monkeypatch, *OIDC)
    assert {entry[1:] for entry in asked} == {(B_URL, NEW)}


@pytest.mark.parametrize("site", [None, "two"], ids=["site-less", "renamed-to-its-site"])
def test_a_login_that_reuses_the_old_key_takes_it_along(home, monkeypatch, site):
    """A key goes to the gateway the user named beside it."""
    from r4.config import ProfileConfigStore

    _recorded("default", A_URL, api_key=KEY)
    _init(monkeypatch, "--gateway-url", B_URL)
    if site:
        monkeypatch.setattr(login_command, "_server_site_profile", lambda args: site)
    asked = _watched_login(monkeypatch)
    assert {entry[1:] for entry in asked} == {(B_URL, KEY)}
    assert _sent() == f"Bearer {KEY}"
    stored = ProfileConfigStore().load(site or "default")
    assert (stored["login_gateway_url"], stored.get("init_gateway_url")) == (B_URL, None)


def test_a_login_with_the_environments_key_goes_to_the_gateway_init_named(home, monkeypatch):
    """The stored login of A has expired: nothing of A's is reused."""
    monkeypatch.setenv("R4_API_KEY", KEY)
    _login_at_a("expired")
    _init(monkeypatch, "--gateway-url", B_URL)
    assert {entry[1:] for entry in _watched_login(monkeypatch)} == {(B_URL, KEY)}


def test_a_login_renamed_to_its_site_is_renewed_at_the_same_gateway(home, monkeypatch):
    """``default`` gets the old gateway's login back; init's word stays with it."""
    from r4.config import ProfileConfigStore

    _login_at_a("expired")
    _init(monkeypatch, "--gateway-url", B_URL, code=1)
    for token in (_alice(1), _alice(2)):
        monkeypatch.setattr(login_command, "_server_site_profile", lambda args: "two")
        asked = _watched_login(monkeypatch, *OIDC, token=token)
        assert {entry[1:] for entry in asked} == {(B_URL, token)}
        assert _sent() == f"Bearer {token}"
    assert ProfileConfigStore().load("two").get("init_gateway_url") is None


def test_a_credential_stored_by_init_uses_up_the_gateway_it_named(home, monkeypatch):
    """Also the built-in address, which counts only when the user named it."""
    from r4.config import ProfileConfigStore

    local = "http://localhost:8080"
    _login_at_a("expired")
    _init(monkeypatch, "--gateway-url", local, code=1)
    _init(monkeypatch, "--api-key", KEY)
    stored = ProfileConfigStore().load("default")
    assert (stored["login_gateway_url"], stored.get("init_gateway_url")) == (local, None)


def test_connect_info_is_sent_no_login_made_for_another_gateway(home, monkeypatch):
    asked = []
    _recorded("default", A_URL)
    _store_token(OLD)
    monkeypatch.setattr(
        login_command, "_fetch_connect_info", lambda url, jwt_token=None: asked.append(jwt_token)
    )
    monkeypatch.setattr(login_command, "_fetch_zmq_from_health", lambda url: None)
    for url in (B_URL, A_URL):
        REAL_STEPS[login_command, "_autodiscover_zmq_ports"]("default", url, "")
    assert asked == [None, OLD]


# --- a key given over a login that is still valid ----------------------------


def _give_key(monkeypatch, how: str, key: str) -> tuple[tuple[str, ...], str]:
    """The arguments and the standard input of a login with ``key``."""
    if how == "environment":
        monkeypatch.setenv("R4_API_KEY", key)
    argv = {"flag": ("--api-key", key), "stdin": ("--api-key-stdin",)}
    return argv.get(how, ()), key


@pytest.mark.parametrize("how", ["flag", "stdin", "environment"])
def test_every_step_of_a_key_login_uses_the_key(home, monkeypatch, how):
    """Fails before: the identity check and the ZMQ session used the old token."""
    from r4.auth import TokenStore

    _recorded("default", A_URL)
    _store_token(OLD)
    argv, stdin = _give_key(monkeypatch, how, KEY)
    asked = _watched_login(monkeypatch, *argv, stdin=stdin)
    assert {("whoami", A_URL, KEY), ("zmq", A_URL, KEY)} <= asked
    assert {entry[1:] for entry in asked} == {(A_URL, KEY)}
    assert _sent() == f"Bearer {KEY}", "the key that was checked is the one sent"
    assert TokenStore().load("default").access_token == OLD, "open sessions keep their login"
    if how == "environment":
        assert _holders(home, KEY) == []
        monkeypatch.delenv("R4_API_KEY")
        assert _sent() == f"Bearer {OLD}"


@pytest.mark.parametrize("how", ["flag", "stdin", "environment"])
def test_a_wrong_key_over_a_valid_login_is_not_verified(home, monkeypatch, capsys, how):
    _recorded("default", A_URL)
    _store_token(_alice(1))
    monkeypatch.setattr(login_command, "_verify_identity_via_whoami", REAL_VERIFY)
    monkeypatch.setattr(
        login_command,
        "_whoami",
        lambda _url, header: {"user_id": "alice"} if _alice(1) in str(header) else "rejected",
    )
    argv, stdin = _give_key(monkeypatch, how, _jwt(sub="bob"))
    assert _login(monkeypatch, *argv, stdin=stdin) == 1
    shown = capsys.readouterr()
    assert "Identity verified" not in shown.out and "alice" not in shown.out
    assert "rejected" in shown.err
    named = "R4_API_KEY" in shown.err and "saved" not in shown.err
    assert named is (how == "environment")


def _checked_login(monkeypatch, good: str, *argv: str, stdin: str = "") -> tuple[int, list]:
    """``r4 auth login`` at a gateway that accepts only ``good``: (exit, credentials checked)."""
    checked = []

    def whoami(_url, header):
        checked.append(header["Authorization"])
        return {"user_id": "alice"} if checked[-1] == f"Bearer {good}" else "rejected"

    monkeypatch.setattr(login_command, "_verify_identity_via_whoami", REAL_VERIFY)
    monkeypatch.setattr(login_command, "_whoami", whoami)
    return _login(monkeypatch, *argv, stdin=stdin), checked


@pytest.mark.parametrize("good", [OLD, KEY])
@pytest.mark.parametrize(
    ("named", "sent"), [({}, OLD), ({"R4_GATEWAY_URL": A_URL}, KEY)], ids=["row", "gateway"]
)
def test_a_plain_login_checks_the_credential_r4_sends(home, monkeypatch, capsys, named, sent, good):
    """A browser login, then ``R4_API_KEY``. r4 sends the token, and the key only when
    ``R4_GATEWAY_URL`` stands beside it. Fails before: the key was always checked."""
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    for name, value in {"R4_API_KEY": KEY, **named}.items():
        monkeypatch.setenv(name, value)
    assert _sent() == f"Bearer {sent}"
    code, checked = _checked_login(monkeypatch, good)
    assert (checked, _sent()) == ([f"Bearer {sent}"], f"Bearer {sent}")
    assert code == int(sent != good)
    assert ("R4_API_KEY" in capsys.readouterr().err) is ((sent, good) == (KEY, OLD))


@pytest.mark.parametrize("good", [OLD, KEY])
def test_a_plain_login_after_a_pasted_key_checks_that_key(home, monkeypatch, good):
    """Fails before: the token that stays for open sessions was checked, r4 sent the key."""
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    assert _login(monkeypatch, "--api-key-stdin", stdin=KEY) == 0
    code, checked = _checked_login(monkeypatch, good)
    assert (checked, _sent()) == ([f"Bearer {KEY}"], f"Bearer {KEY}")
    assert code == (0 if good == KEY else 1)


def test_a_plain_login_after_a_rejected_key_keeps_the_login_it_checks(home, monkeypatch):
    """Fails before: it checked the token, then moved r4 to the rejected key."""
    assert _login(monkeypatch, *OIDC, "--gateway-url", A_URL) == 0
    assert _checked_login(monkeypatch, OLD, "--api-key-stdin", stdin=KEY)[0] == 1
    assert _checked_login(monkeypatch, OLD) == (0, [f"Bearer {OLD}"])
    assert _sent() == f"Bearer {OLD}"


def test_a_given_or_stored_key_is_checked_beside_another_in_the_environment(home, monkeypatch):
    """Fails before: with no token, ``R4_API_KEY`` was checked, stored and sent instead."""
    monkeypatch.setenv("R4_API_KEY", "ENVIRONMENT-KEY")
    given = ("--api-key-stdin", "--gateway-url", A_URL)
    asked = _watched_login(monkeypatch, *given, stdin=KEY)
    assert {entry[1:] for entry in asked} == {(A_URL, KEY)}
    assert _checked_login(monkeypatch, KEY) == (0, [f"Bearer {KEY}"])
    assert _sent() == f"Bearer {KEY}" and _holders(home, "ENVIRONMENT-KEY") == []


@pytest.mark.parametrize("older", [(), (NEW,)], ids=["empty", "token"])
@pytest.mark.parametrize(("argv", "login"), [(("--api-key-stdin",), KEY), (OIDC, OLD)])
def test_a_login_that_r4_does_not_send_is_told(home, monkeypatch, capsys, older, argv, login):
    """Fails before: the login was reported verified, and r4 went on sending the
    old ``R4_API_KEY`` without a word."""
    monkeypatch.setenv("R4_API_KEY", "STALE")
    monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    for token in older:
        _recorded("default", A_URL)
        _store_token(token)
    checked = _checked_login(monkeypatch, login, *argv, "--gateway-url", A_URL, stdin=KEY)
    assert checked == (0, [f"Bearer {login}"])
    shown = capsys.readouterr().err
    assert "r4 still sends the key in R4_API_KEY" in shown and "STALE" not in shown
    assert _sent() == "Bearer STALE"
    monkeypatch.delenv("R4_API_KEY")
    assert _sent() == f"Bearer {login}", "the note's advice helps"


@pytest.mark.parametrize(("argv", "login"), [(("--api-key-stdin",), KEY), (OIDC, OLD)])
def test_a_login_that_r4_sends_gets_no_note(home, monkeypatch, capsys, argv, login):
    monkeypatch.setenv("R4_API_KEY", "STALE")
    assert _login(monkeypatch, *argv, "--gateway-url", A_URL, stdin=KEY) == 0
    assert _sent() == f"Bearer {login}"
    assert "still sends" not in capsys.readouterr().err


@pytest.mark.parametrize("variable", ["R4_API_KEY", "R4_API_KEY_DEFAULT"])
def test_an_environment_key_beside_a_login_is_written_nowhere(home, monkeypatch, variable):
    """Also when the server's site renames the login. Fails before for the variable
    of the profile: it was looked for under the new name."""
    from r4.source import get_source_store

    _recorded("default", A_URL)
    _store_token(OLD)
    _row("default", A_URL)
    get_source_store().set_active("default")
    monkeypatch.setenv(variable, KEY)
    _rename_to_site1(monkeypatch)
    code, checked = _checked_login(monkeypatch, KEY)
    assert (code, checked) == (0, [f"Bearer {KEY}"])
    assert _holders(home, KEY) == []
    assert _sent() == f"Bearer {KEY}"


def test_no_option_shares_its_name_with_what_a_login_notes(home):
    """The login keeps what it found in ``args``. An option of the same name gives
    that name a value before the login starts."""
    import ast
    from pathlib import Path

    from r4._cli import site_login
    from r4._cli.auth import AuthCommand
    from r4._cli.login import LoginCommand

    parser = ArgumentParser(prog="r4")
    commands = parser.add_subparsers(dest="command")
    for command in (AuthCommand(), LoginCommand()):
        command.register(commands)
    options = {*vars(parser.parse_args(["auth", "login"])), *vars(parser.parse_args(["login"]))}
    written = {
        node.attr
        for module in (login_command, site_login)
        for node in ast.walk(ast.parse(Path(module.__file__).read_text()))
        if isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store)
        if getattr(node.value, "id", "") == "args"
    }
    assert {"_checked_login", "_home", "login_site"} <= written
    filled_in = {"api_key", "gateway_url", "oidc", "oidc_issuer", "profile", "project"}
    assert written & options == filled_in


def test_a_browser_login_uses_its_token_in_every_step(home, monkeypatch):
    """Fails before: the site name and the projects were asked with ``R4_API_KEY``."""
    monkeypatch.setenv("R4_API_KEY", KEY)
    asked = _watched_login(monkeypatch, *OIDC, "--gateway-url", A_URL)
    assert {entry[1:] for entry in asked} == {(A_URL, NEW)}
    assert _sent() == f"Bearer {NEW}"


def test_a_key_login_names_no_user_of_an_ended_login(home, monkeypatch, capsys):
    """Fails before: the claims and the user name came from the ended token."""
    from r4.config import ProfileConfigStore

    _recorded("default", A_URL)
    _store_token(_alice(1), ends_in=-10)
    assert _login(monkeypatch, "--api-key-stdin", stdin=_jwt(sub="bob")) == 0
    assert ProfileConfigStore().load("default")["umrs_username"] == "bob"
    assert "alice" not in capsys.readouterr().out


def test_a_browser_login_is_checked_with_its_token_beside_an_environment_key(home, monkeypatch):
    _recorded("default", A_URL)
    _store_token(OLD)
    monkeypatch.setenv("R4_API_KEY", KEY)
    asked = _watched_login(monkeypatch, *OIDC)
    assert {("whoami", A_URL, NEW), ("zmq", A_URL, NEW)} <= asked


# --- r4 onboard: one gateway for every step ----------------------------------


def _onboard(
    monkeypatch, *, succeeds: bool = True, browser: bool = True, key: str = ""
) -> list[tuple]:
    """``r4 onboard`` for A with a browser login and the health check: (step, gateway),
    and what the health check sends."""
    from argparse import Namespace

    from r4 import oidc
    from r4._cli import onboard
    from r4.auth import TokenInfo

    asked = []

    def provider_login(auth, *, gateway_url=None, **_kwargs):
        asked.append(("browser", gateway_url))
        if not succeeds:
            return oidc.OIDCLoginResult(success=False, error_description="denied")
        info = TokenInfo(NEW, expires_at=time.time() + 3600)
        auth.save_token(info)
        return oidc.OIDCLoginResult(success=True, token=info)

    inputs = dict.fromkeys(("api_key", "project_id", "umrs_username"), "")
    inputs.update(gateway_url=A_URL.removeprefix("https://"), model="m", api_key=key)
    monkeypatch.setattr(onboard, "_collect_onboard_inputs", lambda: inputs)
    monkeypatch.setattr(onboard, "_yes_no", lambda msg, **_k: browser or "OIDC" not in msg)
    monkeypatch.setattr(onboard, "_maybe_scaffold_briefing", lambda: None)
    monkeypatch.setattr(
        onboard,
        "_check_gateway_readiness",
        lambda client: asked.append(("health", client._config.gateway_url, _sent(client._config))),
    )
    for name in ("_check_rag_readiness", "_check_mcp_readiness"):
        monkeypatch.setattr(onboard, name, lambda *_a: None)
    monkeypatch.setattr(oidc, "oidc_login", provider_login)
    monkeypatch.setattr(
        _helpers,
        "_try_zmq_session_bootstrap",
        lambda _token, gateway: asked.append(("zmq", gateway)),
    )
    monkeypatch.setenv("R4_OIDC_ISSUER", "https://idp.example")
    monkeypatch.setenv("R4_OIDC_CLIENT_ID", "test-client")
    assert onboard._run_onboard(Namespace(profile="default")) == 0
    return asked


def test_onboard_logs_in_at_the_gateway_it_asked_for(home, monkeypatch):
    """Fails before: the browser login went to the gateway of the environment, and
    the health check used the key of the environment, not the new login."""
    from r4.source import get_source_store

    monkeypatch.setenv("R4_GATEWAY_URL", B_URL)
    monkeypatch.setenv("R4_API_KEY", KEY)
    health = ("health", A_URL, f"Bearer {NEW}")
    assert _onboard(monkeypatch) == [("browser", A_URL), ("zmq", A_URL), health]
    row = get_source_store().get("default")
    assert (row.url, row.login_profile, row.api_key) == (A_URL, "default", None)
    monkeypatch.delenv("R4_GATEWAY_URL")
    monkeypatch.delenv("R4_API_KEY")
    assert _sent() == f"Bearer {NEW}"


def test_onboard_names_the_login_to_repeat(home, monkeypatch, capsys):
    from r4.source import get_source_store

    assert ("browser", A_URL) in _onboard(monkeypatch, succeeds=False)
    assert f"--gateway-url {A_URL}" in capsys.readouterr().err
    assert get_source_store().get("default").login_profile is None


@pytest.mark.parametrize("gateway", [None, A_URL, B_URL])
@pytest.mark.parametrize("asked_for", [False, True], ids=["declined", "failed"])
def test_onboard_without_a_login_checks_what_r4_sends(home, monkeypatch, gateway, asked_for):
    """Fails before: it checked the older token, and r4 sent the key."""
    from r4.config import Config

    _recorded("default", A_URL)
    _store_token(OLD)
    monkeypatch.setenv("R4_API_KEY", KEY)
    if gateway:
        monkeypatch.setenv("R4_GATEWAY_URL", gateway)
    asked = _onboard(monkeypatch, succeeds=False, browser=asked_for)
    if gateway == B_URL:  # the key beside R4_GATEWAY_URL is for that gateway only
        assert asked[-1] == ("health", A_URL, f"Bearer {OLD}")
        return
    assert asked[-1] == ("health", A_URL, _sent(Config.from_env("default")))
    assert _sent() == f"Bearer {KEY}"


@pytest.mark.parametrize("key", [KEY, ""], ids=["key", "browser"])
def test_onboard_tells_that_r4_does_not_send_its_login(home, monkeypatch, capsys, key):
    monkeypatch.setenv("R4_API_KEY", "STALE")
    monkeypatch.setenv("R4_GATEWAY_URL", A_URL)
    assert _onboard(monkeypatch, key=key)[-1] == ("health", A_URL, f"Bearer {key or NEW}")
    assert "r4 still sends the key in R4_API_KEY" in capsys.readouterr().err
