"""The inventory of the bridge's JSONL wire for the native ``view_op`` emitter.

Every line type either maps to ops or is dropped on purpose, with the
reason. A key is ``family:type``:

* ``event:<type>``     legacy ``{"event": {"type", "message", "data"}}``
* ``envelope:<type>``  control schema ``{"type", "payload"}``
* ``channel:<key>``    a one-way top-level key (``{"team_event": {...}}``)
* ``reply:<method>``   the answer to a request the console sent
* ``request:<method>`` a request the console sent
* ``answer:<key>``     an out-of-band line the console sent

Port of ``packages/r4-console-core/src/project/lines.ts`` (lane UX-V1).
The table must hold the same keys as the TypeScript
``BRIDGE_LINES``, with ``{"ops": ...}`` and ``{"dropped": ...}`` on the same
rows; ``r4/tests/test_bridge_view_ops_lines.py`` checks it.
"""

from __future__ import annotations

from dataclasses import dataclass

from r4.companion.ui.view_ops_state import Rec, WireEntry

Disposition = dict[str, str]
"""``{"ops": "<what it emits>"}`` or ``{"dropped": "<why it emits none>"}``."""

_TASKS_LANE = (
    "a Task row: projected from the store's own rows by the task tree (lane UX-T1, plan UI-D9)"
)
_NOT_SENT = "in the control schema; the JSONL bridge does not send it"
_SHELL2_ONLY = "the TypeScript projection only (shell2 parity, 2026-12-04); none here yet"

PORT_PENDING: frozenset[str] = frozenset(
    {
        "channel:session_inbox",
        "request:session.venue_answer",
        "request:session.venue_decide",
        "reply:slash_aside",
        "reply:session.truncate",
        "reply:session.venue_sync",
        "reply:session.venue_questions",
        "reply:session.venue_approvals",
    }
)
"""``ops`` rows the TypeScript projection handles and this port does not yet
(shell2 parity, 2026-12-04). The emitter test holds the handlers equal to the
``ops`` rows less this set; the set only shrinks."""

BRIDGE_LINES: dict[str, Disposition] = {
    # -- Legacy events (CompanionEventType, plus the bridge's ``turn_opened``)
    "event:turn_opened": {"ops": "turn.open, session.patch"},
    "event:thinking": {"ops": "block.add / block.patch (context), block.add (notice)"},
    "event:tool_selection": {"ops": "block.add / block.patch (context)"},
    "event:response_start": {
        "ops": "none: it marks the round, so a later response_done is not printed twice"
    },
    "event:response_chunk": {"ops": "block.add / block.patch (text)"},
    "event:response_done": {
        "ops": "block.add (text, only when the round streamed none), block.close"
    },
    "event:reasoning_delta": {
        "ops": "block.add / block.patch (thinking); seen in a sub-agent log only"
    },
    "event:reasoning_done": {"ops": "block.close (thinking); seen in a sub-agent log only"},
    "event:tool_call": {"ops": "block.add (tool) or block.patch (primary argument)"},
    "event:tool_result": {
        "ops": "block.close ok / failed / stopped, artifact.add (a written file)"
    },
    "event:tool_blocked": {"ops": "block.close blocked"},
    "event:tools_disabled": {"ops": "block.add (notice)"},
    "event:context_compact": {"ops": "block.add (notice)"},
    "event:agent_spawn": {"ops": "task.upsert, block.add (task)"},
    "event:agent_result": {"ops": "task.upsert, block.close (task)"},
    "event:error": {
        "ops": "block.add (error); none for the executor's echo of a failed tool_result"
    },
    # -- Control envelopes (control_schema._EVENT_TYPES)
    "envelope:thinking_delta": {"ops": "block.add / block.patch (thinking)"},
    "envelope:thinking_done": {"ops": "block.close (thinking)"},
    "envelope:tool_call_start": {"ops": "block.add (tool)"},
    "envelope:cost": {"ops": "session.patch (ctxPct, model); the turn's usage at turn.close"},
    "envelope:approval_request": {
        "ops": "none by itself: its arguments become the preview of the ask.open that follows"
    },
    "envelope:tool_call_end": {
        "dropped": "built from the legacy end line that follows; it cannot tell blocked from failed"
    },
    "envelope:tool_selection": {
        "dropped": "the same record as the legacy tool_selection, which always goes out"
    },
    "envelope:approval_decision": {
        "dropped": f"{_NOT_SENT}; the console's own approval_response resolves the Ask"
    },
    "envelope:mode_change": {"dropped": f"{_NOT_SENT}; the mode comes from state replies"},
    "envelope:budget_state": {
        "dropped": f"{_NOT_SENT}; the cost envelope carries the context numbers"
    },
    "envelope:session_state": {"dropped": f"{_NOT_SENT}; state replies carry the session"},
    "envelope:turn_progress": {"dropped": f"{_NOT_SENT}; the live line counts blocks"},
    # -- One-way channels
    "channel:approval_request": {"ops": "ask.open, block.patch (tool waiting), session.patch"},
    "channel:ask_user_request": {"ops": "block.add (ask), ask.open, session.patch"},
    "channel:turn_stopped": {
        "ops": "ask.resolve (expired), turn.close stopped, session.patch; none for the repeat"
    },
    "channel:session_title": {"ops": "session.patch (title)"},
    "channel:team_event": {"dropped": _TASKS_LANE},
    "channel:project_job_event": {"dropped": _TASKS_LANE},
    "channel:worktree_event": {"dropped": "UI state of the worktree picker, not conversation"},
    "channel:search_server_event": {
        "dropped": "connection health: a footer exception and /status, not a block"
    },
    "channel:job_notification": {"dropped": "TUI v3 owning-tab status notice, not conversation"},
    "channel:session_inbox": {"ops": f"a Thread note for this session's own inbox: {_SHELL2_ONLY}"},
    # -- What the console sent
    "request:send_message": {
        "ops": "none by itself: its text is the user line of the turn.open that follows"
    },
    "request:confirm_plan": {"ops": "none by itself: starts a turn"},
    "request:dispatch_slash_command": {
        "ops": "none by itself: its command is the user line if a turn follows"
    },
    "request:session.venue_answer": {"ops": f"ask.resolve (a remote question): {_SHELL2_ONLY}"},
    "request:session.venue_decide": {"ops": f"ask.resolve (a remote approval): {_SHELL2_ONLY}"},
    "request:*": {"dropped": "remembered by id only, to name its reply"},
    "answer:approval_response": {"ops": "ask.resolve, block.patch (tool running), session.patch"},
    "answer:ask_user_response": {"ops": "ask.resolve, block.close (ask), session.patch"},
    "answer:cancel_turn": {
        "dropped": "the bridge answers with turn_stopped, which closes the turn"
    },
    # -- Replies
    "reply:initialize": {"ops": "session.snapshot"},
    "reply:load_session": {"ops": "session.snapshot"},
    "reply:send_message": {
        "ops": (
            "artifact.add + block.add (citations), block.add (error), "
            "turn.close with usage, session.patch"
        )
    },
    "reply:confirm_plan": {"ops": "as send_message"},
    "reply:dispatch_slash_command": {
        "ops": "as send_message when the command ran a turn; session.snapshot when it cleared"
    },
    "reply:slash_aside": {
        "ops": f"session.patch or session.snapshot, never a turn: {_SHELL2_ONLY}"
    },
    "reply:inspect_subagent": {
        "ops": "task.upsert, turn.open / turn.close with taskId, the child's blocks"
    },
    "reply:session.truncate": {"ops": f"session.snapshot of the cut session: {_SHELL2_ONLY}"},
    "reply:session.venue_sync": {"ops": f"blocks of a watched remote turn: {_SHELL2_ONLY}"},
    "reply:session.venue_questions": {"ops": f"ask.open / ask.resolve: {_SHELL2_ONLY}"},
    "reply:session.venue_approvals": {"ops": f"ask.open / ask.resolve: {_SHELL2_ONLY}"},
    "reply:*": {
        "ops": "session.patch (title, model, mode) when the result carries this session; else none"
    },
}

