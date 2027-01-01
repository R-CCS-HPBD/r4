"""The UMRS login service, as r4 speaks to it (ADR-137, the issuer).

One login there is good for every HPC site of the institution. The login gives
a *grant*; the service exchanges the grant for a short token of one site.

The front web server of the institution names the service at the origin of its
gateways (:data:`WELL_KNOWN`). No site can answer there where each site has a
path of its own on that origin, and the service is under none of them. A gateway
that has the whole origin to itself, such as one behind a tunnel, could answer
there itself, so it names no login service. A login goes on only when the login
page that the service returns names that very service for the provider's answer
(:func:`_is_page_of`). That is the word of the service itself, which could pass a
login on to another one. So the answer names its service too, and the code of an
answer that names another one, or none, goes nowhere
(:func:`r4.oidc.await_callback`). The grant and the secret of a login that is
under way go to that address only: every call here takes it, no redirect is
followed, and an address without TLS is not used.
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import parse_qsl, urlsplit

from .auth import LoginGrant, TokenInfo, decode_jwt_claims

logger = logging.getLogger(__name__)

#: Connect and read limit of one call; a renewal in the middle of a command waits
#: this long at most.
TIMEOUT_SEC = 10.0
SITE_TOKEN_TYPE = "umrs-site+jwt"

#: Where an origin names its login service: ``{"version": 1, "login_path": "/x"}``.
WELL_KNOWN = "/.well-known/umrs-login"
_PATH = re.compile(r"(/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+")
#: What a challenge may hold: it goes into the text that the person signs.
_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{16,256}")
_CODE = re.compile(r"login\.[a-z_]{1,64}")

#: The state of the caller's account at a site that gives a token.
ENABLED = "enabled"
#: What the person can do about every other state.
_ACCOUNT_STEPS = {
    "absent": "you have no account at this site: ask its administrator to add you",
    "disabled": "your account at this site is disabled: ask its administrator",
    "not_linked": (
        "the account of your name at this site is not linked to your login: "
        "ask its administrator to link it"
    ),
}
_ENDED = frozenset({"login.grant_unknown", "login.grant_expired", "login.grant_revoked"})
#: The login page or its answer belongs to another service than the one asked.
OTHER_SERVICE = "login.other_service"
#: A browser login of the same person is refused for the same reason.
_NOT_BY_BROWSER = frozenset({"login.account_disabled", "login.unreachable"})
#: What to do about a login that the same command would not get through again.
_LOGIN_STEPS = {
    "login.identity_unknown": ("no site knows this login: ask a site's administrator to add you"),
    "login.key_unknown": (
        "Log in in the browser with a second factor and run: r4 auth key add{key}. "
        "Or ask an administrator to add the key"
    ),
    "login.key_off": "Log in without --key",
    "login.key_only": "Log in with yours: {command} --key",
    "login.other_issuer": "Nothing was signed. Tell the administrator of the login service",
    OTHER_SERVICE: (
        "The login was stopped. Ask the administrator of this gateway before you try again"
    ),
}
_ACCOUNT_CODES = {
    "login.account_absent": "absent",
    "login.account_disabled": "disabled",
    "login.identity_ambiguous": "not_linked",
}


class LoginRefused(Exception):
    """The service said no, or did not answer. ``code`` is one of its ``login.*``
    words, or ``login.unreachable`` / ``login.bad_answer`` / ``login.outcome_unknown``.
    Holds no secret."""

    def __init__(self, code: str, message: str, retry_after: int = 0) -> None:
        super().__init__(message)
        self.code = code
        self.retry_after = retry_after

    @property
    def ended(self) -> bool:
        """The login is over, not only this request."""
        return self.code in _ENDED

    @property
    def cured_by_browser(self) -> bool:
        """Whether a login in the browser can succeed where an older token did not."""
        return self.code not in _NOT_BY_BROWSER


def account_step(state: Optional[str]) -> Optional[str]:
    """The next step for an account that gives no token; None = it gives one, or
    nothing is known."""
    step = _ACCOUNT_STEPS.get(str(state))
    return f"{step}. Then run: r4 auth refresh" if step else None


def next_step(refused: LoginRefused, login_command: str) -> str:
    """What the person should do about ``refused``, with the command to run."""
    account = account_step(_ACCOUNT_CODES.get(refused.code))
    if account:
        return account
    if refused.ended:
        return f"your login has ended. Log in again: {login_command}"
    if refused.code == "login.second_factor_required":
        return f"this account needs a second factor. Log in again with it: {login_command}"
    if refused.code in ("login.busy", "login.changed"):
        return str(refused)
    if refused.code == "login.site_unknown":
        return "the login service no longer serves this site. Run: r4 auth refresh"
    return f"the login service gave no token ({refused}). Your login is kept: try again"


def login_step(refused: LoginRefused, login_command: str, key: str = "") -> str:
    """The same for a login that was refused: nothing new is stored. ``key`` is the
    path of the security key as an argument, "" = the usual one."""
    if refused.code in _ACCOUNT_CODES or refused.code == "login.second_factor_required":
        return next_step(refused, login_command)
    step = _LOGIN_STEPS.get(refused.code)
    if step:
        return step.format(key=key, command=login_command)
    wait = f"in {refused.retry_after} seconds" if refused.retry_after else "again"
    return f"Try {wait}: {login_command}"


# ── addresses ────────────────────────────────────────────────────────────────


def _origin(url: str) -> Optional[str]:
    from .source_context import dialed_host

    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}" if dialed_host(url) is not None else None


def on_origin(url: str, path: Any) -> Optional[str]:
    """``path`` on the origin of ``url``; None when it is no plain path."""
    text = path.rstrip("/") if isinstance(path, str) else ""
    origin = _origin(url) if _PATH.fullmatch(text) else None
    return f"{origin}{text}" if origin else None


def _is_private_way(url: str) -> bool:
    from .source_context import is_loopback_url

    return url.startswith("https://") or is_loopback_url(url)


def _is_in_a_site(url: str, sites: list[str]) -> bool:
    """Whether ``url`` is at or under the address of one of these gateways."""
    from .source_context import within_deployment

    return any(within_deployment(url, site) for site in sites)


def _known_paths() -> list[str]:
    """The gateways in the source list that have a path of their own. A row for the
    bare origin says nothing about who answers there."""
    from .source import get_platform_sources

    return [row.url for row in get_platform_sources() if urlsplit(row.url).path.strip("/")]


def discover(gateway_url: Any) -> Optional[str]:
    """The address of the login service that the origin of ``gateway_url`` names;
    None = it names none, so the login goes on as before. A gateway without a path
    contains every address of its origin, so none is taken from it."""
    from .config import _normalize_gateway_url

    gateway = _normalize_gateway_url(str(gateway_url or "")).rstrip("/")
    origin = _origin(gateway) if gateway else None
    if origin is None or not _is_private_way(origin):
        return None
    url = on_origin(origin, _named_path(origin))
    if url and _is_in_a_site(url, [gateway, *_known_paths()]):
        logger.warning(
            "%s names a login service at an address where a site can answer; it is not used", origin
        )
        return None
    return url


def _is_version_1(answer: dict[str, Any]) -> bool:
    version = answer.get("version")
    return version == 1 and not isinstance(version, bool)


def _named_path(origin: str) -> Any:
    """The ``login_path`` of the origin's answer; None for any other answer."""
    try:
        response = _send(f"{origin}{WELL_KNOWN}")
        answer = response.json() if response.status_code == 200 else None
    except (LoginRefused, ValueError):
        return None
    if not isinstance(answer, dict) or not _is_version_1(answer):
        return None
    return answer.get("login_path")


