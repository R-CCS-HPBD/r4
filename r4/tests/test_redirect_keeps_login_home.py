"""A redirect takes the login to no other site of the same origin (ADR-137, D-4).

Sites can share one origin, each under its own path. httpx follows a redirect
within the origin with the ``Authorization`` header, so a site could send the
login it was given on to the next one.
"""

from __future__ import annotations

from functools import partial
from types import SimpleNamespace

import httpx
import pytest

from r4._http import HTTPCore
from r4.errors import R4Error
from r4.source import Source, get_source_store

SITE = "https://hub.example/one"
OTHER = "https://hub.example/two"
KEY = "LOGIN-KEY"
_CLIENT = httpx.Client
#: Headers that must not reach another deployment.
_NAMING = ("authorization", "x-r4-scope", "x-user-id", "x-project-id", "x-api-key")


def _answer_with(monkeypatch, answer) -> None:
    """r4's shared client, with ``answer`` in place of the network."""
    made = partial(_CLIENT, transport=httpx.MockTransport(answer))
    monkeypatch.setattr(httpx, "Client", made)


@pytest.fixture
def ask(tmp_path, monkeypatch):
    """``ask(first, location)``: the requests one redirected call sends."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setattr("r4.scopes.scope_headers", lambda: {"X-R4-Scope": "SCOPE"})

    def _ask(first: str, location: str, *, gateway: str = SITE, status: int = 307, **call):
        seen: list[httpx.Request] = []

        def answer(request: httpx.Request) -> httpx.Response:
            seen.append(httpx.Request(request.method, request.url, headers=request.headers))
            if len(seen) == 1:
                return httpx.Response(status, headers={"Location": location})
            return httpx.Response(200, json={"ok": True})

        _answer_with(monkeypatch, answer)
        config = SimpleNamespace(
            api_key=KEY, gateway_url=gateway, umrs_username="alice", project_id="p1"
        )
        call = {"method": "GET", "headers": {"X-Api-Key": KEY}, **call}
        assert HTTPCore(config).request(url=first, **call) == {"ok": True}
        assert seen[0].headers["x-api-key"] == KEY
        return seen

    return _ask


def _row(name: str, url: str) -> None:
    get_source_store().add(Source(name=name, kind="platform", url=url))


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_another_sites_path_gets_no_login(ask, status):
    """Fails before: the second site received the login."""
    _first, second = ask(f"{SITE}/gw/jobs", f"{OTHER}/gw/jobs", status=status)
    assert str(second.url) == f"{OTHER}/gw/jobs"
    assert not [name for name in _NAMING if name in second.headers]


@pytest.mark.parametrize("cancellable", [False, True])
@pytest.mark.parametrize("status", [307, 308])
def test_a_body_is_not_sent_on_to_another_site(tmp_path, monkeypatch, status, cancellable):
    """Fails before: the second site received the body, which can hold a key."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    seen = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(status, headers={"Location": f"{OTHER}/gw/user-sources/sealed"})

    _answer_with(monkeypatch, answer)
    core = HTTPCore(SimpleNamespace(api_key=KEY, gateway_url=SITE))
    call = {"cancel_check": lambda: None} if cancellable else {}
    with pytest.raises(R4Error, match="did not send it there") as refused:
        core.post(f"{SITE}/gw/user-sources/sealed", json_body={"api_key": KEY}, **call)
    assert seen == ["/one/gw/user-sources/sealed"] and KEY not in str(refused.value)


def test_a_post_sent_on_as_a_get_is_followed_without_the_login(ask):
    """As a gateway does that answers with its login page."""
    sent = {"method": "POST", "json_body": {"a": 1}}
    _first, second = ask(f"{SITE}/gw/jobs", "https://login.example/", status=302, **sent)
    assert second.method == "GET" and "authorization" not in second.headers


@pytest.mark.parametrize(
    "location",
    [
        "/one/../two/gw/jobs",
        "/one/%2e%2e/two/gw/jobs",
        "/one/%252e%252e/two/gw/jobs",
        "/one/..;/two/gw/jobs",
        "/one/..%5ctwo/gw/jobs",
        "/one-more/gw/jobs",
        "/two",
        "/",
        "//hub.example:8443/one/gw/jobs",
        "http://hub.example/one/gw/jobs",
    ],
)
def test_a_way_round_the_path_gets_no_login(ask, location):
    _first, second = ask(f"{SITE}/gw/jobs", location)
    assert not [name for name in _NAMING if name in second.headers]


