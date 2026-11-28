"""Launch token, cookie and request guard of ``r4 web`` (lane UX-W3, task w3-01).

``r4 web`` prints one URL with a random token once. The first visit with
that token gets a cookie and a redirect to the same URL without the token;
every later request carries the cookie. Host and Origin are checked on
every request so a DNS-rebinding page cannot reach the server. Pure: no
I/O, no clock, no global state.
"""

from __future__ import annotations

import hmac
import secrets
from collections.abc import Mapping
from urllib.parse import urlencode

from r4.web_local.seam import (
    COOKIE_NAME,
    TOKEN_BYTES,
    HttpRequest,
    ServerConfig,
    Verdict,
)


def new_token(nbytes: int = TOKEN_BYTES) -> str:
    """A fresh random token: ``secrets.token_urlsafe(nbytes)``. Two calls
    never return the same token. ``nbytes`` below 16 raises ``ValueError``."""
    if nbytes < 16:
        raise ValueError("token entropy must be at least 16 bytes")
    return secrets.token_urlsafe(nbytes)


def tokens_equal(given: str, expected: str) -> bool:
    """Constant-time compare (``hmac.compare_digest`` on the UTF-8 bytes).
    False when either is empty or either is not a ``str``."""
    if not isinstance(given, str) or not isinstance(expected, str):
        return False
    if not given or not expected:
        return False
    return hmac.compare_digest(given.encode("utf-8"), expected.encode("utf-8"))


def cookie_value(header: str, name: str = COOKIE_NAME) -> str:
    """The value of cookie ``name`` in a ``Cookie`` header; ``""`` when absent.

    The header is ``;``-separated ``name=value`` pairs with optional spaces
    around each pair. The first pair whose name is exactly ``name`` wins.
    A pair without ``=`` is skipped. The value is returned as written
    (surrounding spaces stripped; no unquoting). Never raises.
    """
    if not isinstance(header, str):
        return ""
    for pair in header.split(";"):
        pair_name, separator, value = pair.strip().partition("=")
        if separator and pair_name == name:
            return value.strip()
    return ""


def session_cookie(token: str, *, secure: bool = False) -> str:
    """The ``Set-Cookie`` value after a token exchange, exactly:
    ``r4_web=<token>; Path=/; HttpOnly; SameSite=Strict``, plus
    ``; Secure`` when ``secure``."""
    suffix = "; Secure" if secure else ""
    return f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict{suffix}"


def allowed_hosts(port: int) -> frozenset[str]:
    """``{"127.0.0.1:<port>", "localhost:<port>"}``."""
    return frozenset({f"127.0.0.1:{port}", f"localhost:{port}"})


def host_ok(host_header: str, port: int) -> bool:
    """The ``Host`` header names this server: after stripping spaces and
    lower-casing, it is one of :func:`allowed_hosts`. A missing port, any
    other port, any other name (a rebinding domain, ``0.0.0.0``, ``[::1]``)
    and ``""`` are refused."""
    return host_header.strip().lower() in allowed_hosts(port)


def origin_ok(origin: str | None, port: int) -> bool:
    """The ``Origin`` header, when sent, is this server.

    None or ``""`` (no header): True. Else it must equal, after stripping
    spaces and lower-casing, ``http://127.0.0.1:<port>`` or
    ``http://localhost:<port>`` (no path, no trailing slash). ``null`` and
    every other origin are refused.
    """
    if origin is None or origin == "":
        return True
    normalized = origin.strip().lower()
    return normalized in {f"http://{host}" for host in allowed_hosts(port)}


def strip_token(path: str, query: Mapping[str, str]) -> str:
    """The redirect target after a token exchange: ``path`` with the
    query rebuilt without the ``token`` parameter
    (``urllib.parse.urlencode`` of the remaining pairs, in their order).
    No ``?`` when nothing remains. ``path`` ``""`` counts as ``/``."""
    remaining = [(key, value) for key, value in query.items() if key != "token"]
    encoded = urlencode(remaining)
    target = path or "/"
    return f"{target}?{encoded}" if encoded else target


def bearer_token(header: str) -> str:
    """The token of an ``Authorization: Bearer <token>`` header; ``""``
    otherwise. The scheme matches in any case; one or more spaces after it."""
    scheme, separator, value = header.partition(" ")
    if not separator or scheme.lower() != "bearer":
        return ""
    return value.strip()


def check(request: HttpRequest, config: ServerConfig) -> Verdict:
    """Decide one request. Headers are read lower-case from
    ``request.headers``. In this order:

    1. ``host`` fails :func:`host_ok` -> ``deny`` 421 ``bad_host``.
    2. ``origin`` fails :func:`origin_ok` -> ``deny`` 403 ``bad_origin``.
    3. ``request.method`` is ``GET`` and the query has ``token``:
       it equals ``config.token`` (:func:`tokens_equal`) -> ``exchange``
       with ``status`` 303, ``location`` :func:`strip_token`, and
       ``set_cookie`` :func:`session_cookie` (``secure=config.secure``);
       else ``deny`` 403 ``bad_token``.
    4. The ``r4_web`` cookie (:func:`cookie_value` of ``cookie``) equals the
       token -> ``allow``.
    5. The ``authorization`` bearer token equals the token -> ``allow``.
    6. Else ``deny`` 401 ``no_token``.

    A token in the query of any other method is ignored (steps 4 to 6).
    ``allow`` has status 200 and empty strings elsewhere.
    """
    headers = request.headers
    if not host_ok(headers.get("host", ""), config.port):
        return Verdict("deny", status=421, code="bad_host")
    if not origin_ok(headers.get("origin"), config.port):
        return Verdict("deny", status=403, code="bad_origin")
    if request.method == "GET" and "token" in request.query:
        if tokens_equal(request.query["token"], config.token):
            return Verdict(
                "exchange",
                status=303,
                location=strip_token(request.path, request.query),
                set_cookie=session_cookie(config.token, secure=config.secure),
            )
        return Verdict("deny", status=403, code="bad_token")
    if tokens_equal(cookie_value(headers.get("cookie", "")), config.token):
        return Verdict("allow")
    if tokens_equal(bearer_token(headers.get("authorization", "")), config.token):
        return Verdict("allow")
    return Verdict("deny", status=401, code="no_token")
