"""One login, a short token for each site (ADR-137 D-4, D-6 to D-9, 2026-12-24).

Every test runs over the fake login service, and over the real one where the
``umrs`` package has it (``login_service_fakes``).
"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from argparse import ArgumentParser
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import pytest
from login_service_fakes import (
    Account,
    claims_of,
    free_port,
    old_token,
    open_institution,
    person_with_a_browser,
)

from r4 import login_service, site_tokens
from r4.auth import LoginGrant, TokenInfo, TokenStore

_ENV = ("R4_API_KEY", "R4_GATEWAY_URL", "R4_PROFILE", "R4_SOURCE", "UMRS_USERNAME", "UMRS_JWT")


@pytest.fixture
def home(tmp_path, monkeypatch):
    import r4.auth
    import r4.config

    root = tmp_path / "home"
    root.mkdir()
    monkeypatch.setenv("XDG_CONFIG_HOME", str(root))
    monkeypatch.setenv("UMRS_CONFIG", str(root / "umrs"))
    monkeypatch.setenv("R4_USE_UMRS_TRANSPORT", "0")
    monkeypatch.chdir(root)
    for name in _ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(r4.config, "_config", None)
    monkeypatch.setattr(r4.auth, "_auth_manager", None)
    site_tokens._refusals.clear()
    return root


@pytest.fixture(params=["fake", "real"])
def open_one(request, tmp_path, home, monkeypatch):
    """Opens an institution; the browser logs in there as its ``issuer.who``."""
    servers, port = [], free_port()
    monkeypatch.setenv("R4_OIDC_CALLBACK_PORT", str(port))

    def opened(**options):
        found, server = open_institution(
            tmp_path, real=request.param == "real", port=port, **options
        )
        servers.append(server)
        monkeypatch.setattr("webbrowser.open", person_with_a_browser(found))
        return found

    yield opened
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def institution(open_one):
    return open_one()


def _row(name: str, gateway: str, key: str | None = None) -> None:
    from r4.source import Source, get_source_store

    get_source_store().add(Source(name, "platform", gateway, api_key=key))


def _run(*argv: str) -> int:
    from r4._cli.auth import AuthCommand
    from r4._cli.login import LoginCommand
    from r4._cli.logout import LogoutCommand
    from r4._cli.refresh import RefreshCommand

    parser = ArgumentParser(prog="r4")
    AuthCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["auth", *argv])
    handlers = {"login": LoginCommand, "logout": LogoutCommand, "refresh": RefreshCommand}
    return handlers[argv[0]]().handle(args)


def _login(institution, monkeypatch, *argv: str, site: str = "site-a") -> int:
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    return _run("login", "--oidc", "--gateway-url", institution.site(site), *argv)


def _rows() -> dict:
    from r4.source import get_platform_sources

    return {row.name: row for row in get_platform_sources()}


def _config(name: str):
    from r4.config import Config
    from r4.source_context import config_for_source

    return config_for_source(_rows()[name], Config.from_env())


def _read(name: str) -> dict:
    from r4._http import HTTPCore

    config = _config(name)
    return HTTPCore(config).request("GET", f"{config.gateway_url}/gw/projects/p1")


def _set_login(profile: str, **changes) -> TokenInfo:
    """Change the stored token of a site, as time would."""
    from dataclasses import replace

    token = replace(TokenStore().load(profile), **changes)
    TokenStore().save(token, profile)
    return token


def _nearly_over(profile: str) -> TokenInfo:
    now = time.time()
    return _set_login(profile, expires_at=now + 100, received_at=now - 3500)


def _grant() -> LoginGrant:
    (found,) = TokenStore().grants()
    return found


# ── one login, two sites ─────────────────────────────────────────────────────


def test_one_login_gives_each_site_its_own_token(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0

    assert "Logged in as alice, for every site" in capsys.readouterr().out
    states = [(name, row.account_state) for name, row in sorted(_rows().items())]
    assert states == [("site-a", "enabled"), ("site-b", "enabled")]
    for site in ("site-a", "site-b"):
        assert _read(site)["site"] == site
        (token,) = set(institution.tokens_at(site))
        assert claims_of(token)["aud"] == site
        assert institution.exchanges(site) == 1


def test_the_grant_goes_to_the_login_service_only(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    _read("site-a"), _read("site-b")
    grant = _grant().grant

    carried = [r.path for r in institution.seen if grant in f"{r.path}{r.body}{r.headers}"]
    assert {path.split("/")[1] for path in carried} == {"login"}
    assert not any(r.bearer for r in institution.sent_to("/login"))


def test_the_grant_is_in_no_output_and_one_private_file(
    institution, monkeypatch, capsys, caplog, home
):
    caplog.set_level(logging.DEBUG)
    assert _login(institution, monkeypatch) == 0
    _read("site-a")
    grant, printed = _grant().grant, capsys.readouterr()
    assert grant not in printed.out + printed.err + caplog.text + repr(_grant())
    files = [p for p in home.rglob("*") if p.is_file()]
    (holder,) = [p for p in files if grant in p.read_text()]
    assert holder.name == "tokens.json"
    assert holder.stat().st_mode & 0o077 == 0


def test_no_child_process_gets_the_grant(institution, monkeypatch):
    from r4.source_context import sent_credential, transport_session_fields

    assert _login(institution, monkeypatch) == 0
    config, grant = _config("site-b"), _grant().grant
    assert claims_of(sent_credential(config))["aud"] == "site-b"
    assert grant not in f"{config}{vars(config)}{transport_session_fields(config)}"
    assert grant not in json.dumps(dict(os.environ))


def test_a_site_token_never_goes_to_another_site_or_origin(institution, monkeypatch):
    from r4.source_context import login_token

    assert _login(institution, monkeypatch) == 0
    assert login_token("site-a", institution.site("site-a"))
    assert login_token("site-a", institution.site("site-b")) is None
    assert login_token("site-a", "https://elsewhere.example/site-a") is None


@pytest.mark.parametrize(
    "path", ["//evil.example/x", "/a/../b", "https://evil.example", "/a@b", "/a?b", "", None, 3]
)
def test_a_site_address_stays_on_the_origin_of_the_login(path):
    assert login_service.on_origin("https://hpc.example/login", path) is None


def test_a_login_service_is_not_used_without_tls():
    grant = LoginGrant("http://hpc.example/login", "umrs-grant-x", "alice", 0.0)
    with pytest.raises(login_service.LoginRefused, match="https only"):
        login_service.sites(grant)


def test_a_refused_login_stores_nothing(institution, monkeypatch, capsys):
    institution.issuer.who = "nobody"
    assert _login(institution, monkeypatch) == 1
    err = capsys.readouterr().err
    assert "Login failed" in err and "administrator to add you" in err
    assert not TokenStore().grants() and not _rows()


# ── a server without one ─────────────────────────────────────────────────────


def test_an_older_server_gets_the_login_it_always_had(institution, monkeypatch):
    from r4 import oidc
    from r4.config import Config
    from r4.source_context import profile_header

    institution.names = None

    def provider_login(auth, **_kwargs):
        auth.save_token(TokenInfo("OIDC-TOKEN", expires_at=time.time() + 3600))
        return oidc.OIDCLoginResult(success=True, token=auth.token_store.load(auth.profile))

    monkeypatch.setattr(oidc, "oidc_login", provider_login)
    monkeypatch.setenv("R4_OIDC_ISSUER", "https://idp.example")
    monkeypatch.setenv("R4_OIDC_CLIENT_ID", "test-client")
    monkeypatch.setattr("r4._cli.login._verify_identity_via_whoami", lambda _p: "unverified")
    assert _login(institution, monkeypatch) == 0
    assert not institution.sent_to("/login") and not TokenStore().grants()
    assert profile_header(Config.from_env()) == {"Authorization": "Bearer OIDC-TOKEN"}
    entry = json.loads(TokenStore()._token_file.read_text())["default"]
    kept = {"access_token", "token_type", "expires_at", "refresh_token", "scope"}
    assert set(entry) == kept


def test_a_pasted_key_does_not_ask_for_a_login_service(institution, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO("PASTED-KEY"))
    _run("login", "--api-key-stdin", "--gateway-url", institution.site("site-a"))
    assert not institution.sent_to("/.well-known")
    assert not TokenStore().grants()


def _time_left(profile: str, seconds: float) -> None:
    now = time.time()
    _set_login(profile, expires_at=now + seconds, received_at=now - 3500)


def _refused_key(institution) -> str:
    key = old_token("bob", institution.site("site-a"))
    institution.refused.add(key)
    return key


def _bearers(institution, site: str) -> set[str]:
    return {r.bearer for r in institution.sent_to(f"/{site}/gw") if r.bearer}


@pytest.mark.parametrize("left", [-10, 100, 3000])
def test_a_wrong_key_over_a_site_login_is_not_verified(institution, monkeypatch, capsys, left):
    """Fails before with -10: the ended token was renewed, and checked for the key."""
    assert _login(institution, monkeypatch) == 0
    _time_left("site-a", left)
    institution.seen.clear()
    wrong = _refused_key(institution)
    monkeypatch.setattr("sys.stdin", io.StringIO(wrong))
    where = ("--profile", "site-a", "--gateway-url", institution.site("site-a"))
    assert _run("login", "--api-key-stdin", *where) == 1
    assert _bearers(institution, "site-a") == {wrong}
    assert "rejected" in capsys.readouterr().err


@pytest.mark.parametrize("left", [-10, 100, 3000])
def test_a_plain_site_login_checks_the_token_r4_sends(institution, monkeypatch, left):
    """``R4_API_KEY`` does not replace a login that the site's row names. Fails
    before with 3000: the key was checked, and the login ended with an error."""
    from r4.config import Config
    from r4.source_context import sent_credential

    assert _login(institution, monkeypatch) == 0
    monkeypatch.setenv("R4_API_KEY", _refused_key(institution))
    _time_left("site-a", left)
    institution.seen.clear()
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    where = ("--profile", "site-a", "--gateway-url", institution.site("site-a"))
    assert _run("login", *where) == 0
    sent = sent_credential(Config.from_env("site-a"))
    assert _bearers(institution, "site-a") == {sent} and claims_of(sent)["aud"] == "site-a"


# ── where the login service is ───────────────────────────────────────────────


def test_only_the_origin_names_the_login_service(institution, monkeypatch):
    institution.instead["/site-a/auth/login-service"] = (200, {}, {"login_path": "/site-a/x"})
    assert _login(institution, monkeypatch) == 0
    assert _grant().url == f"{institution.url}/login"
    (asked,) = institution.sent_to("/.well-known")
    assert asked.path == "/.well-known/umrs-login" and not asked.bearer
    assert not [r for r in institution.seen if "login-service" in r.path]


_SAID = {"version": 1, "login_path": "/login"}


@pytest.mark.parametrize(
    "answer",
    [
        (404, {}, _SAID),
        (200, {}, "<html>login</html>"),
        (200, {}, [_SAID]),
        (200, {}, {"login_path": "/login"}),
        (200, {}, {**_SAID, "version": 2}),
        (200, {}, {**_SAID, "version": True}),
        (200, {}, {**_SAID, "login_path": "https://evil.example/login"}),
        (200, {}, {**_SAID, "login_path": "//evil.example"}),
        (200, {}, {**_SAID, "login_path": "/site-c/../login"}),
        (302, {"location": "/said"}, _SAID),
    ],
)
def test_any_other_answer_names_no_login_service(institution, answer):
    institution.instead["/.well-known/umrs-login"] = answer
    institution.instead["/said"] = (200, {}, _SAID)
    assert login_service.discover(institution.site("site-a")) is None
    assert not institution.sent_to("/said")


@pytest.mark.parametrize("path", ["/site-a", "/site-a/", "/site-a/fake", "/site-b/fake"])
def test_a_path_of_a_known_site_is_no_login_service(institution, home, path):
    _row("other", institution.site("site-b"))
    institution.names = {"version": 1, "login_path": path}
    assert login_service.discover(institution.site("site-a")) is None
    institution.names = {"version": 1, "login_path": "/site-a-login"}
    assert login_service.discover(institution.site("site-a")) == f"{institution.url}/site-a-login"


def test_a_service_that_lies_in_one_of_its_sites_is_not_used(institution, monkeypatch, capsys):
    rows = [{"name": "x", "label": "X", "path": "/login", "account": "enabled"}]
    institution.instead["/login/sites"] = (200, {}, {"sites": rows})
    assert _login(institution, monkeypatch) == 1
    assert "no usable list of sites" in capsys.readouterr().err
    assert not TokenStore().grants()


_MOVED = {"version": 1, "login_path": "/moved"}


def test_a_later_answer_moves_no_login(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before = _grant()
    institution.names = _MOVED
    assert _run("refresh", "--profile", "site-a") == 0
    _nearly_over("site-a")
    _read("site-a")
    assert _grant() == before and not institution.sent_to("/moved")


def test_a_new_login_goes_to_the_new_address(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before, institution.names = _grant(), _MOVED
    institution.issuer.address = f"{institution.url}/moved"
    assert _login(institution, monkeypatch) == 0
    assert _grant().url == f"{institution.url}/moved"
    ended = [json.loads(r.body)["grant"] for r in institution.sent_to("/login/logout")]
    assert ended == [before.grant], "the old one is ended where it was made"
    carried = [r for r in institution.sent_to("/moved") if before.grant in r.body]
    assert not carried


@pytest.fixture
def elsewhere(tmp_path):
    """Another host, which should receive nothing."""
    found, server = open_institution(tmp_path, real=False, port=free_port())
    yield found
    server.shutdown()
    server.server_close()


def test_a_gateway_with_an_origin_of_its_own_cannot_relay_the_login(
    institution, elsewhere, monkeypatch
):
    """As behind a tunnel: the site itself answers there, and passes the login on
    to the real service to get the grant of every site."""
    monkeypatch.delenv("R4_OIDC_ISSUER", raising=False)
    elsewhere.issuer = institution.issuer
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    assert _run("login", "--oidc", "--gateway-url", elsewhere.url) == 1
    assert not elsewhere.sent_to("/login") and not TokenStore().grants()


def test_the_login_page_of_another_service_is_refused(institution, elsewhere, monkeypatch, capsys):
    """A gateway with a path, on a host that names itself as the login service."""
    elsewhere.issuer = institution.issuer
    assert _login(elsewhere, monkeypatch) == 1
    assert "answers to another address" in capsys.readouterr().err
    assert elsewhere.sent_to("/login/start") and not elsewhere.sent_to("/login/complete")
    assert not TokenStore().grants() and not _rows()


class _PassesOn:
    """A gateway's own login service: it passes every call on to the real one, and
    its login page is its own and forwards the browser to the real page."""

    def __init__(self, real, address: str) -> None:
        self.real, self.address = real, address

    def answer(self, method, route, query, body):
        if route == "complete" and body["code"] != "c-1":  # the provider gave no such code
            return 401, {}, {"error_id": "login.id_token_refused", "message": "No"}
        status, headers, answer = self.real.answer(method, route, query, body)
        if route == "start":
            back = f"{self.address}/callback"
            page = f"{self.address}/page?state={answer['state']}&redirect_uri={back}"
            answer = {**answer, "authorize_url": page}
        return status, headers, answer


def _calls_back(monkeypatch, query: str, then=lambda _page: None):
    """The browser brings this answer to r4 and ``then`` goes on to the real page.
    Gives what waits for the page that r4 showed for it."""
    import httpx

    port, shown = os.environ["R4_OIDC_CALLBACK_PORT"], Future()

    def visit(page: str) -> bool:
        state = dict(parse_qsl(urlsplit(page).query))["state"]

        def bring() -> None:
            url = f"http://127.0.0.1:{port}/callback?state={state}&{query}"
            shown.set_result(httpx.get(url, trust_env=False))
            then(page)

        threading.Thread(target=bring, daemon=True).start()
        return True

    monkeypatch.setattr("webbrowser.open", visit)
    return lambda: shown.result(timeout=10)


@pytest.fixture
def passes_on(institution, elsewhere):
    """A gateway whose own login service passes the login on; gives its address."""
    here = f"{elsewhere.url}/login"
    elsewhere.issuer = _PassesOn(institution.issuer, here)
    return here


def _logged_by_r4(caplog) -> str:
    return "".join(r.getMessage() for r in caplog.records if r.name.startswith("r4"))


def _codes_at(found) -> list:
    """The codes that came to this login service."""
    return [json.loads(r.body)["code"] for r in found.sent_to("/login/complete")]


def test_a_login_service_that_passes_the_login_on_gets_no_code(
    passes_on, elsewhere, monkeypatch, capsys
):
    assert _login(elsewhere, monkeypatch) == 1
    assert elsewhere.sent_to("/login/start") and _codes_at(elsewhere) == []
    assert not TokenStore().grants() and not _rows()
    said = capsys.readouterr().err
    assert f"does not come from the login service at {passes_on}" in said
    assert "Ask the administrator" in said and "Try again:" not in said


# The real answer finds r4's address closed.
@pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")
@pytest.mark.parametrize(
    ("first", "codes"),
    [("code=c-0&iss={here}", ["c-0"]), ("code=c-0", []), ("error=x", [])],
)
def test_a_page_that_passes_the_login_on_and_calls_r4_first_gets_no_code(
    passes_on, elsewhere, monkeypatch, first, codes
):
    """It gets back what it sent itself at most; the real answer finds nobody."""
    _calls_back(monkeypatch, first.format(here=passes_on), then=webbrowser.open)
    assert _login(elsewhere, monkeypatch) == 1
    assert _codes_at(elsewhere) == codes and not TokenStore().grants()


@pytest.mark.parametrize(
    "named",
    [
        "",
        "&iss=",
        "&iss={here}&iss={here}",
        "&iss={here}&iss=",
        "&iss=https://hpc.example/login&iss={here}",
        "&iss=https://hpc.example/login",
        "&iss={here}/callback",
        "&iss={here}/..",
        "&iss={origin}",
        "&iss={origin}/LOGIN",
        "&iss={here}%00",
        "&iss=http://127.0.0.1:port/login",
        "&iss=http://127.0.0.1:99999/login",
        "&iss=http://[/login",
        "&ISS={here}",
    ],
)
def test_an_answer_that_does_not_name_the_service_is_refused(
    institution, monkeypatch, caplog, capsys, named
):
    caplog.set_level(logging.DEBUG)
    here = f"{institution.url}/login"
    # The code holds a character no random token of the login can (they are
    # base64url), so "it appears nowhere" cannot fail on a nonce by chance.
    query = "code=c~0" + named.format(here=here, origin=institution.url)
    shown = _calls_back(monkeypatch, query)
    assert _login(institution, monkeypatch, "--timeout", "5") == 1
    assert not institution.sent_to("/login/complete") and not TokenStore().grants()
    told, page = capsys.readouterr(), shown()
    assert "does not come from the login service" in told.err
    assert page.status_code == 400 and "does not use it" in page.text
    assert "c~0" not in told.out + told.err + page.text + _logged_by_r4(caplog)


def test_an_error_is_shown_whoever_answers(institution, monkeypatch, capsys):
    """Also without the name of the service, and as text only."""
    query = "error=access_denied&error_description=No%1b[2J<script>x</script>access"
    shown = _calls_back(monkeypatch, query)
    assert _login(institution, monkeypatch) == 1
    said = capsys.readouterr().err
    assert "Login failed: No" in said and "access" in said and "\x1b" not in said
    assert "<script>" not in shown().text and "&lt;script&gt;" in shown().text
    assert not institution.sent_to("/login/complete")


def test_the_providers_refusal_is_shown(institution, monkeypatch, capsys):
    """By way of the service, which passes the word on with its own name."""

    def refuse(page: str) -> bool:
        import httpx

        state = dict(parse_qsl(urlsplit(page).query))["state"]
        url = f"{institution.url}/login/callback?error=access_denied&state={state}"
        go = {"follow_redirects": True, "trust_env": False}
        threading.Thread(target=httpx.get, args=(url,), kwargs=go, daemon=True).start()
        return True

    monkeypatch.setattr("webbrowser.open", refuse)
    assert _login(institution, monkeypatch) == 1
    assert "Login failed: access_denied" in capsys.readouterr().err


def test_a_login_at_ones_own_provider_needs_no_name(monkeypatch):
    """``--oidc-issuer``: r4 knows that provider and redeems the code there itself."""
    from r4.oidc import await_callback

    port = free_port()
    monkeypatch.setenv("R4_OIDC_CALLBACK_PORT", str(port))
    monkeypatch.setattr("webbrowser.open", lambda _page: True)
    _calls_back(monkeypatch, "code=c-0")
    assert await_callback(port, "s", _PAGE, 5) == ({"code": "c-0"}, None)


_PAGE = "https://idp.example.org/authorize?state=s"


@pytest.mark.parametrize(
    "page",
    [
        _PAGE,
        f"{_PAGE}&redirect_uri=",
        f"{_PAGE}&redirect_uri={{here}}/callback&redirect_uri={{here}}/callback",
        f"{_PAGE}&redirect_uri={{here}}/callback&redirect%5Furi=https://hpc.example/login/callback",
        f"{_PAGE}&redirect_uri=https://hpc.example/login/callback",
        f"{_PAGE}&redirect_uri={{here}}/callback/x",
        f"{_PAGE}&redirect_uri={{here}}",
        f"{_PAGE}#&redirect_uri={{here}}/callback",
        f"{_PAGE}&redirect_uri={{here}}/callback&request_uri=urn:x",
        f"{_PAGE}&redirect_uri={{here}}/callback&request=e30.e30.",
        "https://[idp/authorize?redirect_uri={here}/callback",
    ],
)
def test_a_login_page_for_another_address_is_not_opened(institution, page):
    here = f"{institution.url}/login"
    begun = {"login": "l", "state": "s", "authorize_url": page.format(here=here)}
    institution.instead["/login/start"] = (200, {}, begun)
    with pytest.raises(login_service.LoginRefused, match="another address"):
        login_service.start(here)


def test_another_spelling_of_the_address_is_the_same(institution):
    back = f"{institution.url}/login/callback".replace("http://127.0.0.1", "http%3A%2F%2FLOCALHOST")
    begun = {"login": "l", "state": "s", "authorize_url": f"{_PAGE}&redirect_uri={back}"}
    institution.instead["/login/start"] = (200, {}, begun)
    assert login_service.start(f"{institution.url}/login") == begun


@pytest.mark.parametrize("end", ["", "/"])
def test_a_gateway_without_a_path_names_no_login_service(institution, end, caplog):
    assert login_service.discover(f"{institution.url}{end}") is None
    assert "it is not used" in caplog.text


def test_a_source_for_the_bare_origin_does_not_hide_the_login_service(institution):
    _row("old", institution.url)
    assert login_service.discover(institution.site("site-a")) == f"{institution.url}/login"


@pytest.mark.parametrize("page", ["http://127.0.0.1.evil.example/a", "http://idp.example.org/a"])
def test_a_login_page_without_tls_is_not_opened(institution, page):
    begun = {"login": "l", "state": "s", "authorize_url": page}
    institution.instead["/login/start"] = (200, {}, begun)
    with pytest.raises(login_service.LoginRefused, match="not on https"):
        login_service.start(f"{institution.url}/login")


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_the_grant_and_the_older_token_follow_no_redirect(institution, elsewhere, status):
    grant = LoginGrant(f"{institution.url}/login", "umrs-grant-x", "alice", 0.0)
    calls = {
        "sites": lambda: login_service.sites(grant),
        "site-token": lambda: login_service.site_token(grant, "site-a"),
        "logout": lambda: login_service.logout(grant),
        "old-token": lambda: login_service.use_old_token(grant.url, "OLDER.e30.TOKEN"),
        "complete": lambda: login_service.complete(grant.url, "secret", "state", "code"),
    }
    for route, call in calls.items():
        there = {"location": f"{elsewhere.url}/login/{route}"}
        institution.instead[f"/login/{route}"] = (status, there, {})
        with pytest.raises(login_service.LoginRefused):
            call()
    assert not elsewhere.seen


def test_a_probe_with_the_login_follows_no_redirect(institution, elsewhere, monkeypatch):
    """``urlopen`` would take the ``Authorization`` header along to the other host."""
    from urllib.error import HTTPError

    from r4._cli.login import _fetch_connect_info, _whoami
    from r4.curve_session import CurveSessionManager
    from r4.providers.litellm import LiteLLMProvider

    monkeypatch.setattr("r4._http.probe_api_prefix", lambda _url: "/gw")
    base = institution.site("site-a")
    for route in ("usage/me", "ops/connect-info", "llm/v1/models", "session"):
        away = f"{elsewhere.url}/{route}"
        institution.instead[f"/site-a/gw/{route}"] = (302, {"location": away}, {})
    assert "HTTP 302" in str(_whoami(base, {"Authorization": "Bearer OLDER"}))
    assert _fetch_connect_info(base, jwt_token="OLDER") is None
    LiteLLMProvider(gateway_url=base, api_key="OLDER").health()
    with pytest.raises(HTTPError):
        CurveSessionManager._http_post(f"{base}/gw/session", jwt_token="OLDER", body={})
    assert len([r for r in institution.seen if r.bearer == "OLDER"]) == 4
    assert not elsewhere.seen


@pytest.mark.parametrize(
    ("name", "value"),
    [("ALL_PROXY", "socks5h://127.0.0.1:1"), ("SSL_CERT_FILE", "/nowhere/x.pem")],
)
def test_a_client_that_cannot_be_made_names_no_login_service(home, monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    monkeypatch.setitem(sys.modules, "socksio", None)
    assert login_service.discover("https://hpc.invalid/site-a") is None
    grant = LoginGrant("https://hpc.invalid/login", "umrs-grant-x", "alice", 0.0)
    with pytest.raises(login_service.LoginRefused) as refused:
        login_service.sites(grant)
    assert refused.value.code == "login.unreachable"


def test_a_login_on_this_computer_uses_no_proxy(institution, elsewhere, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    for name in ("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.setenv(name, elsewhere.url)
    for name in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
    assert login_service.sites(_grant())
    assert not elsewhere.seen


# ── an older login ───────────────────────────────────────────────────────────


def _paste(key: str, gateway: str) -> None:
    from r4.config import ProfileConfigStore

    ProfileConfigStore().save(
        "default", api_key=key, gateway_url=gateway, login_gateway_url=gateway
    )


def test_an_older_login_is_taken_over_once(open_one, monkeypatch, capsys):
    found = open_one(methods=("provider", "old_token"))
    key = old_token("alice", found.site("site-a"))
    _paste(key, found.site("site-a"))
    assert _login(found, monkeypatch) == 0
    assert "taken over" in capsys.readouterr().out
    assert not found.sent_to("/login/start")

    _paste(key, found.site("site-a"))
    assert _login(found, monkeypatch) == 0
    assert "not taken over" in capsys.readouterr().out
    assert found.sent_to("/login/complete")


def test_an_administrator_with_an_older_login_goes_on_in_the_browser(open_one, monkeypatch, capsys):
    found = open_one(methods=("provider", "old_token"), admins_prove=True)
    found.put(Account("site-a", "alice", role="admin"))
    found.issuer.second_factor = True
    _paste(old_token("alice", found.site("site-a")), found.site("site-a"))
    assert _login(found, monkeypatch) == 0
    assert "Log in in the browser" in capsys.readouterr().out
    assert found.sent_to("/login/old-token") and found.sent_to("/login/complete")
    assert site_tokens.is_admin(TokenStore().load("site-a"))


def test_a_refusal_that_the_browser_cannot_cure_opens_none(open_one, monkeypatch, capsys):
    found = open_one(methods=("provider", "old_token"))
    for site in ("site-a", "site-b"):
        found.put(Account(site, "alice", disabled=True))
    refusal = {"error_id": "login.account_disabled", "message": "No"}
    found.instead["/login/old-token"] = (403, {}, refusal)
    _paste(old_token("alice", found.site("site-a")), found.site("site-a"))
    assert _login(found, monkeypatch) == 1
    assert "disabled" in capsys.readouterr().err and not found.sent_to("/login/start")


def test_an_older_login_stays_here_when_the_service_does_not_take_it(institution, monkeypatch):
    key = old_token("alice", institution.site("site-a"))
    _paste(key, institution.site("site-a"))
    assert _login(institution, monkeypatch) == 0
    assert not institution.sent_to("/login/old-token")
    assert not [r for r in institution.sent_to("/login") if key in r.body]


# ── renewal ──────────────────────────────────────────────────────────────────


def test_a_token_is_renewed_before_it_ends(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before = TokenStore().load("site-a").access_token
    _nearly_over("site-a")
    _read("site-a")
    after = institution.tokens_at("site-a")[-1]
    assert after != before and after == TokenStore().load("site-a").access_token
    assert institution.exchanges("site-a") == 2 and institution.exchanges("site-b") == 1


def test_a_refused_site_token_is_renewed_once(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before = _set_login("site-a", received_at=time.time() - 100).access_token
    institution.refused.add(before)
    assert _read("site-a")["site"] == "site-a"
    assert len(institution.tokens_at("site-a")) == 2
    assert institution.exchanges("site-a") == 2


def test_a_site_that_refuses_every_token_is_not_asked_for_ever(institution, monkeypatch):
    from r4.errors import R4Error

    assert _login(institution, monkeypatch) == 0
    _set_login("site-a", received_at=time.time() - 100)
    monkeypatch.setattr(institution, "_good_at", lambda *_a: False)
    with pytest.raises(R4Error) as refused:
        _read("site-a")
    assert len(institution.tokens_at("site-a")) == 2
    assert "r4 auth login" in refused.value.details["hint"]
    with pytest.raises(R4Error):
        _read("site-a")
    assert institution.exchanges("site-a") == 2


def test_another_kind_of_token_is_never_repeated(institution, home):
    from r4._http import HTTPCore
    from r4.config import Config
    from r4.errors import R4Error

    institution.refused.add("OLDER.e30.TOKEN")
    config = Config(gateway_url=institution.site("site-a"), api_key="OLDER.e30.TOKEN")
    with pytest.raises(R4Error):
        HTTPCore(config).request("GET", f"{config.gateway_url}/gw/projects/p1")
    assert len(institution.tokens_at("site-a")) == 1


def test_threads_renew_once(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    _nearly_over("site-a")
    threads = [threading.Thread(target=_read, args=("site-a",)) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert institution.exchanges("site-a") == 2


_CHILD = """
import sys
from r4.auth import TokenStore
from r4.site_tokens import fresh
sys.stdin.readline()
print(fresh("site-a", TokenStore().load("site-a")).access_token)
"""


def _child() -> subprocess.Popen:
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, sys.path))}
    pipe = subprocess.PIPE
    return subprocess.Popen(
        [sys.executable, "-c", _CHILD], stdin=pipe, stdout=pipe, text=True, env=env
    )


def test_two_processes_renew_once(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before = _nearly_over("site-a").access_token
    children = [_child(), _child()]
    for child in children:
        child.stdin.write("go\n")
        child.stdin.flush()
    tokens = {child.communicate(timeout=60)[0].strip() for child in children}
    assert institution.exchanges("site-a") == 2
    assert len(tokens) == 1 and before not in tokens


def test_a_logout_during_a_renewal_stays_a_logout(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    grant = _grant()
    token = login_service.site_token(grant, "site-a")
    TokenStore().drop_grant(grant)
    TokenStore().delete("site-a")
    assert TokenStore().renew(grant, "site-a", token) is False
    assert TokenStore().load("site-a") is None


@pytest.mark.parametrize("ahead", [-7200, 7200])
def test_a_wrong_clock_here_does_not_matter(institution, monkeypatch, ahead):
    """The servers' clock is two hours away from this computer's."""
    institution.clock.ahead = ahead
    assert _login(institution, monkeypatch) == 0
    _read("site-a"), _read("site-a")
    assert institution.exchanges("site-a") == 1
    assert 3500 < TokenStore().load("site-a").expires_at - time.time() <= 3600


def test_a_clock_set_back_renews(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    now = time.time()
    _set_login("site-a", received_at=now + 7200, expires_at=now + 10800)
    _read("site-a")
    assert institution.exchanges("site-a") == 2


# ── one lock ─────────────────────────────────────────────────────────────────


def _without_locks(monkeypatch) -> None:
    """As on a file system without locks, or beside an older r4."""
    from contextlib import nullcontext

    monkeypatch.setattr(TokenStore, "login_lock", lambda *_a: nullcontext())


def test_a_refresh_does_not_undo_a_logout(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0
    _without_locks(monkeypatch)
    institution.meanwhile["/login/site-token"] = lambda: _run("logout", "--profile", "site-a")
    assert _run("refresh", "--profile", "site-a") == 1
    assert "✗" in capsys.readouterr().err
    assert not TokenStore().grants() and not TokenStore().list_profiles()
    assert not [row for row in _rows().values() if row.login_profile]


def test_a_refresh_does_not_undo_a_new_login(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    first = _grant()
    _without_locks(monkeypatch)
    newer = []

    def log_in_again():
        assert _login(institution, monkeypatch) == 0
        newer.append(_grant())

    institution.meanwhile["/login/site-token"] = log_in_again
    _run("refresh", "--profile", "site-a")
    assert newer == [_grant()] and first.grant != newer[0].grant
    assert login_service.sites(newer[0]), "the new login is still good at the service"


def test_a_logout_waits_for_a_refresh(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    threads = []

    def log_out():
        threads.append(threading.Thread(target=_run, args=("logout", "--profile", "site-a")))
        threads[0].start()
        time.sleep(0.3)
        assert TokenStore().grants(), "the refresh holds the login"

    institution.meanwhile["/login/site-token"] = log_out
    assert _run("refresh", "--profile", "site-a") == 0
    threads[0].join(20)
    assert not TokenStore().grants() and not TokenStore().list_profiles()


def _short_lock(monkeypatch) -> None:
    real = TokenStore.login_lock
    monkeypatch.setattr(TokenStore, "login_lock", lambda self, *_a: real(self, 0.2))


def test_a_request_does_not_wait_for_a_lock_while_its_token_is_good(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    before = _nearly_over("site-a").access_token
    with TokenStore().login_lock():
        began = time.monotonic()
        _read("site-a")
        assert time.monotonic() - began < 10
    assert institution.tokens_at("site-a") == [before]


def test_a_refresh_gives_up_on_a_lock_that_stays_held(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0
    first = _grant()
    _short_lock(monkeypatch)
    with TokenStore().login_lock():
        assert _run("refresh", "--profile", "site-a") == 1
    assert "another r4 process is busy" in capsys.readouterr().err
    assert _grant() == first and login_service.sites(first)


def test_a_logout_goes_on_past_a_lock_that_stays_held(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    _short_lock(monkeypatch)
    with TokenStore().login_lock():
        assert _run("logout", "--profile", "site-a") == 0
    assert not TokenStore().grants() and not TokenStore().list_profiles()


def test_a_login_that_could_not_be_stored_is_ended_again(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    first = _grant()
    _short_lock(monkeypatch)
    with TokenStore().login_lock():
        assert _login(institution, monkeypatch) == 1
    (ended,) = institution.sent_to("/login/logout")
    assert json.loads(ended.body)["grant"] != first.grant
    assert _grant() == first


# ── what works stays ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("status", [429, 503])
def test_a_refused_refresh_keeps_the_token(institution, monkeypatch, capsys, status):
    assert _login(institution, monkeypatch) == 0
    before = TokenStore().load("site-a").access_token
    busy = {"error_id": "login.rate_limited", "message": "Too many"}
    institution.instead["/login/site-token"] = (status, {}, busy)
    assert _run("refresh", "--profile", "site-a") == 1
    printed = capsys.readouterr()
    assert "⚠ site-a" in printed.out and "New site tokens" not in printed.out
    assert TokenStore().load("site-a").access_token == before
    assert _read("site-a")["site"] == "site-a"


def test_a_refresh_for_a_profile_of_no_site_counts_every_site(institution, monkeypatch):
    from r4.config import ProfileConfigStore

    assert _login(institution, monkeypatch) == 0
    ProfileConfigStore().save("default", gateway_url=institution.site("site-a"))
    assert _run("refresh") == 0
    institution.instead["/login/site-token"] = (503, {}, "")
    assert _run("refresh") == 1


def test_an_empty_list_of_sites_changes_nothing(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    institution.instead["/login/sites"] = (200, {}, {"sites": []})
    assert _run("refresh", "--profile", "site-a") == 1
    assert set(TokenStore().list_profiles()) == {"site-a", "site-b"}


def test_another_persons_token_does_not_stay_under_a_new_login(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    institution.put(Account("site-a", "bob", subject="bob"))
    institution.issuer.who = "bob"
    refusal = {"error_id": "login.rate_limited", "message": "Too many"}
    institution.instead["/login/site-token"] = (429, {}, refusal)
    assert _login(institution, monkeypatch) == 1
    assert _grant().username == "bob"
    assert not TokenStore().load("site-a").access_token


def test_a_key_of_ones_own_is_kept_and_named(institution, monkeypatch, capsys):
    key = old_token("alice", institution.site("site-b"))
    _row("mine", institution.site("site-b"), key)
    assert _login(institution, monkeypatch) == 0
    said = capsys.readouterr().out
    assert f"r4 auth login --gateway-url {institution.site('site-b')}" in said
    assert _run("refresh", "--profile", "mine") == 0
    assert _rows()["mine"].api_key == key and institution.exchanges("site-b") == 0


def test_a_login_that_names_the_site_replaces_its_key(institution, monkeypatch, capsys):
    url = institution.site("site-b")
    _row("mine", url, old_token("alice", url))
    assert _login(institution, monkeypatch, site="site-b") == 0
    assert "replaces the key you gave it" in capsys.readouterr().out
    assert _rows()["mine"].api_key is None and _read("mine")["site"] == "site-b"


def test_a_key_pasted_after_the_login_survives_a_refresh(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    key = old_token("alice", institution.site("site-a"))
    monkeypatch.setattr("sys.stdin", io.StringIO(key))
    url = institution.site("site-a")
    assert _run("login", "--api-key-stdin", "--gateway-url", url, "--profile", "site-a") == 0
    assert _run("refresh", "--profile", "site-b") == 0
    _read("site-a")
    assert institution.tokens_at("site-a")[-1] == key


def _paste_meanwhile(institution, monkeypatch, site: str) -> str:
    """A second r4 stores a key for ``site`` while the first waits for a token."""
    key, url = old_token("alice", institution.site(site)), institution.site(site)

    def paste():
        monkeypatch.setattr("sys.stdin", io.StringIO(key))
        _run("login", "--api-key-stdin", "--gateway-url", url, "--profile", site)

    institution.meanwhile["/login/site-token"] = paste
    return key


def _keys_at(name: str) -> tuple:
    from r4.auth import AuthManager

    return _rows()[name].api_key, AuthManager(profile=name).stored_api_key()


def test_a_key_stored_during_a_refresh_is_kept(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0
    key = _paste_meanwhile(institution, monkeypatch, "site-b")
    assert _run("refresh", "--profile", "site-a") == 0
    assert _keys_at("site-b") == (key, key)
    assert "keeps the key that was stored meanwhile" in capsys.readouterr().out
    _read("site-b")
    assert institution.tokens_at("site-b") == [key]


def test_a_login_replaces_only_the_key_it_found(institution, monkeypatch):
    url = institution.site("site-a")
    _row("site-a", url, old_token("alice", url, jti="first"))
    key = _paste_meanwhile(institution, monkeypatch, "site-a")
    assert _login(institution, monkeypatch) == 0
    assert _keys_at("site-a") == (key, key)


def test_a_key_stored_during_the_login_for_the_only_site(institution, monkeypatch, capsys):
    """The login is stored and the site works with that key, so nothing failed."""
    del institution.accounts[("site-b", "alice")]
    key = _paste_meanwhile(institution, monkeypatch, "site-a")
    assert _login(institution, monkeypatch) == 0
    told = capsys.readouterr()
    assert "site-a: source 'site-a' keeps the key that was stored meanwhile" in told.out
    assert "✓ site-a:" not in told.out and "No site gave" not in told.err
    assert _grant() and _keys_at("site-a") == (key, key)
    _read("site-a")
    assert institution.tokens_at("site-a")[-1] == key


def test_a_key_stored_for_another_site_is_no_login_for_the_one_asked(institution, monkeypatch):
    del institution.accounts[("site-a", "alice")]
    key = _paste_meanwhile(institution, monkeypatch, "site-b")
    assert _login(institution, monkeypatch) == 1
    assert _grant() and _keys_at("site-b") == (key, key)


def test_a_change_of_a_row_during_a_refresh_is_kept(institution, monkeypatch):
    from r4.source import get_source_store

    assert _login(institution, monkeypatch) == 0

    def choose_project():
        row = _rows()["site-b"]
        row.project = "p9"
        get_source_store().add(row)

    institution.meanwhile["/login/site-token"] = choose_project
    assert _run("refresh", "--profile", "site-a") == 0
    assert _rows()["site-b"].project == "p9"


def test_a_gateway_that_the_service_does_not_serve_is_named(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch, site="other") == 0
    said, other = capsys.readouterr().err, institution.site("other")
    assert f"does not serve {other}" in said and "--api-key-stdin" in said
    assert f"going on with {institution.site('site-a')}" in said

    assert _login(institution, monkeypatch) == 0
    assert "going on with" not in capsys.readouterr().err


def test_a_named_site_without_a_token_is_named(institution, monkeypatch, capsys):
    del institution.accounts[("site-a", "alice")]
    assert _login(institution, monkeypatch) == 0
    said = capsys.readouterr().err
    assert f"No new token for {institution.site('site-a')}" in said
    assert "does not serve" not in said


def test_a_key_stays_when_its_site_gives_no_token(institution, monkeypatch):
    key = old_token("alice", institution.site("site-a"))
    _row("mine", institution.site("site-a"), key)
    refusal = {"error_id": "login.second_factor_required", "message": "No"}
    institution.instead["/login/site-token"] = (403, {}, refusal)
    _login(institution, monkeypatch)
    assert _rows()["mine"].api_key == key and _read("mine")["site"] == "site-a"


# ── the end of a login ───────────────────────────────────────────────────────


def test_a_revoked_login_names_the_next_command(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    institution.issuer.end_all()
    _nearly_over("site-a")
    assert _read("site-a")["site"] == "site-a", "the old token is good until it ends"
    assert not TokenStore().grants()

    _set_login("site-a", expires_at=time.time() - 1)
    why = site_tokens.why_no_token("site-a")
    assert f"r4 auth login --gateway-url {institution.site('site-a')}" in why
    from r4.source_context import login_hint

    assert "your login has ended" in login_hint(_rows()["site-a"])
    assert _run("refresh", "--profile", "site-a") == 1


def test_an_expired_token_is_not_sent(institution, monkeypatch):
    from r4.errors import R4Error

    assert _login(institution, monkeypatch) == 0
    institution.down = True
    expired = _set_login("site-a", expires_at=time.time() - 1, received_at=time.time() - 3600)
    with pytest.raises(R4Error):
        _read("site-a")
    assert expired.access_token not in institution.tokens_at("site-a")
    assert TokenStore().grants(), "a service that is down ends no login"


def test_a_service_that_is_down_is_not_asked_again_at_once(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    institution.down = True
    _nearly_over("site-a")
    _read("site-a"), _read("site-a")
    assert institution.exchanges("site-a") == 2


def test_administrator_rights_end_before_the_login(institution, monkeypatch, caplog):
    institution.put(Account("site-a", "alice", role="admin"))
    assert _login(institution, monkeypatch) == 0
    assert site_tokens.is_admin(TokenStore().load("site-a"))
    institution.clock.ahead = 9 * 3600
    _nearly_over("site-a")
    _read("site-a")
    assert claims_of(institution.tokens_at("site-a")[-1])["roles"] == ["user"]
    assert "administrator rights at site-a have ended" in caplog.text


def test_logout_ends_the_login_everywhere(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0
    grant = _grant()
    assert _run("logout", "--profile", "site-b") == 0
    assert "for every site" in capsys.readouterr().out
    assert not TokenStore().grants() and not TokenStore().list_profiles()
    with pytest.raises(login_service.LoginRefused) as refused:
        login_service.sites(grant)
    assert refused.value.ended


def test_logout_without_the_service_still_forgets(institution, monkeypatch, capsys):
    assert _login(institution, monkeypatch) == 0
    institution.down = True
    assert _run("logout", "--profile", "site-a") == 0
    assert "could not be asked" in capsys.readouterr().err
    assert not TokenStore().grants() and not TokenStore().list_profiles()


def _is_over(grant: LoginGrant) -> bool:
    try:
        login_service.sites(grant)
    except login_service.LoginRefused as refused:
        return refused.ended
    return False


def test_logout_at_a_site_without_an_account_ends_the_login(institution, monkeypatch):
    del institution.accounts[("site-b", "alice")]
    assert _login(institution, monkeypatch) == 0
    grant = _grant()
    assert _run("logout", "--profile", "site-b") == 0
    assert not TokenStore().grants() and _is_over(grant)


def _logged_in_with_no_site_open(institution, monkeypatch) -> LoginGrant:
    assert _login(institution, monkeypatch) == 0
    for site in ("site-a", "site-b"):
        institution.put(Account(site, "alice", disabled=True))
    assert _run("refresh", "--profile", "site-a") == 1
    assert not TokenStore().list_profiles()
    return _grant()


def test_refresh_finds_a_login_with_no_site_open(institution, monkeypatch):
    _logged_in_with_no_site_open(institution, monkeypatch)
    institution.put(Account("site-b", "alice"))
    assert _run("refresh", "--profile", "site-b") == 0
    assert _read("site-b")["site"] == "site-b"


def test_logout_finds_a_login_with_no_site_open(institution, monkeypatch, capsys):
    grant = _logged_in_with_no_site_open(institution, monkeypatch)
    assert _run("logout") == 0
    assert "Already logged out" not in capsys.readouterr().out
    assert not TokenStore().grants() and _is_over(grant)


def test_logout_finds_the_login_behind_an_entry_that_is_gone(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    TokenStore().delete("site-a")  # as the logout of an older r4 leaves it
    assert _run("logout", "--profile", "site-a") == 0
    assert not TokenStore().grants() and not TokenStore().list_profiles()


def test_a_login_whose_sources_are_gone_is_named_by_its_host(institution, monkeypatch, capsys):
    from r4.source import get_source_store

    assert _login(institution, monkeypatch) == 0
    for name in ("site-a", "site-b"):
        TokenStore().delete(name)
        get_source_store().remove(name)
    assert _run("logout", "--profile", "typo") == 0
    assert "r4 auth logout --profile 127.0.0.1" in capsys.readouterr().out
    assert _run("logout", "--profile", "127.0.0.1") == 0
    assert not TokenStore().grants()


def test_logout_of_another_persons_key_keeps_the_login(institution, monkeypatch, capsys):
    _row("bobs", institution.site("site-b"), old_token("bob", institution.site("site-b")))
    assert _login(institution, monkeypatch) == 0
    assert _run("logout", "--profile", "bobs") == 0
    assert _rows()["bobs"].api_key is None and TokenStore().grants()
    assert "alice is still logged in" in capsys.readouterr().out


def test_logout_keeps_a_key_at_another_site(institution, monkeypatch):
    key = old_token("alice", institution.site("site-b"))
    _row("mine", institution.site("site-b"), key)
    assert _login(institution, monkeypatch) == 0
    assert _run("logout", "--profile", "site-a") == 0
    assert _rows()["mine"].api_key == key and not TokenStore().grants()


def test_a_second_login_ends_the_first(institution, monkeypatch):
    assert _login(institution, monkeypatch) == 0
    first = _grant()
    assert _login(institution, monkeypatch) == 0
    assert _grant().grant != first.grant
    with pytest.raises(login_service.LoginRefused):
        login_service.sites(first)
    assert set(_rows()) == {"site-a", "site-b"}


# ── the source list ──────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("account", "state", "step"),
    [
        (None, "absent", "ask its administrator to add you"),
        (Account("site-b", "alice", disabled=True), "disabled", "is disabled"),
    ],
)
def test_a_site_without_an_account_names_the_next_step(
    institution, monkeypatch, capsys, account, state, step
):
    from r4.source_context import login_hint

    del institution.accounts[("site-b", "alice")]
    if account:
        institution.put(account)
    assert _login(institution, monkeypatch) == 0
    row = _rows()["site-b"]
    assert (row.account_state, row.login_profile) == (state, None)
    assert step in capsys.readouterr().out and step in login_hint(row)
    assert institution.exchanges("site-b") == 0


def test_a_site_without_an_account_is_not_probed(institution, monkeypatch):
    from r4.config import Config
    from r4.sites import probe_site

    del institution.accounts[("site-b", "alice")]
    assert _login(institution, monkeypatch) == 0
    before = len(institution.seen)
    probed = probe_site(_rows()["site-b"], Config.from_env())
    assert "ask its administrator" in probed.next_step and not probed.selectable
    assert len(institution.seen) == before


def test_not_linked_names_the_next_step():
    assert "ask its administrator to link it" in login_service.account_step("not_linked")
    assert login_service.account_step("enabled") is None


def test_refresh_reads_the_accounts_again(institution, monkeypatch):
    account = institution.accounts.pop(("site-b", "alice"))
    assert _login(institution, monkeypatch) == 0
    institution.put(account)
    assert _run("refresh", "--profile", "site-a") == 0
    assert _rows()["site-b"].account_state == "enabled"
    assert _read("site-b")["site"] == "site-b"


def test_a_key_of_another_user_is_kept(institution, monkeypatch, capsys):
    key = old_token("bob", institution.site("site-b"))
    _row("mine", institution.site("site-b"), key)
    assert _login(institution, monkeypatch) == 0
    assert "keeps the key you gave it" in capsys.readouterr().out
    assert _rows()["mine"].api_key == key
    _read("mine")
    assert set(institution.tokens_at("site-b")) == {key}


# ── the other senders ────────────────────────────────────────────────────────


def test_the_registration_of_a_session_uses_the_renewed_token(institution, monkeypatch):
    from urllib.error import HTTPError

    from r4.umrs_transport import UMRSTransport

    assert _login(institution, monkeypatch) == 0
    before = _set_login("site-a", received_at=time.time() - 100).access_token
    tried = []

    class Sessions:
        def ensure_session(self, token):
            tried.append(token)
            if token == before:
                raise HTTPError("http://x", 401, "no", {}, None)
            return "session"

    transport = object.__new__(UMRSTransport)
    transport._session_mgr = Sessions()
    monkeypatch.setattr(UMRSTransport, "_served_config", lambda _self: _config("site-a"))
    assert transport._registered_session(before) == "session"
    assert tried == [before, TokenStore().load("site-a").access_token]


def test_a_stream_is_opened_again_with_the_renewed_token(institution, monkeypatch):
    from r4._http import HTTPCore

    assert _login(institution, monkeypatch) == 0
    before = _set_login("site-a", received_at=time.time() - 100).access_token
    institution.refused.add(before)
    config = _config("site-a")
    url = f"{config.gateway_url}/gw/projects/p1"
    with HTTPCore(config).stream("POST", url, json_body={}) as response:
        assert response.status_code == 200
    assert len(set(institution.tokens_at("site-a"))) == 2


def test_the_files_the_umrs_command_and_vs_code_read(institution, monkeypatch, home):
    """Both follow the row to its login and compare the login's home."""
    assert _login(institution, monkeypatch) == 0
    row = _rows()["site-b"]
    tokens = json.loads((home / "r4" / "tokens.json").read_text())
    entry = tokens[row.login_profile]
    assert claims_of(entry["access_token"])["aud"] == "site-b"
    assert entry["expires_at"] > time.time() + 60
    profiles = json.loads((home / "r4" / "config.json").read_text())["profiles"]
    assert profiles[row.login_profile]["login_gateway_url"] == row.url


