"""The seam of ``r4 web`` (lane UX-W3, 2026-11-27): shared types and constants.

``r4 web`` is a small HTTP server on 127.0.0.1 that serves the web app and
the same route shapes as the hosted venue (plan UI-D5, section 3.4) over a
local bridge process. A browser client (``packages/r4-app``) talks to either
with one transport: SSE for view ops, POST for commands.

Module map (each module is pure and tested alone; ``hub``, ``process``,
``server`` and ``r4._cli.web`` are the thin mount):

==============  ===============================================================
``seam``        this file: constants, request/response values, protocols
``wire``        bridge JSONL lines the link writes (request, answers, cancel)
``auth``        launch token, cookie, Host/Origin checks: one ``check()``
``ring``        a bounded, thread-safe ring of one session's ops
``fold``        folds ops into the state a ``session.snapshot`` op carries
``sse``         SSE framing and the frame stream of one connection
``link``        one bridge process: wire lines in, ops out, user commands
``api``         the JSON routes: a pure ``route(request, hub)``
``static``      the web app's files, or a placeholder page
``hub``         sessions by id: a link, a ring and a fold each
``process``     the bridge subprocess behind a ``BridgeChannel``
``server``      the ``http.server`` adapter: guard, dispatch, stream
==============  ===============================================================

Routes (``route()`` in ``api``). The binding table is
``contracts/web/v1/routes.json`` (the web join, 2026-11-27): the hosted
paths under ``/gw/companion`` win and ``r4 web`` serves them unchanged, so a
client needs no switch; ``r4/tests/test_web_route_contract.py`` pins it:

=======  ==============================================================  =======
GET      ``/auth/session``                                               who
POST     ``/auth/logout``                                                cookie
GET      ``/gw/companion/sessions``                                      list
POST     ``/gw/companion/sessions``                                      create
GET      ``/gw/companion/sessions/{sid}``                                row
DELETE   ``/gw/companion/sessions/{sid}``                                close
POST     ``/gw/companion/sessions/{sid}/archive``                        archive
GET      ``/gw/companion/sessions/{sid}/events``                         SSE
POST     ``/gw/companion/sessions/{sid}/queue``                          a turn
POST     ``/gw/companion/sessions/{sid}/approvals/{aid}/decision``       Ask
POST     ``/gw/companion/sessions/{sid}/questions/{qid}/answer``         Ask
POST     ``/gw/companion/sessions/{sid}/venue/start``                    start
POST     ``/gw/companion/sessions/{sid}/venue/stop``                     Stop
POST     ``/gw/companion/sessions/{sid}/tasks/{tid}/{verb}``             501
=======  ==============================================================  =======

SSE (the hosted stream's rules): each op is one unnamed event with id
``<epoch>:<seq>``; ``Last-Event-ID`` (or ``?last_event_id=``) resumes, a
bare ``<seq>`` meaning this epoch. A client that names an id the ring
cannot serve gets ``event: reset`` before the snapshot; a stream whose
session ends gets ``event: end``.

An Ask id of the view contract names its route: ``approval:<aid>`` answers
on ``approvals/<aid>/decision``, ``question:<qid>`` on
``questions/<qid>/answer`` (``r4.companion.ui.view_ops_asks``).

Rules every module keeps: no import of ``umrs``; no network but the bound
socket; no value of one deployment; complexity <= 9 per function.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Protocol

Op = dict[str, Any]
"""One view op: ``{"v": 1, "sid", "seq", "at", "op", ...}``
(``contracts/view/v1/view.schema.json``)."""

Rec = dict[str, Any]
"""A JSON object."""

# -- Constants ----------------------------------------------------------------

LOCAL_HOST = "127.0.0.1"
"""The only address ``r4 web`` binds."""

SESSIONS_PREFIX = "/gw/companion/sessions"
"""The hosted path of the session routes, served unchanged."""

AUTH_SESSION_PATH = "/auth/session"
AUTH_LOGOUT_PATH = "/auth/logout"

APP_PREFIX = "/app/"
"""Where the web app's files are served; ``/`` redirects here."""

COOKIE_NAME = "r4_web"
"""The cookie the launch token is exchanged for."""

TOKEN_PARAM = "token"
"""The query parameter of the launch URL that carries the token."""

TOKEN_BYTES = 32
"""Random bytes in a launch token (``secrets.token_urlsafe``: 43 chars)."""

RING_CAPACITY = 2048
"""Ops kept per session for ``Last-Event-ID`` resume; older ones need a snapshot."""