# ── calls ────────────────────────────────────────────────────────────────────


def _client(url: str) -> Any:
    import httpx

    from .source_context import is_loopback_url

    # A transport of its own keeps a login on this computer from HTTP_PROXY.
    direct = httpx.HTTPTransport() if is_loopback_url(url) else None
    return httpx.Client(
        timeout=TIMEOUT_SEC,
        follow_redirects=False,
        headers={"Accept": "application/json"},
        transport=direct,
    )


def _send(url: str, fields: Optional[dict[str, str]] = None) -> Any:
    """``GET`` ``url``, or ``POST`` ``fields`` to it. A client that cannot be made
    (a proxy or certificate file this computer lacks) reaches nothing either."""
    import httpx

    try:
        with _client(url) as client:
            return client.get(url) if fields is None else client.post(url, json=fields)
    except (httpx.HTTPError, httpx.InvalidURL, ImportError, OSError, ValueError) as exc:
        reason = f"The login service did not answer ({type(exc).__name__})"
        raise LoginRefused("login.unreachable", reason) from None


def _call(url: str, route: str, fields: Optional[dict[str, str]] = None) -> dict[str, Any]:
    """``GET`` ``url``'s ``route``, or ``POST`` ``fields`` to it."""
    if not _is_private_way(url):
        raise LoginRefused("login.unreachable", "The login service is used over https only")
    return _answer(_send(f"{url}/{route}", fields))


