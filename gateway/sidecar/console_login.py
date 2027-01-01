"""Console login through the login issuer (ADR-137 D-3 to D-5): the site's half.

The browser starts here, logs in at the issuer and comes back to this site's
one address with a code for one use. The gateway redeems the code, server to
server, for a token of this site. Settings, the browser's secret and the
redemption are here; the routes and the session cookie are in ``main``.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import logging
import re
import secrets
from collections.abc import Mapping, MutableMapping
from dataclasses import dataclass
from typing import Any, NamedTuple
from urllib.parse import urlencode, urlsplit

import httpx

ISSUER_ENV = "CONSOLE_LOGIN_ISSUER_URL"
CALLBACK_ENV = "CONSOLE_LOGIN_CALLBACK_URL"

START_PATH = "/auth/web-login/start"
CALLBACK_PATH = "/auth/web-login/callback"

#: The browser's own part of a login under way. ``__Host-``: https only, and no
#: other host of the domain can set it. Lax, because the browser comes back
#: from another site.
COOKIE_NAME = "__Host-r4-console-login"
COOKIE_RULES: dict[str, Any] = {"path": "/", "secure": True, "httponly": True, "samesite": "lax"}
LOGIN_SEC = 600

_TIMEOUT_SEC = 10.0
_MAX_TARGET = 1024
_CODE = re.compile(r"[A-Za-z0-9_-]{1,128}")
_WORD = re.compile(r"[a-z_]{1,64}")


class Refusal(NamedTuple):
    status: int
    message: str


_AGAIN = Refusal(401, "This sign-in is unknown, was used already or took too long.")
_NO_ANSWER = Refusal(503, "The login service does not answer. Try again in a minute.")
_ASK = " Ask an administrator."
#: The issuer's words (``login.*``) that a person can act on; ``_AGAIN`` for others.
_REFUSALS = {
    "account_absent": Refusal(403, "You have no account at this site." + _ASK),
    "account_disabled": Refusal(403, "Your account is disabled." + _ASK),
    "identity_ambiguous": Refusal(403, "Your login is not linked to an account here." + _ASK),
    "identity_unknown": Refusal(403, "No account belongs to your login." + _ASK),
    "method_off": Refusal(403, "The login service does not serve this console." + _ASK),
    "provider_refused": Refusal(401, "The identity provider did not accept the login."),
    "rate_limited": Refusal(429, "Too many sign-ins. Try again in a minute."),
    "second_factor_required": Refusal(403, "Your account has to log in with a second factor."),
    "site_unknown": Refusal(403, "The login service does not know this site." + _ASK),
    "failure": _NO_ANSWER,
    "issuer_answer": _NO_ANSWER,
    "provider_unavailable": _NO_ANSWER,
    "unavailable": _NO_ANSWER,
}


class ConsoleLoginError(Exception):
    """A refused sign-in. ``reason`` is a fixed word for the audit row."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason
        self.status, self.message = _REFUSALS.get(reason, _AGAIN)


def issuer_refusal(word: object) -> ConsoleLoginError:
    """The issuer's own word for a refusal, if it is one."""
    known = isinstance(word, str) and _WORD.fullmatch(word)
    return ConsoleLoginError(str(word) if known else "issuer_answer")


# =============================================================================
# The browser's part
# =============================================================================


@dataclass(frozen=True)
class BrowserLogin:
    """What only the starting browser has: a secret, and where it wants to go.
    State and PKCE verifier come from the secret, so nothing is stored here."""

    secret: str
    target: str

    @classmethod
    def new(cls, target: str) -> BrowserLogin:
        short = target if len(target) <= _MAX_TARGET else "/app/"
        return cls(secrets.token_urlsafe(32), short)

    @classmethod
    def from_cookie(cls, cookie: str) -> BrowserLogin:
        secret, _, target = cookie.partition(".")
        try:
            padded = target + "=" * (-len(target) % 4)
            return cls(secret, base64.urlsafe_b64decode(padded).decode("ascii"))
        except ValueError:
            return cls(secret, "")

    @property
    def cookie(self) -> str:
        return f"{self.secret}.{_base64url(self.target.encode())}"

    def _derived(self, purpose: str) -> str:
        return _base64url(hmac.new(self.secret.encode(), purpose.encode(), "sha256").digest())

    @property
    def state(self) -> str:
        return self._derived("state")

    @property
    def verifier(self) -> str:
        return self._derived("pkce verifier")

    @property
    def challenge(self) -> str:
        return _base64url(hashlib.sha256(self.verifier.encode()).digest())

    def began(self, state: str) -> bool:
        """Whether this browser began the login that ``state`` names."""
        return bool(self.secret) and hmac.compare_digest(self.state.encode(), state.encode())