HEARTBEAT_S = 15.0
"""Seconds between SSE heartbeat comments when no op arrives (plan UI-D5)."""

RETRY_MS = 3000
"""The ``retry:`` an SSE stream announces first."""

MAX_BODY_BYTES = 262_144
"""A request body above this is refused with 413."""

MAX_TEXT_CHARS = 100_000
"""A user message above this many characters is refused with 413."""

CREATE_TIMEOUT_S = 60.0
"""How long session create waits for the bridge's ``initialize`` reply."""

ARCHIVE_TIMEOUT_S = 10.0
"""How long an archive request waits for the bridge's acknowledgement."""

ERROR_CODE_HEADER = "x-platform-error-code"
"""The header that names an error's code (the hosted routes send it too)."""

APPROVAL_DECISIONS: tuple[str, ...] = ("once", "always", "reject")
"""The decisions an approval accepts (the hosted route's own set)."""

ID_CHARS = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-")
"""Characters a path id (session, approval, question) may use; 1 to 128 of them."""

SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    (
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ),
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
)
"""Sent on every response; no CORS header is ever sent."""


def clear_cookie_header(*, secure: bool = False) -> str:
    """The ``Set-Cookie`` value that removes the session cookie."""
    tail = "; Secure" if secure else ""
    return f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0{tail}"


# -- Request and response values ----------------------------------------------


@dataclass(frozen=True)
class HttpRequest:
    """One request as the server read it.

    * ``method``: upper case (``GET``).
    * ``path``: the path without the query, not percent-decoded.
    * ``query``: the first value of each query parameter, decoded.
    * ``headers``: header names in lower case; the first value of each.
    * ``body``: the raw body (at most ``MAX_BODY_BYTES + 1`` bytes are read).
    """

    method: str
    path: str
    query: Mapping[str, str] = field(default_factory=dict)
    headers: Mapping[str, str] = field(default_factory=dict)
    body: bytes = b""


@dataclass
class HttpResponse:
    """One complete response. ``headers`` keep their order; the server adds
    ``Content-Length`` and the ``SECURITY_HEADERS``."""

    status: int
    body: bytes = b""
    headers: list[tuple[str, str]] = field(default_factory=list)

    def header(self, name: str) -> str | None:
        """The first value of header ``name`` (any case), or None."""
        wanted = name.lower()
        return next((value for key, value in self.headers if key.lower() == wanted), None)


def json_text(payload: object) -> str:
    """``payload`` as compact JSON (``ensure_ascii=False``) whose text always
    encodes as UTF-8: a lone surrogate (a browser's ``\\ud83d`` escape that
    ``json.loads`` kept) stays a ``\\uXXXX`` escape instead of raising.
    Raw surrogates only occur inside JSON strings, where that escape is valid."""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    return raw.encode("utf-8", "backslashreplace").decode("utf-8")


def json_response(
    status: int, payload: object, headers: tuple[tuple[str, str], ...] = ()
) -> HttpResponse:
    """``payload`` as compact UTF-8 JSON (:func:`json_text`) with
    ``Content-Type: application/json; charset=utf-8`` and ``Cache-Control:
    no-store``, then ``headers``."""
    body = json_text(payload).encode("utf-8")
    base = [("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store")]
    return HttpResponse(status, body, [*base, *headers])


def error_response(
    status: int, code: str, message: str, headers: tuple[tuple[str, str], ...] = ()
) -> HttpResponse:
    """``{"error": {"code": code, "message": message}, "detail": message}``
    as :func:`json_response`, with ``ERROR_CODE_HEADER: code``. ``detail``
    and the header are what the hosted routes send (a typed platform
    error), so a client reads either server's error the same way."""
    payload = {"error": {"code": code, "message": message}, "detail": message}
    return json_response(status, payload, ((ERROR_CODE_HEADER, code), *headers))


@dataclass(frozen=True)
class SseStart:
    """What ``api.route`` answers for the events route: the server streams
    ``sse.stream_frames`` of session ``sid`` from ``last_event_id`` (a seq
    of the session's current epoch, or None). ``held``: the client named a
    last event id at all, so it holds a view, and a snapshot it gets must
    come after ``event: reset`` (the hosted rule)."""

    sid: str
    last_event_id: int | None
    held: bool = False


