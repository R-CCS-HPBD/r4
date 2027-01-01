"""One bridge process seen from ``r4 web`` (lane UX-W3, task w3-05).

The link writes the bridge's JSONL requests and answers, reads its output
lines, and runs the native view-op projection of lane UX-V1
(``r4.companion.ui.view_ops.project``) over both directions, exactly as the
bridge's own emitter does. Every op goes to ``sink``. User commands from
the browser become the same lines the TUI writes (``r4.web_local.wire``).

The bridge's ``view_op`` lines (when ``R4_BRIDGE_VIEW_OPS=1`` leaked into
its environment) are ignored, so no op is emitted twice.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Literal

from r4.companion.ui.view_ops import now_ms, project, project_bridge_exit
from r4.companion.ui.view_ops_state import (
    Projection,
    WireEntry,
    create_projection,
    rec,
    text,
    wire_id,
)
from r4.web_local import wire
from r4.web_local.seam import (
    APPROVAL_DECISIONS,
    ARCHIVE_TIMEOUT_S,
    BridgeChannel,
    HubError,
    Op,
    Rec,
)

Projector = Callable[[Projection, WireEntry], list[Op]]
ExitProjector = Callable[[Projection, int, "int | None"], list[Op]]


_INIT_ID = 1
"""The request id of ``initialize``."""


def _init_error(line: Rec) -> str:
    """The message of a failed ``initialize`` reply."""
    error = line.get("error")
    message = rec(error).get("message")
    if isinstance(message, str) and message:
        return message
    return str(error) if error else "initialize failed"


def _archive_error(line: Rec) -> str:
    """The message of a failed ``session.archive`` reply."""
    error = line.get("error")
    message = rec(error).get("message")
    if isinstance(message, str) and message:
        return message
    return str(error) if error else "session.archive failed"


def _asked_id(line: Rec, key: str) -> tuple[str, object] | None:
    """``(wire_id(X), X)`` for ``{key: {"id": X}}``; None when absent."""
    body = line.get(key)
    if not isinstance(body, dict):
        return None
    original = body.get("id")
    key_id = wire_id(original)
    return (key_id, original) if key_id else None


class BridgeLink:
    """One bridge process: its projection, its in-flight request, its queue.

    Request ids count from 1 (``initialize`` is 1). At most one request is
    in flight: ``initialize`` or one turn (``send_message``). Thread-safe:
    one lock is held from the projection of a line to the write of that
    line and the ``sink`` call; ``sink`` must not call back into the link.

    How a line is handled (both directions):

    * A line the link writes is first projected as ``dir="in"`` (so the
      projection knows the request before its reply), then the ops (if any)
      go to ``sink`` in one call, then ``channel.write_line(wire.encode(line))``.
      A write that raises ``OSError`` or ``ValueError`` closes the link
      (:attr:`closed` True) and the command reports failure.
    * A bridge output line (:meth:`on_line`) is decoded with
      ``wire.decode_line``; None and a dict with a ``view_op`` key are
      ignored. Else it is projected as ``dir="out"`` and the ops go to
      ``sink``; then the bookkeeping below.

    Bookkeeping of output lines:

    * ``{"approval_request": {"id": X, ...}}``: approval ``wire_id(X)`` is
      open; ``X`` is kept as it was (a number stays a number).
    * ``{"ask_user_request": {"id": X, ...}}``: question ``wire_id(X)`` is open.
    * A reply ``{"id": N, ...}`` whose ``N`` equals the in-flight id ends it:

      - the ``initialize`` reply: when ``ok`` is True, :attr:`sid` becomes
        ``projection.sid`` (or the reply's ``result.session.id``) and
        :attr:`ready` is set; else :attr:`error` becomes the reply's
        ``error.message`` (or ``str(error)``, or ``initialize failed``),
        the link closes, the queue is dropped, and :attr:`ready` is set.
      - a turn reply: :attr:`busy` becomes False.

      Then, when the link is open and messages are queued, the oldest one
      is sent as a new ``send_message``.
    """

    def __init__(
        self,
        channel: BridgeChannel,
        sink: Callable[[list[Op]], None],
        *,
        projector: Projector = project,
        exit_projector: ExitProjector = project_bridge_exit,
        clock: Callable[[], int] = now_ms,
    ) -> None:
        """``clock`` gives epoch milliseconds for each projected line."""
        self._channel = channel
        self._sink = sink
        self._projector = projector
        self._exit_projector = exit_projector
        self._clock = clock
        self._projection = create_projection()
        self._lock = threading.RLock()
        self._ready = threading.Event()
        self._sid: str | None = None
        self._error = ""
        self._closed = False
        self._exited = False
        self._started = False
        self._next_id = 1
        self._inflight: int | None = None
        self._archive_id: int | None = None
        self._archive_reply: Rec | None = None
        self._archive_ready = threading.Event()
        self._queue: list[str] = []
        self._approvals: dict[str, object] = {}
        self._questions: dict[str, object] = {}
        self._projection_errors = 0

    @property
    def ready(self) -> threading.Event:
        """Set once ``initialize`` is answered (either way) or the bridge exited."""
        return self._ready

    @property
    def sid(self) -> str | None:
        """The session id, once ``initialize`` answered ok."""
        with self._lock:
            return self._sid

    @property
    def error(self) -> str:
        """Why the link failed to start; ``""`` when it did not fail."""
        with self._lock:
            return self._error

    @property
    def busy(self) -> bool:
        """A request (``initialize`` or a turn) awaits its reply."""
        with self._lock:
            return self._inflight is not None

    @property
    def queued(self) -> int:
        """Messages waiting for the running turn to end."""
        with self._lock:
            return len(self._queue)

    @property
    def closed(self) -> bool:
        """The bridge exited, a write failed, or ``initialize`` failed."""
        with self._lock:
            return self._closed

    def _emit(self, ops: list[Op]) -> None:
        """Hand ``ops`` to ``sink`` in one call; nothing when empty."""
        if ops:
            self._sink(list(ops))

    def _project(self, direction: Literal["in", "out"], line: Rec) -> None:
        """Project one line; a projector error is counted, not raised."""
        entry = WireEntry(at=self._clock(), dir=direction, line=line)
        try:
            ops = self._projector(self._projection, entry)
        except Exception:  # noqa: BLE001 - a bad line must not stop the link
            self._projection_errors += 1
            return
        self._emit(ops)

    def _write(self, line: Rec) -> bool:
        """Project ``line`` as input, then write it; False (and closed) on failure."""
        self._project("in", line)
        try:
            self._channel.write_line(wire.encode(line))
        except (OSError, ValueError):
            self._closed = True
            return False
        return True

    def _request(self, method: str, params: Rec) -> bool:
        """Write the next request and mark it in flight; False when the write fails."""
        request_id = self._next_id
        self._next_id += 1
        self._inflight = request_id
        if self._write(wire.request_line(request_id, method, params)):
            return True
        self._inflight = None
        return False

    def _track_asks(self, line: Rec) -> None:
        """Remember an approval or a question the bridge opened."""
        approval = _asked_id(line, "approval_request")
        if approval is not None:
            self._approvals[approval[0]] = approval[1]
        question = _asked_id(line, "ask_user_request")
        if question is not None:
            self._questions[question[0]] = question[1]

    def _is_inflight_reply(self, line: Rec) -> bool:
        """The line is the reply to the request in flight (a bool id is not a number)."""
        reply_id = line.get("id")
        if self._inflight is None or isinstance(reply_id, bool):
            return False
        return isinstance(reply_id, int | float) and reply_id == self._inflight

    def _is_archive_reply(self, line: Rec) -> bool:
        """Whether ``line`` answers the archive request, not a turn."""
        reply_id = line.get("id")
        if self._archive_id is None or isinstance(reply_id, bool):
            return False
        return isinstance(reply_id, int | float) and reply_id == self._archive_id

    def _end_archive(self, line: Rec) -> None:
        """Wake the archive caller with the complete bridge reply."""
        self._archive_reply = line
        self._archive_ready.set()

    def _end_request(self, line: Rec) -> None:
        """The in-flight request was answered; send the oldest queued message."""
        was_init = self._inflight == _INIT_ID
        self._inflight = None
        if was_init:
            self._init_reply(line)
        if not self._closed and self._queue:
            self._request("send_message", {"text": self._queue.pop(0)})

    def _init_reply(self, line: Rec) -> None:
        """Record the ``initialize`` reply: the sid, or the failure."""
        if line.get("ok") is True:
            session_id = text(rec(rec(line.get("result")).get("session")).get("id"))
            self._sid = self._projection.sid or session_id or None
        else:
            self._error = _init_error(line)
            self._closed = True
            self._queue.clear()
        self._ready.set()

    def start(self, params: Rec) -> None:
        """Write ``initialize`` (id 1) with ``params``; the link is busy
        until its reply. Calling it twice raises ``RuntimeError``."""
        with self._lock:
            if self._started:
                raise RuntimeError("bridge link already started")
            self._started = True
            self._request("initialize", params)

    def on_line(self, raw: object) -> None:
        """One bridge output line (str, bytes or dict). Never raises: a
        projector error is counted in ``projection_errors`` and the line's
        bookkeeping still runs."""
        line = wire.decode_line(raw)
        if line is None or "view_op" in line:
            return
        with self._lock:
            self._project("out", line)
            self._track_asks(line)
            if self._is_archive_reply(line):
                self._end_archive(line)
            elif self._is_inflight_reply(line):
                self._end_request(line)

    @property
    def projection_errors(self) -> int:
        """Lines whose projection raised."""
        with self._lock:
            return self._projection_errors

    def send_text(self, text: str) -> str:
        """A user message. ``text`` is stripped; empty raises ``ValueError``.

        ``"closed"`` when the link is closed; ``"queued"`` when a request is
        in flight (the message waits, oldest first); else writes
        ``{"id", "method": "send_message", "params": {"text": text}}`` and
        returns ``"sent"`` (``"closed"`` when that write fails).
        """
        body = text.strip()
        if not body:
            raise ValueError("empty message")
        with self._lock:
            if self._closed:
                return "closed"
            if self._inflight is not None:
                self._queue.append(body)
                return "queued"
            return "sent" if self._request("send_message", {"text": body}) else "closed"

    def archive(self, session_id: str | None = None, timeout: float = ARCHIVE_TIMEOUT_S) -> Rec:
        """Archive a session and return the bridge's acknowledged result.

        ``session_id`` defaults to the id learned by ``initialize``. A
        successful write is not an acknowledgement. Only an ``ok`` reply
        whose result explicitly says ``archived`` is true succeeds; errors,
        negative results, a closed bridge and timeouts raise ``HubError``.
        """
        sid = self.sid if session_id is None else session_id
        if not sid:
            raise HubError(409, "session_closed", "session id is not initialized")
        with self._lock:
            if self._closed or self._archive_id is not None:
                raise HubError(409, "session_closed", "session cannot be archived")
            self._archive_reply = None
            self._archive_ready.clear()
            request_id = self._next_id
            self._next_id += 1
            self._archive_id = request_id
            written = self._write(
                wire.request_line(request_id, "session.archive", {"session_id": sid})
            )
            if not written:
                self._archive_id = None
                raise HubError(503, "bridge_unavailable", "cannot write session.archive")
        if not self._archive_ready.wait(timeout):
            with self._lock:
                self._archive_id = None
            raise HubError(504, "archive_timeout", "session.archive was not acknowledged")
        with self._lock:
            line = self._archive_reply
            self._archive_id = None
            self._archive_reply = None
        return self._archive_result(line)

    @staticmethod
    def _archive_result(line: Rec | None) -> Rec:
        """Accept only an acknowledged, explicitly positive archive result."""
        if line is None or line.get("ok") is not True:
            raise HubError(502, "archive_failed", _archive_error(line or {}))
        result = rec(line.get("result"))
        if result.get("archived") is not True:
            raise HubError(502, "archive_failed", "bridge did not archive the session")
        return dict(result)

    def clear_queue(self) -> int:
        """Drop the queued messages; how many were dropped."""
        with self._lock:
            dropped = len(self._queue)
            self._queue.clear()
            return dropped

    def answer_approval(self, approval_id: str, decision: str) -> bool:
        """Write ``{"approval_response": {"id": <kept id>, "decision"}}``.

        False (nothing written) when the link is closed, ``decision`` is not
        one of ``APPROVAL_DECISIONS``, or approval ``approval_id`` is not
        open. The approval is no longer open afterwards. False when the
        write fails.
        """
        with self._lock:
            if self._closed or decision not in APPROVAL_DECISIONS:
                return False
            if approval_id not in self._approvals:
                return False
            original = self._approvals.pop(approval_id)
            return self._write(wire.approval_response_line(original, decision))

    def answer_question(self, question_id: str, answer: str | None) -> bool:
        """Write ``{"ask_user_response": {"id": <kept id>, "answer"}}``.

        False (nothing written) when the link is closed, ``answer`` is
        neither a ``str`` nor None, or question ``question_id`` is not open.
        The question is no longer open afterwards.
        """
        with self._lock:
            if self._closed or not (answer is None or isinstance(answer, str)):
                return False
            if question_id not in self._questions:
                return False
            original = self._questions.pop(question_id)
            return self._write(wire.ask_user_response_line(original, answer))

    def cancel(self) -> bool:
        """Write ``{"cancel_turn": true}`` when a turn (not ``initialize``)
        is in flight; else False. The turn stays in flight until its reply."""
        with self._lock:
            if self._closed or self._inflight is None or self._inflight == _INIT_ID:
                return False
            return self._write(wire.cancel_turn_line())

    def on_exit(self, code: int | None) -> None:
        """The bridge process ended with ``code``. The first call only:
        the ops of ``exit_projector(projection, clock(), code)`` go to
        ``sink``; the link closes; the queue, open approvals and questions
        are dropped; when ``initialize`` was never answered, :attr:`error`
        becomes ``bridge exited (code <code>)`` (``code None`` prints as
        ``?``); :attr:`ready` is set. Never raises."""
        with self._lock:
            if self._exited:
                return
            self._exited = True
            try:
                ops = self._exit_projector(self._projection, self._clock(), code)
            except Exception:  # noqa: BLE001 - on_exit never raises
                self._projection_errors += 1
                ops = []
            self._emit(ops)
            self._closed = True
            self._inflight = None
            # Preserve an archive reply until its waiter consumes it; the
            # bridge may exit immediately after acknowledging the request.
            self._archive_ready.set()
            self._queue.clear()
            self._approvals.clear()
            self._questions.clear()
            if not self._ready.is_set():
                self._error = f"bridge exited (code {'?' if code is None else code})"
            self._ready.set()
