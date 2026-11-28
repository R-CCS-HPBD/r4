"""UX-V3 (UI-D6): the sidecar's browser session routes.

``GET /auth/session`` tells the cookie-only web app who it is without ever
showing it the token; ``POST /auth/logout`` clears the session cookie, is
same-origin checked (MB-ORIGIN) and idempotent. Both routes are new: on the
code before this lane every request below answers 404 or 405.
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from jose import jwt

# The sidecar is a script directory, not a package, and reads its settings at
# import. These are the values sidecar/test_sidecar.py sets: CI runs both
# files in one process and whichever is collected first imports ``main``.
os.environ["JWT_SECRET"] = "test-sidecar-secret"
os.environ["JWT_ALGORITHM"] = "HS256"
os.environ["DATABASE_URL"] = ""  # no audit database in tests

_SIDECAR_DIR = str(Path(__file__).resolve().parents[1] / "sidecar")
if _SIDECAR_DIR not in sys.path:
    sys.path.insert(0, _SIDECAR_DIR)

import main as sidecar_main  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

_CONSOLE = "https://console.example"
_SAME_ORIGIN = {"Origin": _CONSOLE, "Sec-Fetch-Site": "same-origin"}
_COOKIE = "r4_jwt"


def _make_token(claims: dict[str, Any], *, secret: str | None = None, ttl: int = 3600) -> str:
    payload = {"exp": int(time.time()) + ttl, **claims}
    return str(jwt.encode(payload, secret or sidecar_main.JWT_SECRET, algorithm="HS256"))


def _browser(token: str | None = None, *, cookie: str = _COOKIE) -> TestClient:
    """A browser with (or without) a session cookie. Not entered as a context
    manager: the routes need no startup, and each test gets its own jar."""
    browser = TestClient(sidecar_main.app)
    if token is not None:
        # The jar entry a real Set-Cookie from this host would make, so that a
        # clearing Set-Cookie replaces it (http.cookiejar names a dotless host
        # "<host>.local").
        browser.cookies.set(cookie, token, domain="testserver.local", path="/")
    return browser


def _user_token(**extra: Any) -> str:
    return _make_token({"sub": "user-1", "project_id": "proj-1", **extra})


@pytest.fixture
def audit_rows(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    rows: list[Any] = []

    async def capture(entry: Any) -> None:
        rows.append(entry)

    monkeypatch.setattr(sidecar_main, "log_audit", capture)
    return rows


@pytest.fixture
def allowed_console(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sidecar_main, "GATEWAY_ALLOWED_ORIGINS", frozenset({_CONSOLE}))


@pytest.fixture
def live_memberships(monkeypatch: pytest.MonkeyPatch) -> None:
    """Live membership mode with a UMRS that reports two memberships."""

    async def standing(claims: dict[str, Any]) -> Any:
        return sidecar_main.Standing(["proj-1", "proj-2"], False)

    monkeypatch.setattr(sidecar_main, "GATEWAY_PROJECT_MEMBERSHIP", "live")
    monkeypatch.setattr(sidecar_main, "live_standing", standing)


def _set_cookie_lines(resp: httpx.Response, name: str = _COOKIE) -> list[str]:
    return [v for v in resp.headers.get_list("set-cookie") if v.startswith(f"{name}=")]


def _attributes(set_cookie: str) -> set[str]:
    """The attribute part of a Set-Cookie line, lower-cased, without the
    value and the lifetime (those differ between setting and clearing)."""
    parts = {p.strip().lower() for p in set_cookie.split(";")[1:]}
    return {p for p in parts if not p.startswith(("max-age=", "expires="))}


# ---------------------------------------------------------------------------
# GET /auth/session
# ---------------------------------------------------------------------------


def test_session_without_a_cookie_is_401(audit_rows: list[Any]) -> None:
    resp = _browser().get("/auth/session")
    assert resp.status_code == 401
    assert resp.headers["cache-control"] == "no-store"
    (row,) = audit_rows
    assert (row.action, row.resource_id, row.path) == (
        "auth.failed",
        "missing_token",
        "/auth/session",
    )
    assert row.client_ip.startswith("ipfp:")


@pytest.mark.parametrize(
    "token",
    [
        "garbage",
        _make_token({"sub": "user-1", "project_id": "proj-1"}, secret="another-secret"),
        _make_token({"sub": "user-1", "project_id": "proj-1"}, ttl=-60),
    ],
    ids=["garbage", "wrong-signature", "expired"],
)
def test_session_with_an_invalid_cookie_is_401(token: str, audit_rows: list[Any]) -> None:
    resp = _browser(token).get("/auth/session")
    assert resp.status_code == 401
    assert "user-1" not in resp.text
    (row,) = audit_rows
    assert (row.action, row.resource_id) == ("auth.failed", "invalid_token")
    assert token not in row.model_dump_json()


def test_session_reports_who_the_cookie_session_is() -> None:
    exp = int(time.time()) + 600
    token = _make_token(
        {
            "sub": "user-1",
            "project_id": "proj-1",
            "email": "user-1@example.org",
            "roles": ["workflow_author"],
            "project_memberships": ["proj-1", "proj-2"],
            "exp": exp,
        }
    )
    resp = _browser(token).get("/auth/session")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == {
        "user_id": "user-1",
        "email": "user-1@example.org",
        "is_admin": False,
        "project_id": "proj-1",
        "project_memberships": ["proj-1", "proj-2"],
        "membership_mode": "token",
        "expires_at": exp,
    }


def test_session_reports_the_admin_flag() -> None:
    body = _browser(_user_token(roles=["admin"])).get("/auth/session").json()
    assert body["is_admin"] is True
    # A bare string role is one role, never a substring match.
    body = _browser(_user_token(roles="notadmin")).get("/auth/session").json()
    assert body["is_admin"] is False


def test_session_never_carries_token_material() -> None:
    token = _user_token(roles=["admin"], jti="secret-jti", custom_claim="private-value")
    resp = _browser(token).get("/auth/session")
    assert resp.status_code == 200
    everything = resp.text + "\n" + "\n".join(f"{k}: {v}" for k, v in resp.headers.items())
    secrets = (token, *token.split("."), "secret-jti", "private-value", sidecar_main.JWT_SECRET)
    assert [secret for secret in secrets if secret in everything] == []
    assert "roles" not in resp.json()


def test_session_sets_no_cookie_and_no_identity_headers() -> None:
    resp = _browser(_user_token()).get("/auth/session")
    assert resp.status_code == 200
    assert "set-cookie" not in resp.headers
    assert [k for k in resp.headers if k.lower().startswith("x-verified")] == []


def test_session_answers_no_cors_headers_to_another_origin() -> None:
    resp = _browser(_user_token()).get("/auth/session", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 200
    assert not {k for k in resp.headers if k.lower().startswith("access-control-")}


def test_session_in_token_mode_ignores_the_selected_project() -> None:
    resp = _browser(_user_token()).get("/auth/session", headers={"X-Project-ID": "proj-2"})
    assert resp.json()["project_id"] == "proj-1"
    assert resp.json()["membership_mode"] == "token"


def test_session_in_live_mode_reports_the_selected_project_and_live_memberships(
    live_memberships: None,
) -> None:
    resp = _browser(_user_token()).get("/auth/session", headers={"X-Project-ID": "proj-2"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["project_id"] == "proj-2"
    assert body["project_memberships"] == ["proj-1", "proj-2"]
    assert body["membership_mode"] == "live"


def test_session_in_live_mode_refuses_a_project_the_user_is_not_in(
    live_memberships: None, audit_rows: list[Any]
) -> None:
    resp = _browser(_user_token()).get("/auth/session", headers={"X-Project-ID": "proj-9"})
    assert resp.status_code == 403
    assert resp.headers["x-auth-error"] == "project_not_member"
    (row,) = audit_rows
    assert (row.action, row.resource_id, row.user_id) == (
        "auth.failed",
        "project_not_member",
        "user-1",
    )


def test_session_without_an_expiry_claim_reports_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sidecar_main, "JWT_REQUIRE_EXP", False)
    token = str(
        jwt.encode(
            {"sub": "user-1", "project_id": "proj-1"}, sidecar_main.JWT_SECRET, algorithm="HS256"
        )
    )
    assert _browser(token).get("/auth/session").json()["expires_at"] is None


def test_session_is_read_only() -> None:
    browser = _browser(_user_token())
    for method in ("POST", "PUT", "DELETE", "PATCH"):
        assert browser.request(method, "/auth/session", headers=_SAME_ORIGIN).status_code == 405


# ---------------------------------------------------------------------------
# POST /auth/logout
# ---------------------------------------------------------------------------


def test_logout_clears_the_session_cookie(audit_rows: list[Any]) -> None:
    browser = _browser(_user_token())
    resp = browser.post("/auth/logout", headers=_SAME_ORIGIN)
    assert (resp.status_code, resp.content) == (204, b"")
    assert resp.headers["cache-control"] == "no-store"
    (cleared,) = _set_cookie_lines(resp)
    assert cleared.split(";")[0] in ('r4_jwt=""', "r4_jwt=")
    assert "max-age=0" in cleared.lower()
    (row,) = audit_rows
    assert (row.action, row.user_id, row.path) == ("web_logout", "user-1", "/auth/logout")


def test_logout_ends_the_session_in_the_browser() -> None:
    browser = _browser(_user_token())
    assert browser.get("/auth/session").status_code == 200
    assert browser.post("/auth/logout", headers=_SAME_ORIGIN).status_code == 204
    assert _COOKIE not in browser.cookies
    assert browser.get("/auth/session").status_code == 401


def _login(headers: dict[str, str] | None = None) -> httpx.Response:
    resp: httpx.Response = _browser().post(
        "/auth/web-login",
        data={"token": _user_token(), "redirect_to": "/app/"},
        headers=headers or {},
        follow_redirects=False,
    )
    assert resp.status_code == 302
    return resp


@pytest.mark.parametrize(
    ("configured", "forwarded_proto", "secure"),
    [
        ("false", "http", False),
        ("true", "http", True),
        ("false", "https", True),
    ],
)
def test_logout_clears_the_cookie_with_the_attributes_login_set(
    configured: str, forwarded_proto: str, secure: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_JWT_COOKIE_SECURE", configured)
    proto = {"X-Forwarded-Proto": forwarded_proto}
    (set_line,) = _set_cookie_lines(_login(proto))
    out = _browser(_user_token()).post("/auth/logout", headers={**_SAME_ORIGIN, **proto})
    (clear_line,) = _set_cookie_lines(out)
    assert _attributes(clear_line) == _attributes(set_line)
    assert {"path=/", "httponly", "samesite=strict"} <= _attributes(clear_line)
    assert ("secure" in _attributes(clear_line)) is secure


def test_login_over_https_sets_a_secure_cookie(monkeypatch: pytest.MonkeyPatch) -> None:
    # UI-D6: Secure is required when the request arrived over https, whatever
    # R4_JWT_COOKIE_SECURE says.
    monkeypatch.delenv("R4_JWT_COOKIE_SECURE", raising=False)
    (line,) = _set_cookie_lines(_login({"X-Forwarded-Proto": "https"}))
    assert "secure" in _attributes(line)
    (line,) = _set_cookie_lines(_login({"X-Forwarded-Proto": "http"}))
    assert "secure" not in _attributes(line)


def test_logout_is_idempotent() -> None:
    browser = _browser(_user_token())
    first = browser.post("/auth/logout", headers=_SAME_ORIGIN)
    second = browser.post("/auth/logout", headers=_SAME_ORIGIN)
    never_logged_in = _browser().post("/auth/logout", headers=_SAME_ORIGIN)
    for resp in (first, second, never_logged_in):
        assert resp.status_code == 204
        assert len(_set_cookie_lines(resp)) == 1


@pytest.mark.parametrize(
    "token",
    ["garbage", _make_token({"sub": "user-1", "project_id": "proj-1"}, ttl=-60)],
    ids=["garbage", "expired"],
)
def test_logout_clears_a_cookie_that_no_longer_validates(token: str, audit_rows: list[Any]) -> None:
    resp = _browser(token).post("/auth/logout", headers=_SAME_ORIGIN)
    assert resp.status_code == 204
    assert len(_set_cookie_lines(resp)) == 1
    (row,) = audit_rows
    assert (row.action, row.user_id) == ("web_logout", None)
    assert token not in row.model_dump_json()


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Origin": "https://evil.example"},
        {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
    ],
    ids=["no-signal", "foreign-origin", "cross-site", "same-site"],
)
def test_logout_from_another_origin_is_refused_and_keeps_the_session(
    headers: dict[str, str], audit_rows: list[Any]
) -> None:
    browser = _browser(_user_token())
    resp = browser.post("/auth/logout", headers=headers)
    assert resp.status_code == 403
    assert resp.headers["x-auth-error"] == "origin_not_allowed"
    assert "set-cookie" not in resp.headers
    assert browser.get("/auth/session").status_code == 200
    assert [r.action for r in audit_rows] == ["origin_refused"]


def test_logout_origin_check_does_not_depend_on_a_cookie() -> None:
    # Refused before anything about the session is looked at.
    assert _browser().post("/auth/logout").status_code == 403
    bearer = {"Authorization": f"Bearer {_user_token()}"}
    assert _browser().post("/auth/logout", headers=bearer).status_code == 403


def test_logout_follows_the_configured_origin_list(allowed_console: None) -> None:
    browser = _browser(_user_token())
    # A configured list outranks the browser's own same-origin verdict.
    other = {"Origin": "https://other.example", "Sec-Fetch-Site": "same-origin"}
    assert browser.post("/auth/logout", headers=other).status_code == 403
    assert browser.post("/auth/logout", headers={"Origin": _CONSOLE}).status_code == 204


def test_logout_refuses_before_it_validates_the_token(monkeypatch: pytest.MonkeyPatch) -> None:
    def never(token: str) -> dict[str, Any]:
        raise AssertionError("a cross-origin logout must not reach token validation")

    monkeypatch.setattr(sidecar_main, "validate_jwt", never)
    resp = _browser(_user_token()).post("/auth/logout", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 403


def test_logout_is_post_only() -> None:
    browser = _browser(_user_token())
    for method in ("GET", "PUT", "DELETE"):
        assert browser.request(method, "/auth/logout", headers=_SAME_ORIGIN).status_code == 405
    assert browser.get("/auth/session").status_code == 200


def test_logout_also_clears_the_saml_session_cookie(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sidecar_main, "SAML_ENABLED", True)
    name = sidecar_main.SAML_COOKIE_NAME
    browser = _browser(_user_token(), cookie=name)
    assert browser.get("/auth/session").status_code == 200
    resp = browser.post("/auth/logout", headers=_SAME_ORIGIN)
    assert resp.status_code == 204
    (saml_line,) = _set_cookie_lines(resp, name)
    assert {"path=/", "httponly", "samesite=lax"} <= _attributes(saml_line)
    assert len(_set_cookie_lines(resp)) == 1
    assert browser.get("/auth/session").status_code == 401


def test_logout_without_saml_leaves_the_saml_cookie_name_alone() -> None:
    resp = _browser(_user_token()).post("/auth/logout", headers=_SAME_ORIGIN)
    assert [v.split("=")[0] for v in resp.headers.get_list("set-cookie")] == [_COOKIE]


# ---------------------------------------------------------------------------
# Adversarial review (UX-V3 review lane)
# ---------------------------------------------------------------------------


def _key_set_is_down(monkeypatch: pytest.MonkeyPatch) -> str:
    """An OIDC deployment whose key set cannot be fetched; returns a cookie
    value that names a key id (so validating it needs the key set)."""

    def unreachable() -> dict[str, Any]:
        raise httpx.ConnectError("key set endpoint is down")

    monkeypatch.setattr(sidecar_main, "JWT_JWKS_URL", "https://idp.example/keys")
    monkeypatch.setattr(sidecar_main, "_jwks_cache", None)
    monkeypatch.setattr(sidecar_main, "_fetch_jwks", unreachable)
    payload = {"sub": "user-1", "project_id": "proj-1", "exp": int(time.time()) + 600}
    return str(jwt.encode(payload, "any-secret", algorithm="HS256", headers={"kid": "key-1"}))


def test_logout_clears_the_cookie_when_the_token_cannot_be_checked(
    monkeypatch: pytest.MonkeyPatch, audit_rows: list[Any]
) -> None:
    # Any cookie that names a key id made logout answer 500 with no
    # Set-Cookie while the identity provider's key set was unreachable: the
    # session stayed in the browser.
    browser = _browser(_key_set_is_down(monkeypatch))
    resp = browser.post("/auth/logout", headers=_SAME_ORIGIN)
    assert resp.status_code == 204
    (line,) = _set_cookie_lines(resp)
    assert "max-age=0" in line.lower()
    assert _COOKIE not in browser.cookies
    (row,) = audit_rows
    assert (row.action, row.user_id) == ("web_logout", None)


@pytest.mark.parametrize(
    "token",
    ["garbage", _make_token({"sub": "user-1", "project_id": "proj-1"}, ttl=-60)],
    ids=["garbage", "expired"],
)
def test_session_refusal_of_a_token_is_never_cached(token: str) -> None:
    resp = _browser(token).get("/auth/session")
    assert resp.status_code == 401
    assert resp.headers["cache-control"] == "no-store"


def test_session_project_refusal_is_never_cached(live_memberships: None) -> None:
    # The answer depends on the cookie and on X-Project-ID, not on the URL.
    resp = _browser(_user_token()).get("/auth/session", headers={"X-Project-ID": "proj-9"})
    assert resp.status_code == 403
    assert resp.headers["x-auth-error"] == "project_not_member"
    assert resp.headers["cache-control"] == "no-store"


def test_logout_refusal_is_never_cached() -> None:
    resp = _browser(_user_token()).post("/auth/logout", headers={"Origin": "https://evil.example"})
    assert resp.status_code == 403
    assert resp.headers["x-auth-error"] == "origin_not_allowed"
    assert resp.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "null"},
        {"Referer": f"{_CONSOLE}/app/next/"},
        {"Sec-Fetch-Site": "none"},
        {"Sec-Fetch-Site": "cross-site, same-origin"},
        {"X-Forwarded-Host": "console.example", "Host": "console.example"},
    ],
    ids=["null-origin", "referer-only", "user-initiated", "doubled-verdict", "host-only"],
)
def test_logout_csrf_shapes_are_refused(headers: dict[str, str]) -> None:
    browser = _browser(_user_token())
    resp = browser.post("/auth/logout", headers=headers)
    assert resp.status_code == 403
    assert "set-cookie" not in resp.headers
    assert _COOKIE in browser.cookies


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "null", "Sec-Fetch-Site": "same-origin"},
        {"Origin": f"{_CONSOLE}.evil.example"},
        {"Origin": "http://console.example"},
        {"Origin": f"{_CONSOLE}:8443"},
        {"Referer": f"{_CONSOLE}/app/next/"},
    ],
    ids=["null-origin", "suffix-host", "scheme-downgrade", "other-port", "referer-only"],
)
def test_logout_csrf_shapes_are_refused_with_an_origin_list(
    headers: dict[str, str], allowed_console: None
) -> None:
    resp = _browser(_user_token()).post("/auth/logout", headers=headers)
    assert resp.status_code == 403
    assert "set-cookie" not in resp.headers


@pytest.mark.parametrize("method", ["HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"])
def test_session_answers_get_only(method: str) -> None:
    # No preflight answer either: a cross-origin page gets no permission.
    resp = _browser(_user_token()).request(method, "/auth/session", headers=_SAME_ORIGIN)
    assert resp.status_code == 405
    assert "access-control-allow-origin" not in resp.headers
    assert "user-1" not in resp.text


def test_session_takes_no_token_from_the_url() -> None:
    resp = _browser().get("/auth/session", params={"token": _user_token(), "r4_jwt": _user_token()})
    assert resp.status_code == 401


def test_session_shows_one_user_only_their_own_view() -> None:
    mine = _user_token(email="one@example.org", project_memberships=["proj-1"])
    other = _make_token({"sub": "user-2", "project_id": "proj-2", "email": "two@example.org"})
    assert _browser(other).get("/auth/session").json()["user_id"] == "user-2"
    text = _browser(mine).get("/auth/session").text
    assert "user-2" not in text and "proj-2" not in text and "two@example.org" not in text


def test_logout_under_a_forwarded_prefix_clears_the_root_cookie() -> None:
    # A front that serves the console under a path prefix still set the
    # cookie at "/": the clearing line must name the same path.
    forwarded = {**_SAME_ORIGIN, "X-Forwarded-Prefix": "/console", "X-Forwarded-Proto": "https"}
    browser = _browser(_user_token())
    resp = browser.post("/auth/logout", headers=forwarded)
    assert resp.status_code == 204
    (line,) = _set_cookie_lines(resp)
    assert {"path=/", "secure", "httponly", "samesite=strict"} <= _attributes(line)
    assert _COOKIE not in browser.cookies
