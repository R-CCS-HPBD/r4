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
