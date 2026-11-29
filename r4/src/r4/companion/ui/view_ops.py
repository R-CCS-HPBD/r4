"""Native ``view_op`` emission for the companion bridge (lane UX-V1, 2026-11-26).

The bridge writes ``{"view_op": <op>}`` lines beside its existing lines
(plan section 3.4, phase 2). An op is one document of the console view
contract (``contracts/view/v1/view.schema.json``); the line is described by
``contracts/bridge/v1/lines/view_op.schema.json``.

This module is the Python port of ``project()``
(``packages/r4-console-core/src/project/index.ts``): it reads the bridge's
own wire, both directions, and gives the ops the TypeScript projection
gives for the same lines. ``r4/tests/test_bridge_view_ops_contract.py``
replays the recorded streams through both and requires the same ops.

Three layers, each usable alone:

* :func:`project` — one wire line in, its ops out. Pure but for the
  :class:`~r4.companion.ui.view_ops_state.Projection` it changes in place.
* :class:`ViewOpEmitter` — a Projection behind a lock, a clock and a line
  writer. Never raises into the bridge.
* :func:`emitter_from_env` — the mount's switch. Emission is off unless
  ``R4_BRIDGE_VIEW_OPS=1``, so a console that still runs ``project()``
  itself never sees ops twice.

The seam and the module map are in ``view_ops_state``.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import replace

from r4.companion.ui import view_ops_asks as asks
from r4.companion.ui import view_ops_replies as replies
from r4.companion.ui import view_ops_session as session
from r4.companion.ui import view_ops_subagent as subagent
from r4.companion.ui import view_ops_tools as tools
from r4.companion.ui.view_ops_events import EVENT_HANDLERS
from r4.companion.ui.view_ops_lines import BRIDGE_LINES, LineKind, disposition_of, line_kind
from r4.companion.ui.view_ops_state import (
    Op,
    PendingRequest,
    Projection,
    Rec,
    WireEntry,
    create_projection,
    patch_from_reply,
    patch_session,
    rec,
    text,
    wire_id,
)
from r4.companion.ui.view_ops_turn import append_thinking, bridge_exit, close_turn, end_thinking

__all__ = [
    "BRIDGE_LINES",
    "EVENT_HANDLERS",
    "ENV_FLAG",
    "ViewOpEmitter",
    "WireEntry",
    "create_projection",
    "emitter_from_env",
    "handled_keys",
    "is_mapped",
    "project",
    "project_bridge_exit",
]

ENV_FLAG = "R4_BRIDGE_VIEW_OPS"
"""Set to ``1`` to make the bridge write ``view_op`` lines."""

Handler = Callable[[Projection, int, Rec], None]
"""``handler(p, at, body)``; ``body`` is the part of the line it reads."""


# -- Handlers of this module (thin: each calls one module) -------------------


def _thinking_delta(p: Projection, at: int, payload: Rec) -> None:
    append_thinking(p, p.main, at, text(payload.get("text")))
    if payload.get("partial") is False:
        end_thinking(p, p.main, at)


def _thinking_done(p: Projection, at: int, payload: Rec) -> None:
    end_thinking(p, p.main, at, text(payload.get("summary_hint")))


def _tool_call_start(p: Projection, at: int, payload: Rec) -> None:
    """An envelope without a call id cannot be paired: the legacy line
    carries the call."""
    call_id = text(payload.get("tool_call_id"))
    if call_id:
        summary = text(payload.get("args_summary"))
        tools.tool_start(p, p.main, at, call_id, text(payload.get("name")), summary)


def _approval_envelope(p: Projection, _at: int, payload: Rec) -> None:
    asks.approval_envelope(p, payload)


def _turn_stopped(p: Projection, at: int, _body: Rec) -> None:
    """The bridge writes ``turn_stopped`` twice per user Stop: the repeat
    finds nothing to close and must not forget that the reply still to come
    belongs to the stopped turn."""
    if p.main.turn_id is not None or p.pending_user is not None:
        p.stopped = True
    p.pending_user = None
    close_turn(p, p.main, at, "stopped")


def _session_title(p: Projection, at: int, payload: Rec) -> None:
    if p.sid is not None and payload.get("session_id") == p.sid:
        patch_session(p, at, {"title": text(payload.get("name"))})


def _turn_reply(p: Projection, at: int, line: Rec) -> None:
    if line.get("ok") is True:
        replies.turn_done(p, at, rec(line.get("result")))
    else:
        replies.turn_failed(p, at, rec(line.get("error")))


def _slash_reply(p: Projection, at: int, line: Rec) -> None:
    """A slash command may have run a turn. One that cleared the
    conversation answers the new, empty state: a fresh snapshot."""
    _turn_reply(p, at, line)
    result = rec(line.get("result"))
    if line.get("ok") is True and result.get("cleared") is True:
        session.session_reply(p, at, rec(result.get("state")))


def _ok_only(run: Handler) -> Handler:
    """A reply that failed outside a turn is the caller's to show."""

    def handler(p: Projection, at: int, line: Rec) -> None:
        if line.get("ok") is True:
            run(p, at, rec(line.get("result")))

    return handler