def _base64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


# =============================================================================
# The issuer
# =============================================================================


def _https_address(env: Mapping[str, str], name: str) -> str:
    url = env.get(name, "").strip()
    parts = urlsplit(url)
    parts.port  # noqa: B018 — raises on a port that is none
    odd = parts.username is not None or "?" in url or "#" in url or re.search(r"[^\x21-\x7e]", url)
    if parts.scheme != "https" or not parts.hostname or odd:
        raise ValueError(f"{name} must be an https address without login data or query")
    return url


@dataclass(frozen=True)
class ConsoleLogin:
    """The issuer's login path, this site's name there, and its one callback."""

    issuer_url: str
    callback_url: str
    site: str

    @classmethod
    def from_env(cls, env: Mapping[str, str], sites: tuple[str, ...]) -> ConsoleLogin | None:
        """None while neither address is set: the pasted token stays."""
        given = [bool(env.get(name, "").strip()) for name in (ISSUER_ENV, CALLBACK_ENV)]
        if not any(given):
            return None
        if not all(given):
            raise ValueError(f"{ISSUER_ENV} and {CALLBACK_ENV} must be set together")
        if len(sites) != 1:
            raise ValueError(f"{ISSUER_ENV} needs the JWT_SITE_* settings with one JWT_SITE_NAME")
        callback = _https_address(env, CALLBACK_ENV)
        if urlsplit(callback).path != CALLBACK_PATH:  # the pages link to root addresses
            raise ValueError(f"{CALLBACK_ENV} must be the host's address and {CALLBACK_PATH}")
        return cls(_https_address(env, ISSUER_ENV).rstrip("/"), callback, sites[0])

    def start_url(self, login: BrowserLogin) -> str:
        asked = {"site": self.site, "state": login.state, "code_challenge": login.challenge}
        return f"{self.issuer_url}/console?{urlencode(asked)}"

    async def site_token(self, login: BrowserLogin, query: Mapping[str, str]) -> str:
        """The token for the code the browser brought back."""
        code = query.get("code", "")
        if not login.began(query.get("state", "")):
            await self._use_up(code)
            raise ConsoleLoginError("not_started")
        if "error" in query:
            raise issuer_refusal(query["error"])
        if not _CODE.fullmatch(code):
            raise ConsoleLoginError("bad_request")
        return await self._redeem(code, login.verifier)

    async def _use_up(self, code: str) -> None:
        """A code this browser did not ask for stays in its address, and whoever
        began that login could redeem it. One try ends it, also a wrong one."""
        if _CODE.fullmatch(code):
            with contextlib.suppress(ConsoleLoginError):
                await self._redeem(code, BrowserLogin.new("").verifier)

    async def _redeem(self, code: str, verifier: str) -> str:
        fields = {
            "site": self.site,
            "callback": self.callback_url,
            "code": code,
            "verifier": verifier,
        }
        try:
            async with http_client() as client:
                answer = await client.post(f"{self.issuer_url}/console-token", json=fields)
            document = answer.json()
        except (httpx.HTTPError, ValueError):
            raise ConsoleLoginError("unavailable") from None  # the cause could quote the request
        found = document if isinstance(document, dict) else {}
        token = found.get("token")
        if answer.status_code == 200 and isinstance(token, str):
            return token
        raise issuer_refusal(str(found.get("error_id")).removeprefix("login."))


def http_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=_TIMEOUT_SEC, follow_redirects=False)


# =============================================================================
# Logs and traces
# =============================================================================

#: The query of these is a login's code: here, and on its way to the r4 client.
_CODE_PATHS = (CALLBACK_PATH, "/auth/cli-callback")
_UNTRACED_ENV = "OTEL_PYTHON_FASTAPI_EXCLUDED_URLS"


class HideCallbackQuery(logging.Filter):
    """uvicorn logs each request with its query."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(map(_without_code, record.args))
        return True


def _without_code(arg: object) -> object:
    path = arg.partition("?")[0] if isinstance(arg, str) else None
    return path if path in _CODE_PATHS else arg


def leave_untraced(env: MutableMapping[str, str]) -> None:
    """A span has the whole address, so these paths get none. For the tracing
    library, before it is loaded; what the operator left out stays out."""
    given = env.get(_UNTRACED_ENV, env.get("OTEL_PYTHON_EXCLUDED_URLS", ""))
    env[_UNTRACED_ENV] = ",".join(filter(None, (given, *_CODE_PATHS)))
