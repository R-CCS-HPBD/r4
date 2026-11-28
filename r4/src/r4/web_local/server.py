"""The ``http.server`` adapter of ``r4 web`` (lane UX-W3; the mount).

Reads one request into a ``seam.HttpRequest``, runs ``auth.check``, then
``api.route`` or ``static.serve``, and writes the answer; an events route
streams ``sse.stream_frames``. Binds 127.0.0.1 only.
"""

from __future__ import annotations

import threading
from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BufferedIOBase
from typing import Any
from urllib.parse import parse_qsl, urlsplit

from r4.web_local import api, auth, sse, static
from r4.web_local.seam import (
    LOCAL_HOST,
    MAX_BODY_BYTES,
    SECURITY_HEADERS,
    HttpRequest,
    HttpResponse,
    ServerConfig,
    SessionHub,
    SseStart,
    Verdict,
    error_response,
)


def _first_values(pairs: list[tuple[str, str]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for key, value in pairs:
        out.setdefault(key, value)
    return out


_DRAIN_LIMIT = 8 * MAX_BODY_BYTES
"""Bytes of an oversized body read and dropped before the 413, so closing
the socket with unread input does not reset the connection before the
client reads the answer."""


def _content_length(headers: Mapping[str, str]) -> int | None:
    """The ``content-length`` header as an int (absent or blank: 0); None
    when it is not ASCII decimal digits."""
    value = headers.get("content-length", "").strip() or "0"
    if not (value.isascii() and value.isdecimal()):
        return None
    return int(value)


def _drain(stream: BufferedIOBase, count: int) -> None:
    """Read and drop up to ``count`` bytes; stops early at end of input."""
    while count > 0:
        chunk = stream.read(min(count, 65536))
        if not chunk:
            return
        count -= len(chunk)


def _verdict_response(verdict: Verdict) -> HttpResponse:
    if verdict.kind == "exchange":
        headers = [("Location", verdict.location), ("Set-Cookie", verdict.set_cookie)]
        return HttpResponse(verdict.status, b"", headers)
    return error_response(verdict.status, verdict.code, "request refused")


class LocalWebServer(ThreadingHTTPServer):
    """One ``r4 web``: the config, the hub, and a stop flag for streams."""

    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, port: int, hub: SessionHub, *, token: str, static_root: Any = None) -> None:
        super().__init__((LOCAL_HOST, port), _Handler)
        bound = int(self.server_address[1])
        self.config = ServerConfig(port=bound, token=token, static_root=static_root)
        self.hub = hub
        self.stopping = threading.Event()

    def stop(self) -> None:
        self.stopping.set()
        self.shutdown()
        self.server_close()


class _Handler(BaseHTTPRequestHandler):
    server: LocalWebServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - stdlib name
        return

    def _read_body(self, length: int) -> bytes:
        """At most ``MAX_BODY_BYTES + 1`` bytes of the body. A longer body is
        drained (up to ``_DRAIN_LIMIT``) and the connection closes after the
        answer, so its unread rest is never parsed as another request."""
        body = self.rfile.read(min(length, MAX_BODY_BYTES + 1)) if length else b""
        if length > len(body):
            self.close_connection = True
            _drain(self.rfile, min(length, _DRAIN_LIMIT) - len(body))
        return body

    def _request(self) -> HttpRequest | HttpResponse:
        parts = urlsplit(self.path)
        headers = _first_values([(k.lower(), v) for k, v in self.headers.items()])
        length = _content_length(headers)
        if length is None:
            self.close_connection = True
            return error_response(400, "bad_request", "bad content-length")
        body = self._read_body(length)
        query = _first_values(parse_qsl(parts.query, keep_blank_values=True))
        return HttpRequest(self.command.upper(), parts.path or "/", query, headers, body)

    def _write(self, response: HttpResponse, *, head: bool = False) -> None:
        self.send_response(response.status)
        for key, value in [*response.headers, *SECURITY_HEADERS]:
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(response.body)))
        self.end_headers()
        if not head:
            self.wfile.write(response.body)

    def _stream(self, start: SseStart) -> None:
        session = self.server.hub.get(start.sid)
        if session is None:
            self._write(error_response(404, "not_found", "no such session"))
            return
        self.send_response(200)
        for key, value in (
            ("Content-Type", "text/event-stream; charset=utf-8"),
            ("Cache-Control", "no-store"),
            ("X-Accel-Buffering", "no"),
            ("Connection", "close"),
            *SECURITY_HEADERS,
        ):
            self.send_header(key, value)
        self.end_headers()
        self.close_connection = True
        frames = sse.stream_frames(
            session,
            start.last_event_id,
            held=start.held,
            epoch=session.epoch,
            should_stop=self.server.stopping.is_set,
        )
        try:
            for chunk in frames:
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return

    def _dispatch(self) -> None:
        request = self._request()
        if isinstance(request, HttpResponse):
            self._write(request)
            return
        verdict = auth.check(request, self.server.config)
        if verdict.kind != "allow":
            self._write(_verdict_response(verdict))
            return
        if not api.is_api_path(request.path):
            answer = static.serve(self.server.config.static_root, request.path, request.method)
            self._write(answer, head=request.method == "HEAD")
            return
        routed = api.route(request, self.server.hub)
        if isinstance(routed, SseStart):
            self._stream(routed)
        else:
            self._write(routed)

    do_GET = _dispatch
    do_HEAD = _dispatch
    do_POST = _dispatch
    do_PUT = _dispatch
    do_PATCH = _dispatch
    do_DELETE = _dispatch


def make_server(
    hub: SessionHub, *, token: str, port: int = 0, static_root: Any = None
) -> LocalWebServer:
    """A server bound to ``127.0.0.1:port`` (0 picks a free port)."""
    return LocalWebServer(port, hub, token=token, static_root=static_root)


def launch_url(server: LocalWebServer) -> str:
    """The one URL to print: it carries the launch token."""
    config = server.config
    return f"http://{LOCAL_HOST}:{config.port}/?token={config.token}"