TURN_METHODS: tuple[str, ...] = ("send_message", "confirm_plan", "dispatch_slash_command")

_CHANNELS = tuple(key.split(":", 1)[1] for key in BRIDGE_LINES if key.startswith("channel:"))
_ANSWERS = ("approval_response", "ask_user_response", "cancel_turn")


@dataclass
class LineKind:
    """Which line this is. ``body`` is the part of the line a handler reads.

    ``family`` is one of ``event``, ``envelope``, ``channel``, ``reply``,
    ``request``, ``answer``, ``unknown``.
    """

    family: str
    type: str
    body: Rec


def _first_key(line: Rec) -> str:
    return next(iter(line), "")


def _present(value: object) -> bool:
    """A channel key counts when its value is an object or a list (even an
    empty one) or any other truthy value."""
    return isinstance(value, (dict, list)) or bool(value)


def _out_kind(line: Rec) -> LineKind:
    event = line.get("event")
    if isinstance(event, dict):
        return LineKind("event", str(event.get("type")), event)
    channel = next((key for key in _CHANNELS if _present(line.get(key))), None)
    if channel is not None:
        body = line[channel]
        return LineKind("channel", channel, body if isinstance(body, dict) else {})
    payload = line.get("payload")
    if isinstance(line.get("type"), str) and isinstance(payload, dict):
        return LineKind("envelope", line["type"], payload)
    if "id" in line:
        return LineKind("reply", "", line)
    return LineKind("unknown", _first_key(line), line)


def _in_kind(line: Rec) -> LineKind:
    method = line.get("method")
    if isinstance(method, str):
        return LineKind("request", method, line)
    answer = next((key for key in _ANSWERS if key in line), None)
    if answer is not None:
        body = line[answer]
        return LineKind("answer", answer, body if isinstance(body, dict) else {})
    return LineKind("unknown", _first_key(line), line)


def line_kind(entry: WireEntry) -> LineKind:
    """Which line this is. A reply's ``type`` is ``""`` here: ``project()``
    fills it in, because it knows the request the reply answers."""
    return _in_kind(entry.line) if entry.dir == "in" else _out_kind(entry.line)


def disposition_of(family: str, type_name: str) -> Disposition | None:
    """The table row of a line kind; ``request:*`` and ``reply:*`` cover the
    methods the table does not name. None: a type nobody listed."""
    row = BRIDGE_LINES.get(f"{family}:{type_name}")
    return row if row is not None else BRIDGE_LINES.get(f"{family}:*")