@dataclass(frozen=True)
class ServerConfig:
    """How one ``r4 web`` runs. ``host`` is always ``LOCAL_HOST``; ``port``
    is the bound port (never 0 once bound). ``token`` is the launch token.
    ``static_root`` is the web app's build directory, or None for the
    placeholder page. ``secure`` adds ``Secure`` to the cookie."""

    port: int
    token: str
    static_root: Path | None = None
    host: str = LOCAL_HOST
    secure: bool = False


@dataclass(frozen=True)
class Verdict:
    """What ``auth.check`` decided about a request.

    * ``allow``: serve it.
    * ``exchange``: a valid launch token in the query: answer ``status``
      (303) with ``Location: location`` and ``Set-Cookie: set_cookie``.
    * ``deny``: answer ``error_response(status, code, ...)``.
    """

    kind: Literal["allow", "exchange", "deny"]
    status: int = 200
    code: str = ""
    set_cookie: str = ""
    location: str = ""


@dataclass(frozen=True)
class RingRead:
    """``ring.since``: ``ops`` after the client's last id, oldest first.
    ``complete`` False: the ring cannot resume that id (none given, too
    old, or from another run); the client needs a ``session.snapshot``."""

    ops: list[Op]
    complete: bool


@dataclass(frozen=True)
class CreateParams:
    """The body of session create. ``session_id`` resumes a saved session;
    empty starts a new one (a local extension; the hosted route mints the
    id). ``model`` and ``title`` are optional; ``title`` comes from the
    hosted body's ``name``."""

    session_id: str = ""
    model: str = ""
    title: str = ""


class HubError(Exception):
    """A hub failure the API answers as ``error_response(status, code, message)``."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# -- Protocols ----------------------------------------------------------------


class BridgeChannel(Protocol):
    """The write side of one bridge process."""

    def write_line(self, line: str) -> None:
        """Write one JSON line (no newline; the channel adds it). Raises
        ``OSError`` (or ``ValueError``) once the process is gone."""

    def close(self) -> None:
        """End the process. Safe to call twice."""


class EventSource(Protocol):
    """What one SSE connection reads (``sse.stream_frames``)."""

    @property
    def closed(self) -> bool:
        """True once no op will ever come again."""

    def initial(self, last_event_id: int | None) -> list[Op]:
        """The ops to send first: the ops after ``last_event_id`` when the
        ring still has them, else one ``session.snapshot`` (empty when the
        session has no snapshot yet)."""

    def wait_after(self, seq: int, timeout: float) -> list[Op]:
        """The ops with a ``seq`` above ``seq``; waits up to ``timeout``
        seconds for one; ``[]`` on timeout or once closed."""


class LocalSession(EventSource, Protocol):
    """One session the hub holds: a bridge process and its ops."""

    @property
    def sid(self) -> str:
        """The session id (known once the session was created)."""

    @property
    def epoch(self) -> str:
        """This run of the session's ops (1 to 64 of ``A-Z a-z 0-9 . _ -``):
        the ``<epoch>`` of each SSE event id. A new run starts seq over."""

    def row(self) -> Rec:
        """The list row: ``{"session_id", "name", "updated_at", "venue":
        "local", "state", "archived_at": "", "revision": 0}`` (the hosted
        list's row shape)."""

    def send_text(self, text: str) -> str:
        """Send a user message: ``"sent"``, ``"queued"`` (a turn is running;
        it is sent when that turn ends) or ``"closed"``."""

    def clear_queue(self) -> int:
        """Drop the queued messages; how many were dropped."""

    def answer_approval(self, approval_id: str, decision: str) -> bool:
        """Answer the open approval ``approval:<approval_id>``; False when it
        is not open or ``decision`` is not one of ``APPROVAL_DECISIONS``."""

    def answer_question(self, question_id: str, answer: str | None) -> bool:
        """Answer the open question ``question:<question_id>`` (None
        dismisses it); False when it is not open."""

    def cancel(self) -> bool:
        """Stop the running turn; False when none runs (``venue/stop``)."""

    def archive(self, timeout: float = ARCHIVE_TIMEOUT_S) -> Rec:
        """Archive this session after the bridge acknowledges the request."""


class SessionHub(Protocol):
    """The sessions of one ``r4 web``."""

    def create(self, params: CreateParams) -> LocalSession:
        """Start a bridge and wait for its session. Raises :class:`HubError`."""

    def get(self, sid: str) -> LocalSession | None:
        """The session ``sid``, or None."""

    def sessions(self) -> list[LocalSession]:
        """Every session, most recently updated first."""

    def close(self, sid: str) -> bool:
        """End the session's bridge and forget it; False when unknown."""