def _answer(response: Any) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        reason = f"The login service gave no usable answer (HTTP {response.status_code})"
        raise LoginRefused("login.bad_answer", reason)
    if response.status_code != 200:
        raise _refusal(response, body)
    return body


def _refusal(response: Any, body: dict[str, Any]) -> LoginRefused:
    from .sites import safe_text

    code = str(body.get("error_id") or "")
    if not _CODE.fullmatch(code):
        reason = f"The login service refused with HTTP {response.status_code}"
        return LoginRefused("login.bad_answer", reason)
    wait = str(response.headers.get("retry-after") or "")
    seconds = min(int(wait), 3600) if wait.isascii() and wait.isdigit() else 0
    return LoginRefused(code, safe_text(body.get("message") or code), seconds)


def login_methods(url: str) -> tuple[str, ...]:
    """The ways to log in there: ``provider``, ``old_token``, ``security_key``."""
    return _methods(_call(url, "info"))


def _methods(info: dict[str, Any]) -> tuple[str, ...]:
    methods = info.get("login_methods")
    return tuple(str(name) for name in methods) if isinstance(methods, list) else ()


def _is_page_of(url: str, authorize_url: str) -> bool:
    """Whether the provider sends the answer of this login page to the service at
    ``url``. A page that a service elsewhere began names that one, and the provider
    knows registered addresses only. A request object could name another address
    than the page does, so a page with one is not used."""
    from .source_context import same_deployment

    try:
        asked = parse_qsl(urlsplit(authorize_url).query, keep_blank_values=True)
    except ValueError:
        return False
    if any(name in ("request", "request_uri") for name, _ in asked):
        return False
    back = [value for name, value in asked if name == "redirect_uri"]
    return len(back) == 1 and same_deployment(back[0], f"{url}/callback")


def start(url: str) -> dict[str, str]:
    """Begin a login: ``login`` (secret), ``state``, ``authorize_url``."""
    answer = _call(url, "start", {})
    names = ("login", "state", "authorize_url")
    begun = {name: answer.get(name) for name in names}
    if not all(isinstance(value, str) and value for value in begun.values()):
        raise LoginRefused("login.bad_answer", "The login service began no login")
    if not _is_private_way(str(begun["authorize_url"])):
        raise LoginRefused("login.bad_answer", "The provider's login page is not on https")
    if not _is_page_of(url, str(begun["authorize_url"])):
        reason = "The provider's login page answers to another address than this login service"
        raise LoginRefused(OTHER_SERVICE, reason)
    return {name: str(value) for name, value in begun.items()}


def complete(url: str, login: str, state: str, code: str) -> LoginGrant:
    return _grant(url, _call(url, "complete", {"login": login, "state": state, "code": code}))


def use_old_token(url: str, token: str) -> LoginGrant:
    """A login by an older platform token; the service takes each one once."""
    return _grant(url, _call(url, "old-token", {"token": token}))


# ── a security key ───────────────────────────────────────────────────────────


def check_takes_keys(url: str) -> None:
    """Refuse before anything is signed: a service that takes no security keys,
    and one that has another name than the address r4 knows it by. That address
    is what the person signs, so the signature is good at no other service."""
    info = _call(url, "info")
    if "security_key" not in _methods(info):
        raise LoginRefused("login.key_off", "This login service does not accept security keys")
    if info.get("issuer") != url:
        message = f"The login service at {url} goes by another name"
        raise LoginRefused("login.other_issuer", message)


def _challenge(answer: dict[str, Any]) -> str:
    challenge = answer.get("challenge")
    if not isinstance(challenge, str) or not _CHALLENGE.fullmatch(challenge):
        raise LoginRefused("login.bad_answer", "The login service gave no challenge to sign")
    return challenge


def key_login(url: str, sign: Callable[[bytes], str]) -> LoginGrant:
    """A login by the signature of a security key; ``sign`` asks the person."""
    from .security_key import login_text

    check_takes_keys(url)
    challenge = _challenge(_call(url, "key-start", {}))
    proof = {"challenge": challenge, "signature": sign(login_text(url, challenge))}
    return _grant(url, _call(url, "key-complete", proof))


