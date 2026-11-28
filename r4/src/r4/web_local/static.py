"""The web app's files for ``r4 web`` (lane UX-W3, task w3-07).

Serves a built single-page app from a directory under ``/app/`` (the real
UI is lanes UX-W1/W2), or a small placeholder page when there is none.
Never serves a file outside the directory.
"""

from __future__ import annotations

from pathlib import Path
from urllib.parse import unquote

from r4.web_local.seam import APP_PREFIX, HttpResponse

PLACEHOLDER_TITLE = "r4 web"
"""The ``<title>`` of the placeholder page."""

_CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".map": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}

_PLACEHOLDER = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>{PLACEHOLDER_TITLE}</title></head>
<body>
<h1>{PLACEHOLDER_TITLE}</h1>
<p>The web app is not installed. Run <code>r4 web --static &lt;dir&gt;</code>
to serve a built one.</p>
</body>
</html>
"""


def _response(
    status: int,
    body: bytes = b"",
    content_type_value: str | None = None,
    extra_headers: tuple[tuple[str, str], ...] = (),
) -> HttpResponse:
    """One response with the cache policy every static answer shares."""
    headers = [("Cache-Control", "no-cache")]
    if content_type_value is not None:
        headers.insert(0, ("Content-Type", content_type_value))
    headers.extend(extra_headers)
    return HttpResponse(status, body, headers)


def _not_found() -> HttpResponse:
    """The one refusal body, without disclosing anything about the target."""
    return _response(404, b"not found", "text/plain; charset=utf-8")


def _file_response(file: Path) -> HttpResponse:
    """A regular file's bytes and type; a vanished file is simply absent."""
    try:
        body = file.read_bytes()
    except OSError:
        return _not_found()
    return _response(200, body, content_type(file.name))


def _safe_rest(rest: str) -> bool:
    """Whether a decoded path below ``/app/`` cannot name another tree."""
    return not ("\x00" in rest or "\\" in rest or rest.startswith("/") or ".." in rest.split("/"))


def _served_file(root: Path, rest: str) -> Path | None:
    """``root / rest`` resolved, when it is a regular file inside the
    resolved ``root``; None otherwise. A symlink loop or a name the OS
    refuses (too long) is None, not an error."""
    try:
        base = root.resolve()
        target = (root / rest).resolve()
        if target.is_relative_to(base) and target.is_file():
            return target
    except (OSError, RuntimeError):
        return None
    return None


def _app_file(root: Path, rest: str) -> HttpResponse:
    """Serve one decoded, already checked path below the app directory."""
    target = _served_file(root, rest or "index.html")
    if target is not None:
        return _file_response(target)
    if "." in rest.rsplit("/", 1)[-1]:
        return _not_found()
    index = _served_file(root, "index.html")
    return _not_found() if index is None else _file_response(index)


def content_type(name: str) -> str:
    """The ``Content-Type`` for a file name, by its lower-cased suffix:

    ==========  ===========================================
    ``.html``   ``text/html; charset=utf-8``
    ``.js``     ``text/javascript; charset=utf-8``
    ``.mjs``    ``text/javascript; charset=utf-8``
    ``.css``    ``text/css; charset=utf-8``
    ``.json``   ``application/json``
    ``.map``    ``application/json``
    ``.svg``    ``image/svg+xml``
    ``.png``    ``image/png``
    ``.jpg``    ``image/jpeg``
    ``.jpeg``   ``image/jpeg``
    ``.ico``    ``image/x-icon``
    ``.woff2``  ``font/woff2``
    ``.txt``    ``text/plain; charset=utf-8``
    ==========  ===========================================

    Anything else: ``application/octet-stream``.
    """
    return _CONTENT_TYPES.get(Path(name).suffix.lower(), "application/octet-stream")


def placeholder_page() -> bytes:
    """A small UTF-8 HTML page: ``<!doctype html>``, ``<title>r4 web</title>``,
    and a sentence saying the web app is not installed and ``r4 web
    --static <dir>`` serves a built one. No script, no external URL, no
    inline style attribute."""
    return _PLACEHOLDER.encode("utf-8")


def serve(root: Path | None, path: str, method: str = "GET") -> HttpResponse:
    """Answer a request for ``path`` (the raw path, no query).

    1. ``method`` not ``GET`` or ``HEAD``: 405 with ``Allow: GET, HEAD``.
    2. ``/``: 302 ``Location: /app/``. ``/app``: 302 ``Location: /app/``.
    3. A path not below ``/app/``: 404.
    4. The rest after ``/app/`` is percent-decoded (``urllib.parse.unquote``).
       It is refused (404) when it contains NUL or ``\\``, starts with
       ``/``, or has a ``..`` segment.
    5. ``root`` None or not a directory: 200 :func:`placeholder_page`
       (``text/html; charset=utf-8``) for every path below ``/app/``.
    6. The rest ``""`` means ``index.html``. The file ``root / rest`` is
       resolved (symlinks too); outside ``root.resolve()``: 404. A regular
       file: 200 with its bytes and :func:`content_type`.
    7. Not a file, and the last segment has no ``.`` (a client route such
       as ``/app/s/<sid>``): 200 ``root / "index.html"`` when it is a file.
    8. Else 404.

    A 404 has a ``text/plain; charset=utf-8`` body ``not found``. Every
    answer has ``Cache-Control: no-cache``. ``HEAD`` answers the same
    status and headers with an empty body.
    """
    if method not in ("GET", "HEAD"):
        answer = _response(405, extra_headers=(("Allow", "GET, HEAD"),))
    elif path in ("/", "/app"):
        answer = _response(302, extra_headers=(("Location", APP_PREFIX),))
    elif not path.startswith(APP_PREFIX):
        answer = _not_found()
    else:
        rest = unquote(path[len(APP_PREFIX) :])
        if not _safe_rest(rest):
            answer = _not_found()
        elif root is None or not root.is_dir():
            answer = _response(200, placeholder_page(), "text/html; charset=utf-8")
        else:
            answer = _app_file(root, rest)
    if method == "HEAD":
        answer.body = b""
    return answer
