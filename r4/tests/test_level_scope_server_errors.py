"""ADR-108 W4 (S-W4a review): scope refusals keep their ``scopes.*`` name
when they come from the real server shape.

UMRS answers a scope refusal with ``{"detail": "<message>"}`` and puts the
code only in the ``x-platform-error-code`` header (``PlatformError.
to_http_parts``). The messages carry no code ("grants beyond the parent's:
upload", "scope s-1/loop-7 was revoked"). For a 401 or 403 the client built
an ``AuthenticationError`` from the body alone, so the code was lost: a
teamup wider than its loop was refused as ``scopes.unavailable``, and a
revoked or grant-less write never said ``scopes.revoked`` /
``scopes.grant_missing`` (and offered a sign-in hint that cannot help).
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from r4._http import raise_for_status
from r4.errors import AuthenticationError
from r4.scopes import LevelScopeError, LevelScopes, scope_error_code


def _server_refusal(status: int, code: str, message: str) -> httpx.Response:
    """A response shaped like UMRS ``raise_typed(PlatformError.scopes(...))``."""
    return httpx.Response(
        status,
        content=json.dumps({"detail": message}).encode(),
        headers={"x-platform-error-code": code, "content-type": "application/json"},
        request=httpx.Request("POST", "https://platform.example/gw/scopes"),
    )


class _RefusingClient:
    _api_prefix = "/gw"

    def __init__(self, response: httpx.Response) -> None:
        self._response = response

    def post(self, _path: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
        raise_for_status(self._response)
        return {}


@pytest.mark.parametrize(
    ("status", "code", "message"),
    [
        (403, "scopes.forbidden", "grants beyond the parent's: upload"),
        (401, "scopes.revoked", "scope s-1/loop-7 was revoked"),
        (403, "scopes.grant_missing", "scope s-1/loop-7 does not grant ingest"),
        (401, "scopes.invalid", "scope token signature does not match"),
    ],
)
def test_a_server_scope_refusal_keeps_its_code(status: int, code: str, message: str) -> None:
    with pytest.raises(AuthenticationError) as caught:
        raise_for_status(_server_refusal(status, code, message))
    err = caught.value
    assert scope_error_code(err) == code
    assert err.details.get("code") == code
    assert code in str(err) and message in str(err)
    # Signing in again does not lift a scope refusal.
    assert err.tui_hint is None
    assert "auth login" not in str(err.details.get("hint") or "")


def test_a_teamup_wider_than_its_loop_is_refused_as_forbidden() -> None:
    response = _server_refusal(403, "scopes.forbidden", "grants beyond the parent's: upload")
    with pytest.raises(LevelScopeError) as caught:
        LevelScopes(_RefusingClient(response)).open("s-1/loop-7/team-r.1", ["upload"])
    assert caught.value.code == "scopes.forbidden"


def test_a_plain_auth_failure_is_unchanged() -> None:
    """A 401 without a scopes code keeps the sign-in remedy."""
    response = httpx.Response(
        401,
        content=json.dumps({"detail": "Invalid API key"}).encode(),
        request=httpx.Request("GET", "https://platform.example/gw/x"),
    )
    with pytest.raises(AuthenticationError) as caught:
        raise_for_status(response)
    assert str(caught.value) == "Authentication failed: Invalid API key"
    assert caught.value.tui_hint is not None
