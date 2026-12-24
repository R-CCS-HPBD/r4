"""Regression coverage for site-named JWT login profiles (D-37/OL-8)."""

from __future__ import annotations

import base64
import json
from argparse import ArgumentParser

import pytest

from r4._cli import login
from r4._cli.login import LoginCommand


def _jwt_segment(value: dict) -> str:
    encoded = base64.urlsafe_b64encode(json.dumps(value).encode())
    return encoded.rstrip(b"=").decode("ascii")


def _jwt(claims: dict) -> str:
    header = _jwt_segment({"alg": "none", "typ": "JWT"})
    return f"{header}.{_jwt_segment(claims)}.signature"


def _parser(*, auth: bool) -> ArgumentParser:
    parser = ArgumentParser(prog="r4")
    subparsers = parser.add_subparsers(dest="command")
    if auth:
        from r4._cli.auth import AuthCommand

        AuthCommand().register(subparsers)
    else:
        LoginCommand().register(subparsers)
    return parser


def _login_profile(monkeypatch, claims: dict, *options: str, auth: bool = False) -> str:
    """Run the real parser, JWT backfill, and profile sanitization path."""
    command = ["auth", "login"] if auth else ["login"]
    args = _parser(auth=auth).parse_args([*command, "--api-key", _jwt(claims), *options])

    # Keep the test at the login boundary without credentials, network, or
    # configuration writes. JWT decoding and profile selection stay real.
    for name in (
        "_prompt_missing_login_inputs",
        "_save_login_profile_settings",
        "_record_login_home",
        "_display_jwt_info",
        "_auto_populate_umrs_username",
        "_finish_login",
    ):
        monkeypatch.setattr(login, name, lambda *_args, **_kwargs: None)
    monkeypatch.setattr(login, "_verify_identity_via_whoami", lambda _profile: None)
    monkeypatch.setattr(login, "_report_login_outcome", lambda *_args: True)
    monkeypatch.setattr("r4._cli._helpers._configure_profile_auth", lambda *_args, **_kwargs: True)

    assert LoginCommand().handle(args) == 0
    return args.profile


def _run_login(
    monkeypatch,
    tmp_path,
    claims: dict,
    *options: str,
    whoami_site: str | None = None,
    verdict: str = login.VERIFIED,
):
    """Run login with only its identity and server-site calls replaced."""
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    monkeypatch.setattr("r4._cli._helpers._configure_profile_auth", lambda *a, **kw: True)
    monkeypatch.setattr(login, "_verify_identity_via_whoami", lambda _profile: verdict)
    monkeypatch.setattr(login, "_finish_login", lambda _args: None)
    monkeypatch.setattr(login, "_select_login_platform", lambda _profile: None)
    monkeypatch.setattr(login, "_display_jwt_info", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(login, "_auto_populate_umrs_username", lambda _args: None)

    class _SiteClient:
        def __init__(self, config):
            self.config = config

        def site_me(self):
            return {"site": whoami_site}

    monkeypatch.setattr("r4.client.Client", _SiteClient)
    args = _parser(auth=False).parse_args(
        ["login", "--api-key", _jwt(claims), "--gateway-url", "https://gateway.example", *options]
    )
    assert LoginCommand().handle(args) == 0
    return args


def test_site_claim_names_login_profile(monkeypatch):
    profiles = [
        _login_profile(monkeypatch, {"site": "site one\u2028"}),
        _login_profile(monkeypatch, {"site": "site two\u2028"}),
    ]

    assert profiles == ["siteone", "sitetwo"]
    assert profiles[0] != profiles[1]


def test_legacy_profile_claim_is_fallback(monkeypatch):
    assert _login_profile(monkeypatch, {"profile": "legacy-site"}) == "legacy-site"
    selected = _login_profile(monkeypatch, {"profile": "legacy-site"}, "--profile", "chosen")
    assert selected == "chosen"


def test_site_claim_precedes_legacy_profile(monkeypatch):
    claims = {"site": "server-site", "profile": "legacy-site"}
    assert _login_profile(monkeypatch, claims) == "server-site"


@pytest.mark.parametrize("auth", [False, True], ids=["login", "auth-login"])
@pytest.mark.parametrize("profile", ["chosen", "default"])
def test_explicit_profile_overrides_token_identity(monkeypatch, auth, profile):
    claims = {"site": "server-site", "profile": "legacy-site"}
    selected = _login_profile(monkeypatch, claims, "--profile", profile, auth=auth)
    assert selected == profile


def test_claimless_login_keeps_default_profile(monkeypatch):
    assert _login_profile(monkeypatch, {}) == "default"


def test_login_records_token_site_as_default_venue(monkeypatch, tmp_path):
    from r4.config import ProfileConfigStore

    args = _run_login(monkeypatch, tmp_path, {"site": "server-site"})

    assert args.profile == "server-site"
    stored = ProfileConfigStore().load("server-site")
    assert stored["session_default_venue"] == "cluster:server-site"


def test_login_records_whoami_site_as_default_venue(monkeypatch, tmp_path):
    from r4.config import ProfileConfigStore

    args = _run_login(monkeypatch, tmp_path, {}, whoami_site="server-site")

    assert args.profile == "server-site"
    stored = ProfileConfigStore().load("server-site")
    assert stored["session_default_venue"] == "cluster:server-site"


def test_explicit_profile_receives_token_site_venue(monkeypatch, tmp_path):
    from r4.config import ProfileConfigStore

    args = _run_login(monkeypatch, tmp_path, {"site": "server-site"}, "--profile", "chosen")

    assert args.profile == "chosen"
    assert ProfileConfigStore().load("chosen")["session_default_venue"] == "cluster:server-site"
    assert ProfileConfigStore().load("server-site") == {}


@pytest.mark.parametrize("site", ["local", "frontend"])
def test_reserved_site_names_are_still_cluster_venues(monkeypatch, tmp_path, site):
    from r4.config import ProfileConfigStore

    _run_login(monkeypatch, tmp_path, {"site": site})

    assert ProfileConfigStore().load(site)["session_default_venue"] == f"cluster:{site}"


@pytest.mark.parametrize("verdict", [login.VERIFIED, "unverified: offline"])
def test_login_without_a_site_preserves_existing_venue(monkeypatch, tmp_path, verdict):
    from r4.config import ProfileConfigStore

    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    ProfileConfigStore().save("default", session_default_venue="cluster:existing")

    _run_login(monkeypatch, tmp_path, {}, verdict=verdict)

    assert ProfileConfigStore().load("default")["session_default_venue"] == "cluster:existing"


def test_invalid_site_does_not_replace_existing_venue(monkeypatch, tmp_path):
    from r4.config import ProfileConfigStore

    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "r4"))
    ProfileConfigStore().save("chosen", session_default_venue="cluster:existing")

    _run_login(monkeypatch, tmp_path, {"site": "not a valid site"}, "--profile", "chosen")

    assert ProfileConfigStore().load("chosen")["session_default_venue"] == "cluster:existing"