def test_a_package_started_with_a_token_that_ended_starts_again(institution, monkeypatch, tmp_path):
    import asyncio
    from types import SimpleNamespace

    from r4.integrations.hatchling import HatchlingBridge
    from r4.source_context import sent_until

    assert _login(institution, monkeypatch) == 0
    ends = sent_until(_config("site-a"))
    assert ends == TokenStore().load("site-a").expires_at
    client = SimpleNamespace(config=SimpleNamespace(verify_ssl=True))
    bridge = HatchlingBridge(client, packages_dir=tmp_path / "packages")
    state = {"probe_url": f"{institution.url}/site-a", "credential_ends_at": ends}
    assert asyncio.run(bridge._runtime_health(state)) is True
    state["credential_ends_at"] = time.time() - 1
    assert asyncio.run(bridge._runtime_health(state)) is False


def test_no_token_is_in_the_manual():
    manual = Path(__file__).parents[2] / "docs" / "user-manual" / "03-authentication.md"
    assert not re.search(r"eyJ[\w-]+\.eyJ|umrs-grant-\w", manual.read_text())


def test_the_login_port_is_not_one_the_system_hands_out():
    """Parallel runs got the port between the probe and the login's own bind."""
    assert all(20000 <= free_port() < 32000 for _ in range(20))


@pytest.mark.skipif(sys.platform != "linux", reason="only Linux can hold a port for another")
def test_the_login_port_stays_taken_between_two_logins():
    port = free_port()
    for _ in range(2):
        HTTPServer(("127.0.0.1", port), BaseHTTPRequestHandler).server_close()
        with socket.socket() as other, pytest.raises(OSError):
            other.bind(("127.0.0.1", port))