def test_a_site_at_the_root_sends_no_login_to_a_known_site(ask):
    _row("two", OTHER)
    root = "https://hub.example"
    _first, second = ask(f"{root}/gw/jobs", f"{OTHER}/gw/jobs", gateway=root)
    assert "authorization" not in second.headers
    _first, second = ask(f"{root}/gw/jobs", "/gw/jobs/", gateway=root)
    assert second.headers["authorization"] == f"Bearer {KEY}"
    plain = "http://hub.example"
    _first, second = ask(f"{plain}/gw/jobs", f"{OTHER}/gw/jobs", gateway=plain)
    assert "authorization" not in second.headers, "also on the way from http to https"


@pytest.mark.parametrize(
    ("gateway", "location", "lands"),
    [
        (SITE, "/one/gw/jobs/?a=1", f"{SITE}/gw/jobs/?a=1"),
        (SITE, "jobs/", f"{SITE}/gw/jobs/"),
        (SITE, "/gw/jobs/?a=1", f"{SITE}/gw/jobs/?a=1"),
        ("http://hub.example/one", f"{SITE}/gw/jobs", f"{SITE}/gw/jobs"),
        ("https://HUB.example:443/one/", "/one/gw/jobs/", f"{SITE}/gw/jobs/"),
        ("http://localhost:8080", "/gw/jobs/", "http://localhost:8080/gw/jobs/"),
    ],
    ids=["slash", "relative", "without-the-prefix", "to-https", "spelling", "local"],
)
def test_a_redirect_at_the_same_gateway_keeps_the_login(ask, gateway, location, lands):
    """``without-the-prefix``: a gateway behind a proxy that names its own route."""
    sent = {"method": "POST", "json_body": {"a": 1}}
    first, second = ask(f"{gateway.rstrip('/')}/gw/jobs", location, gateway=gateway, **sent)
    assert str(second.url) == lands
    assert second.method == "POST"
    for name in _NAMING:
        assert second.headers[name] == first.headers[name]


def test_the_root_route_is_followed_without_the_login_when_it_is_the_answer(ask):
    """``/one/gw/jobs`` that names ``/gw/jobs`` is not asked again without end."""
    _first, second = ask(f"{SITE}/gw/jobs", "/gw/jobs")
    assert str(second.url) == "https://hub.example/gw/jobs"
    assert "authorization" not in second.headers


def test_a_storage_download_at_another_host_works_without_the_login(ask):
    signed = "https://store.example/bucket/key?signature=x"
    sent = {"Range": "bytes=0-9", "X-Api-Key": KEY}
    _first, second = ask(f"{SITE}/gw/files/download/key", signed, status=302, headers=sent)
    assert str(second.url) == signed
    assert second.headers["range"] == "bytes=0-9"
    assert not [name for name in _NAMING if name in second.headers]


def test_a_login_that_was_left_behind_does_not_come_back(ask, monkeypatch):
    """There and back again: the second hop returns to the first site."""
    seen = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, "authorization" in request.headers))
        hops = {"/one/gw/a": f"{OTHER}/gw/b", "/two/gw/b": f"{SITE}/gw/c"}
        there = hops.get(request.url.path)
        return httpx.Response(302, headers={"Location": there}) if there else httpx.Response(204)

    _answer_with(monkeypatch, answer)
    HTTPCore(SimpleNamespace(api_key=KEY, gateway_url=SITE)).get(f"{SITE}/gw/a")
    assert seen == [("/one/gw/a", True), ("/two/gw/b", False), ("/one/gw/c", False)]


def test_a_model_provider_keeps_its_key_within_its_origin(ask):
    api = "https://api.example"
    sent = {"provider_request": True, "headers": {"X-Api-Key": KEY}}
    _first, second = ask(f"{api}/v1/models", "/v2/models", **sent)
    assert second.headers["x-api-key"] == KEY
    _first, second = ask(f"{api}/v1/models", "https://else.example/v1/models", **sent)
    assert "x-api-key" not in second.headers