def _session_reply(p: Projection, at: int, result: Rec) -> None:
    session.session_reply(p, at, result)


def _subagent_log(p: Projection, at: int, result: Rec) -> None:
    subagent.subagent_log(p, at, result, EVENT_HANDLERS)


def _turn_requested(p: Projection, _at: int, line: Rec) -> None:
    replies.turn_request(p, rec(line.get("params")))


def _plan_requested(p: Projection, at: int, line: Rec) -> None:
    replies.confirm_plan_request(p, at, rec(line.get("params")))


def _cost(p: Projection, at: int, payload: Rec) -> None:
    replies.cost_envelope(p, at, payload)


def _approval_request(p: Projection, at: int, request: Rec) -> None:
    asks.approval_request(p, at, request)


def _ask_user_request(p: Projection, at: int, request: Rec) -> None:
    asks.ask_user_request(p, at, request)


def _approval_response(p: Projection, at: int, response: Rec) -> None:
    asks.approval_response(p, at, response)


def _ask_user_response(p: Projection, at: int, response: Rec) -> None:
    asks.ask_user_response(p, at, response)


HANDLERS: dict[str, Handler] = {
    "envelope:thinking_delta": _thinking_delta,
    "envelope:thinking_done": _thinking_done,
    "envelope:tool_call_start": _tool_call_start,
    "envelope:cost": _cost,
    "envelope:approval_request": _approval_envelope,
    "channel:approval_request": _approval_request,
    "channel:ask_user_request": _ask_user_request,
    "channel:turn_stopped": _turn_stopped,
    "channel:session_title": _session_title,
    "answer:approval_response": _approval_response,
    "answer:ask_user_response": _ask_user_response,
    "reply:initialize": _ok_only(_session_reply),
    "reply:load_session": _ok_only(_session_reply),
    "reply:send_message": _turn_reply,
    "reply:confirm_plan": _turn_reply,
    "reply:dispatch_slash_command": _slash_reply,
    "reply:inspect_subagent": _ok_only(_subagent_log),
    "reply:*": _ok_only(patch_from_reply),
    "request:send_message": _turn_requested,
    "request:confirm_plan": _plan_requested,
    "request:dispatch_slash_command": _turn_requested,
}


def _event_handler(kind: LineKind) -> Handler | None:
    run = EVENT_HANDLERS.get(kind.type)
    if run is None:
        return None

    def handler(p: Projection, at: int, event: Rec) -> None:
        run(p, p.main, at, rec(event.get("data")), text(event.get("message")))

    return handler


def _handler_of(kind: LineKind) -> Handler | None:
    """The handler of a line kind, or None when the table drops it."""
    if kind.family == "event":
        return _event_handler(kind)
    return HANDLERS.get(f"{kind.family}:{kind.type}") or HANDLERS.get(f"{kind.family}:*")


def _named(p: Projection, kind: LineKind) -> LineKind:
    """Every request is remembered by id, so its reply can be named. A reply
    is named by the request it answers (``?`` when none is known); the
    request is then done."""
    request_id = wire_id(kind.body.get("id"))
    if kind.family == "request" and request_id:
        p.pending[request_id] = PendingRequest(kind.type, rec(kind.body.get("params")))
    if kind.family != "reply":
        return kind
    pending = p.pending.pop(request_id, None)
    return replace(kind, type=pending.method if pending else "?")


def project(projection: Projection, entry: WireEntry) -> list[Op]:
    """Project one bridge line to the ops it means, in order.

    Changes ``projection`` in place; the returned list is
    ``projection.out``, a new list per call. A line of a type the inventory
    does not list emits nothing and is counted in ``projection.unknown``
    under ``family:type``. Feed every line in wire order, both directions.
    """
    projection.out = []
    kind = _named(projection, line_kind(entry))
    listed = disposition_of(kind.family, kind.type)
    if listed is None:
        key = f"{kind.family}:{kind.type}"
        projection.unknown[key] = projection.unknown.get(key, 0) + 1
        return []
    if "ops" in listed:
        handler = _handler_of(kind)
        if handler is not None:
            handler(projection, entry.at, kind.body)
    return projection.out


