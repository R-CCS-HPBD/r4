"""urllib requests that carry a login (ADR-137): they follow no redirect."""

from __future__ import annotations

import urllib.request
from typing import Any
from urllib.parse import urlsplit


class _RefusedRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


def open_without_redirect(request: urllib.request.Request, timeout: float) -> Any:
    """``urlopen``, where a redirect is an ``HTTPError``. ``urlopen`` follows one
    with the ``Authorization`` header, to another host too."""
    return urllib.request.build_opener(_RefusedRedirects).open(request, timeout=timeout)


def https_address(gateway_url: str, answer: Any) -> str | None:
    """``gateway_url`` on https, when ``answer`` (an ``HTTPError`` or response) is a
    redirect from http to https at the same host; else None."""
    try:
        here, there = urlsplit(gateway_url), urlsplit(answer.headers.get("Location") or "")
        port = there.port
    except (AttributeError, ValueError):
        return None
    if (here.scheme, there.scheme) != ("http", "https") or here.hostname != there.hostname:
        return None
    host = f"[{there.hostname}]" if ":" in str(there.hostname) else there.hostname
    suffix = f":{port}" if port not in (None, 443) else ""
    return f"https://{host}{suffix}{here.path.rstrip('/')}"
