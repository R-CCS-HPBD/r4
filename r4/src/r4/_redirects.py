"""What a redirect may take along in r4's shared HTTP client (ADR-137, D-4).

Several sites can share one origin, each under a path of its own. httpx keeps
the ``Authorization`` header on a redirect within the origin, so one site could
send a login on to another. Here a redirect that stays at the deployment the
request was made to is followed as it is (a trailing slash, a renamed route, http
to https), and any other without the login and every header that names the user
(a storage download at another host, the gateway's login page). A body goes to no
other deployment.
"""

from __future__ import annotations

from typing import Any, Callable
from urllib.parse import unquote

#: The first URL of a request: httpx hands ``extensions`` on to a redirected one.
_FIRST_URL = "r4_first_url"

#: The only headers a redirect takes to another deployment.
_PLAIN_HEADERS = frozenset(
    "accept accept-encoding accept-language connection content-length content-type host range "
    "transfer-encoding user-agent x-correlation-id".split()
)


def login_stays_home(config: Any) -> Callable[[Any], None]:
    """The httpx request hook that applies the rule above for ``config``."""

    def check(request: Any) -> None:
        first = request.extensions.get(_FIRST_URL)
        if first is None:
            request.extensions = {**request.extensions, _FIRST_URL: request.url}
            return
        home = _deployment_of(first, config)
        request.url = _under_its_prefix(request.url, first, home)
        if not _stays(request.url, first, home, config):
            _refuse_a_body(request)
            for name in set(request.headers) - _PLAIN_HEADERS:
                del request.headers[name]

    return check


def _refuse_a_body(request: Any) -> None:
    """A body stays at the gateway: it can hold a key, such as that of a sealed
    model source. Only a redirect that repeats the method takes one along."""
    import httpx

    if request.headers.get("content-length", "0") != "0" or "transfer-encoding" in request.headers:
        raise httpx.RequestError(
            f"the gateway redirects this request to another address ({request.url.host}); "
            "r4 did not send it there",
            request=request,
        )


def _deployment_of(url: Any, config: Any, *more: str) -> str:
    """The deepest known gateway address (or one of ``more``) that ``url`` is
    under, else its origin."""
    from .source import get_platform_sources
    from .source_context import within_deployment

    rows = (row.url for row in get_platform_sources())
    known = [getattr(config, "gateway_url", None), *more, *rows]
    homes = [str(home).rstrip("/") for home in known if within_deployment(str(url), home)]
    return max(homes, key=len, default=str(url.copy_with(raw_path=b"/")).rstrip("/"))


def _under_its_prefix(url: Any, first: Any, home: str) -> Any:
    """``url``, or the same route under ``home``: a gateway that a proxy serves
    under a path can name its own ``/gw/`` routes without that path."""
    from .source_context import same_origin, within_deployment

    if not url.path.startswith("/gw/") or not same_origin(str(url), home):
        return url
    prefix = url.__class__(home).raw_path.rstrip(b"/")
    if not prefix or within_deployment(str(url), home):
        return url
    moved = url.copy_with(raw_path=prefix + url.raw_path)
    return url if moved == first else moved


def _stays(url: Any, first: Any, home: str, config: Any) -> bool:
    """Whether ``url`` is at the deployment ``home`` of the ``first`` URL."""
    from .source_context import same_deployment

    if _is_upgrade(first, url):
        home = str(url.__class__(home).copy_with(scheme="https"))
    return not _climbs(url.path) and same_deployment(_deployment_of(url, config, home), home)


def _is_upgrade(first: Any, url: Any) -> bool:
    """From http to https at the same host, both on their default ports."""
    return (first.scheme, url.scheme) == ("http", "https") and (
        (first.host, first.port, url.port) == (url.host, None, None)
    )


def _climbs(path: str) -> bool:
    """Whether a server may read ``path`` as leaving its folder: a ``..`` segment,
    also encoded once more, with parameters (``..;x``) or after a backslash."""
    while path != unquote(path):
        path = unquote(path)
    parts = path.replace("\\", "/").split("/")
    return any(part.partition(";")[0] == ".." for part in parts)
