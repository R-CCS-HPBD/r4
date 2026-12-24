"""After a login, r4 runs under the profile the login was saved to.

r4 0.3.3 saved a login without ``--profile`` under its server's site name and
kept running under ``default``: the chosen model, the user and the project
were not used (public stand-alone test of v0.3.3, 2026-12-23).
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import time
from typing import Any

import pytest

A, B = "https://a.example", "https://b.example"
SITES = {A: "alpha", B: "beta"}


def _jwt(**claims: Any) -> str:
    def part(value: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()

    return f"{part({'alg': 'none'})}.{part(claims)}.sig"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """Scratch config, no r4 environment, a server that names its site."""
    import r4.auth
    import r4.config
    from r4._cli import login

    for name in ("R4_PROFILE", "R4_SOURCE", "R4_GATEWAY_URL", "R4_MODEL", "R4_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("R4_PROJECT_ID", raising=False)
    monkeypatch.delenv("UMRS_USERNAME", raising=False)
    monkeypatch.delenv("R4_CONFIG_HOME", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(r4.config, "_config", None)
    monkeypatch.setattr(r4.auth, "_auth_manager", None)
    for name in (
        "_sync_umrs_client_profile",
        "_ensure_umrs_user_config",
        "_try_zmq_session_bootstrap_with_profile",
        "_sync_projects_from_server",
    ):
        monkeypatch.setattr(login, name, lambda *a, **k: None)
    monkeypatch.setattr(login, "_verify_identity_via_whoami", lambda _p: login.VERIFIED)

    class _SiteClient:
        def __init__(self, config):
            self.url = config.gateway_url

        def site_me(self):
            return {"site": SITES[self.url]}

    monkeypatch.setattr("r4.client.Client", _SiteClient)
    return monkeypatch


def _login(monkeypatch, url: str, user: str, *options: str, **claims: Any) -> str:
    from r4._cli.auth import AuthCommand
    from r4._cli.login import LoginCommand

    key = _jwt(sub=user, **claims)
    parser = argparse.ArgumentParser(prog="r4")
    AuthCommand().register(parser.add_subparsers(dest="command"))
    monkeypatch.setattr("sys.stdin", io.StringIO(key + "\n"))
    argv = ["auth", "login", "--api-key-stdin", "--gateway-url", url, *options]
    assert LoginCommand().handle(parser.parse_args(argv)) == 0
    return key


def _source(name: str, url: str) -> None:
    from r4.source import Source, get_source_store

    get_source_store().add(Source(name=name, kind="platform", url=url))


def _now():
    from r4.config import Config

    return Config.from_env()


@pytest.mark.parametrize("claims", [{}, {"site": "alpha"}], ids=["server-site", "token-site"])
@pytest.mark.parametrize("registered", [True, False], ids=["source", "no-source"])
def test_the_login_just_made_is_the_one_used(home, claims, registered):
    """Fails on 0.3.3: the profile stayed ``default`` with the built-in model."""
    if registered:
        _source("stack", A)
    key = _login(home, A, "ann", "--model", "my-model", **claims)
    config = _now()
    assert (config.profile, config.model, config.gateway_url) == ("alpha", "my-model", A)
    assert (config.umrs_username, config.api_key or key) == ("ann", key)


@pytest.mark.parametrize("claims", [{}, {"site": "alpha"}], ids=["server-site", "token-site"])
def test_an_upgraded_users_settings_follow_their_next_login(home, claims):
    """A login made by 0.3.2 lives in ``default``; the next one keeps its model."""
    from r4.config import ProfileConfigStore

    _source("stack", A)
    ProfileConfigStore().save(
        "default", model="old-model", api_key="OLD", login_gateway_url=A, umrs_username="ann"
    )
    assert (_now().profile, _now().model) == ("default", "old-model")
    key = _login(home, A, "ann", **claims)
    assert (_now().profile, _now().model) == ("alpha", "old-model")
    assert ProfileConfigStore().load("alpha")["api_key"] == key


@pytest.mark.parametrize("claims", [{}, {"site": "beta"}], ids=["server-site", "token-site"])
def test_a_second_server_never_takes_over_the_first_login(home, claims):
    from r4.auth import TokenInfo, TokenStore
    from r4.config import ProfileConfigStore

    first = {"model": "a-model", "api_key": "A-KEY", "login_gateway_url": A, "project_id": "a-proj"}
    ProfileConfigStore().save("default", **first)
    TokenStore().save(TokenInfo(access_token="A-TOKEN"), "default")
    _login(home, B, "bob", **claims)
    kept = ProfileConfigStore().load("default")
    assert {key: kept.get(key) for key in first} == first
    assert TokenStore().load("default").access_token == "A-TOKEN"
    beta = ProfileConfigStore().load("beta")
    assert beta["login_gateway_url"] == B
    assert "a-model" not in beta.values() and "a-proj" not in beta.values()


def test_the_profile_follows_the_platform_in_use(home):
    from r4.source import get_source_store

    _source("one", A)
    _source("two", B)
    _login(home, A, "ann", "--model", "a-model")
    _login(home, B, "bob", "--model", "b-model")
    assert (_now().profile, _now().model) == ("beta", "b-model")
    get_source_store().set_active("one")
    assert (_now().profile, _now().model) == ("alpha", "a-model")
    home.setenv("R4_SOURCE", "two")
    assert (_now().profile, _now().model) == ("beta", "b-model")


def test_a_gateway_in_the_environment_never_gets_another_servers_login(home):
    _source("one", A)
    key = _login(home, A, "ann")
    home.setenv("R4_GATEWAY_URL", B)
    assert _now().profile == "default"
    assert _now().api_key != key


def test_a_profile_the_user_names_is_used_only_when_named(home):
    _login(home, A, "ann", "--model", "a-model")
    _login(home, A, "eve", "--profile", "second", "--model", "e-model")
    assert (_now().profile, _now().model) == ("alpha", "a-model")
    home.setenv("R4_PROFILE", "second")
    assert (_now().profile, _now().model) == ("second", "e-model")


def test_naming_default_goes_back_to_it(home):
    _login(home, A, "ann", "--model", "a-model")
    time.sleep(0.01)
    _login(home, A, "ann", "--profile", "default", "--model", "d-model", site="alpha")
    assert (_now().profile, _now().model) == ("default", "d-model")


def test_a_setting_removed_later_does_not_come_back(home):
    from r4.config import ProfileConfigStore

    store = ProfileConfigStore()
    store.save("default", model="old-model", api_key="OLD", login_gateway_url=A)
    _login(home, A, "ann", site="alpha")
    store.save("alpha", model=None)
    _login(home, A, "ann", site="alpha")
    assert "model" not in store.load("alpha")


def test_logout_without_a_source_ends_the_login_in_use(home):
    from r4._cli.logout import _resolve_logout_profile

    _login(home, A, "ann")
    assert _resolve_logout_profile(argparse.Namespace(profile=None)) == "alpha"


def test_an_unreadable_store_falls_back_to_default(home):
    from r4 import runtime_profile

    home.setattr(runtime_profile, "_selected_profile", lambda: 1 / 0)
    assert runtime_profile.runtime_profile_name() == "default"