def project_bridge_exit(projection: Projection, at: int, code: int | None = None) -> list[Op]:
    """The bridge process ended; ``code`` is its exit code when known. A
    bridge cannot write this itself: a host that runs the projection for a
    bridge it watches (``r4 web``) calls it."""
    projection.out = []
    bridge_exit(projection, at, code)
    return projection.out


def is_mapped(family: str, type_name: str) -> bool | None:
    """Whether a line type maps to ops (True), is dropped on purpose (False)
    or is not in the inventory (None)."""
    listed = disposition_of(family, type_name)
    return None if listed is None else "ops" in listed


def handled_keys() -> list[str]:
    """The keys that have a handler: the inventory test holds them equal to
    the table's ``ops`` rows."""
    return sorted([*(f"event:{name}" for name in EVENT_HANDLERS), *HANDLERS])


# -- The emitter --------------------------------------------------------------


def now_ms() -> int:
    """The bridge's clock: whole epoch milliseconds."""
    return int(time.time() * 1000)


def _decode(line: object) -> Rec | None:
    """A wire line as a JSON object: a ``dict`` as it is, a ``str`` decoded;
    None for anything else (broken JSON, a JSON list, a blank line)."""
    if isinstance(line, dict):
        return line
    if not isinstance(line, str):
        return None
    try:
        decoded = json.loads(line)
    except ValueError:
        return None
    return decoded if isinstance(decoded, dict) else None


class ViewOpEmitter:
    """One Projection for one bridge process, safe to call from any thread.

    ``write`` takes one encoded JSON line (no newline) and puts it on the
    wire. ``clock`` gives epoch milliseconds. ``projector`` is
    :func:`project`; a test passes its own.

    :meth:`observe` never raises. A line the projection fails on is counted
    in ``errors``; the ops it made before failing are still written, so
    ``seq`` has no hole. Ops of two lines never interleave: the lock is
    held from the projection of a line to the write of its last op.
    """

    def __init__(
        self,
        write: Callable[[str], None],
        *,
        clock: Callable[[], int] = now_ms,
        projector: Callable[[Projection, WireEntry], list[Op]] = project,
    ) -> None:
        self.projection = create_projection()
        self.errors = 0
        self.written = 0
        self._write = write
        self._clock = clock
        self._projector = projector
        self._lock = threading.Lock()

    def observe(self, direction: str, line: object) -> int:
        """Project one wire line and write its ops; the number written.

        ``direction`` is ``"out"`` for a line the bridge wrote, ``"in"`` for
        a line it read; any other direction is ignored. ``line`` is the
        decoded object or the JSON text. A line that is not a JSON object,
        and a ``view_op`` line itself, are ignored (0).
        """
        decoded = _decode(line)
        if decoded is None or "view_op" in decoded or direction not in ("in", "out"):
            return 0
        with self._lock:
            entry = WireEntry(
                at=self._clock(), dir="in" if direction == "in" else "out", line=decoded
            )
            return self._write_ops(self._project(entry))

    def _project(self, entry: WireEntry) -> list[Op]:
        try:
            return self._projector(self.projection, entry)
        except Exception:  # noqa: BLE001 - UI plumbing never crashes a turn
            self.errors += 1
            return self.projection.out

    def _write_ops(self, ops: list[Op]) -> int:
        done = 0
        for op in ops:
            try:
                self._write(json.dumps({"view_op": op}, default=str))
            except Exception:  # noqa: BLE001 - a closed wire ends the stream, not the turn
                self.errors += 1
                break
            done += 1
        self.written += done
        return done


def emitter_from_env(
    write: Callable[[str], None], environ: Mapping[str, str] | None = None
) -> ViewOpEmitter | None:
    """The emitter of a bridge process, or None when emission is off.

    On only when ``R4_BRIDGE_VIEW_OPS`` is exactly ``1`` (after stripping
    spaces). ``environ`` defaults to ``os.environ``.
    """
    env = os.environ if environ is None else environ
    if env.get(ENV_FLAG, "").strip() != "1":
        return None
    return ViewOpEmitter(write)