def add_key(grant: LoginGrant, sign: Callable[[bytes], str]) -> None:
    """Add the key that ``sign`` signs with to the account of ``grant``."""
    from .security_key import enrolment_text

    check_takes_keys(grant.url)
    begun = _call(grant.url, "key-add-start", {"grant": grant.grant})
    if begun.get("username") != grant.username:
        raise LoginRefused("login.bad_answer", "The login service named another account")
    challenge = _challenge(begun)
    signature = sign(enrolment_text(grant.url, grant.username, challenge))
    fields = {"grant": grant.grant, "challenge": challenge, "signature": signature}
    _change(grant.url, "key-add", fields)


def _change(url: str, route: str, fields: dict[str, str]) -> dict[str, Any]:
    """:func:`_call` for a request that changes the account: when its answer is
    lost, nobody here knows whether the service did it."""
    try:
        return _call(url, route, fields)
    except LoginRefused as exc:
        if exc.code not in ("login.unreachable", "login.bad_answer"):
            raise
        raise LoginRefused("login.outcome_unknown", str(exc)) from None


def keys(grant: LoginGrant) -> list[dict[str, Any]]:
    """The security keys of the account."""
    found = _call(grant.url, "keys", {"grant": grant.grant}).get("keys")
    if not isinstance(found, list):
        raise LoginRefused("login.bad_answer", "The login service gave no list of keys")
    return [key for key in found if isinstance(key, dict)]


def remove_key(grant: LoginGrant, fingerprint: str) -> int:
    """How many logins ended with the key."""
    fields = {"grant": grant.grant, "fingerprint": fingerprint}
    ended = _change(grant.url, "key-remove", fields).get("logins_ended")
    return ended if isinstance(ended, int) else 0


def _grant(url: str, answer: dict[str, Any]) -> LoginGrant:
    grant, user, ends = (answer.get(name) for name in ("grant", "username", "expires_at"))
    named = isinstance(grant, str) and isinstance(user, str) and grant and user
    if not named or not isinstance(ends, int):
        raise LoginRefused("login.bad_answer", "The login service answered without a login")
    return LoginGrant(url, str(grant), str(user), float(ends))


def logout(grant: LoginGrant) -> None:
    _call(grant.url, "logout", {"grant": grant.grant})


@dataclass(frozen=True)
class Site:
    """One HPC site of the institution, and the caller's account there."""

    name: str
    label: str
    url: str
    account: str


def _site(grant: LoginGrant, entry: Any) -> Optional[Site]:
    from .sites import safe_text, safe_token

    if not isinstance(entry, dict):
        return None
    name, url = safe_token(entry.get("name")), on_origin(grant.url, entry.get("path"))
    if name is None or url is None:
        return None
    account = safe_token(entry.get("account")) or "unknown"
    return Site(name, safe_text(entry.get("label") or name), url, account)


def sites(grant: LoginGrant) -> list[Site]:
    """The sites with a gateway on the origin of the login. An entry with
    another kind of address is left out; an answer without any site is none, so
    that it cannot empty the source list."""
    answer = _call(grant.url, "sites", {"grant": grant.grant}).get("sites")
    entries = answer if isinstance(answer, list) else []
    found = [site for site in (_site(grant, entry) for entry in entries) if site is not None]
    if not found or _is_in_a_site(grant.url, [site.url for site in found]):
        raise LoginRefused("login.bad_answer", "The login service gave no usable list of sites")
    return found


# ── a site token ─────────────────────────────────────────────────────────────


def is_site_token(credential: Any) -> bool:
    """Whether ``credential`` is of the site-token class, by its header."""
    head, _, rest = str(credential or "").partition(".")
    header = decode_jwt_claims(f".{head}.") if rest else None
    return isinstance(header, dict) and header.get("typ") == SITE_TOKEN_TYPE


def site_token(grant: LoginGrant, site: str) -> TokenInfo:
    """A token of ``site``. Its end is counted from now by the token's own times,
    so a wrong clock on this computer does not matter."""
    answer = _call(grant.url, "site-token", {"grant": grant.grant, "site": site})
    token = answer.get("token")
    claims = decode_jwt_claims(token) if isinstance(token, str) and is_site_token(token) else None
    claims = claims if isinstance(claims, dict) else {}
    issued, ends = claims.get("iat"), claims.get("exp")
    named = (claims.get("aud"), claims.get("sub")) == (site, grant.username)
    if not (named and isinstance(issued, int) and isinstance(ends, int)):
        raise LoginRefused("login.bad_answer", "The login service gave no token of this site")
    now = time.time()
    return TokenInfo(
        str(token),
        expires_at=now + ends - issued,
        login_url=grant.url,
        site=site,
        received_at=now,
    )
