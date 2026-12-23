"""The seam of the native ``view_op`` emitter (lane UX-V1, 2026-11-26).

What the projection remembers between two bridge lines, the value readers
and the op writers every ``view_ops_*`` module builds on. It is the Python
port of ``packages/r4-console-core/src/project/state.ts``; the TypeScript
``project()`` is the reference behaviour until every venue emits natively
(plan section 3.4), and ``r4/tests/test_bridge_view_ops_contract.py`` holds
the two equal on the recorded bridge streams.

Module map (one TypeScript file each, same function names in snake_case):

==========================  =================================================
``view_ops_state``          this file: state, readers, ``emit``
``view_ops_turn``           turns, text, thinking, context, notice, error
``view_ops_errors``         ``classify_error``, ``retry_after_of``
``view_ops_lines``          the wire inventory, ``line_kind``
``view_ops_tools``          tool call and result pairing
``view_ops_asks``           approvals and questions
``view_ops_session``        ``session.snapshot`` from a state reply
``view_ops_replies``        turn start and end, usage, the cost envelope
``view_ops_agents``         ``agent_spawn`` and ``agent_result``
``view_ops_subagent``       a sub-agent's event log
``view_ops_events``         the legacy event table (dispatch only)
``view_ops``                ``project()``, the emitter and the bridge mount
==========================  =================================================

Rules that hold in every module:

* A projection is changed in place; a function returns nothing unless its
  doc says so. Ops are appended to ``Projection.out`` by :func:`emit` only.
* Wire values are never trusted: read them with :func:`rec`, :func:`text`,
  :func:`count` and :func:`wire_id`. Nothing raises on wire input.
* An op is a plain ``dict`` with the wire's own key names (``turnId``,
  ``primaryArg``): it is the JSON the bridge writes. The contract is
  ``contracts/view/v1/view.schema.json``.
* Times (``at``) are whole epoch milliseconds, given by the caller.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

Rec = dict[str, Any]
"""A JSON object off the wire."""

Op = dict[str, Any]
"""One view op: ``{"v": 1, "sid", "seq", "at", "op", ...}``."""

MAIN_KEY = "turn-"
"""Prefix of the session's own turn ids when the wire names none."""


@dataclass
class WireEntry:
    """One line of the bridge's JSONL wire with its direction and its time.

    ``dir`` is ``"out"`` for a line the bridge wrote and ``"in"`` for a line
    the console sent. ``at`` is epoch milliseconds.
    """

    at: int
    dir: Literal["in", "out"]
    line: Rec


@dataclass
class OpenTool:
    """A tool call that has no result yet.

    ``block_id`` is empty while the call has no block. ``shown`` is False
    for a call another block stands for (a spawn, a question): its tool
    block is added only if the call fails.
    """

    block_id: str
    call_id: str
    name: str
    primary_arg: str
    shown: bool
    #: The arguments as display text (``args_text_of``); ``""`` when none
    #: was announced.
    args: str = ""


@dataclass
class UsageTrack:
    base_tokens: float
    base_cost: float
    tokens: float = 0
    cost: float = 0
    priced: bool = False


@dataclass
class Thread:
    """One stream of turns: the session's own, or one sub-agent's event log.

    ``key`` is the prefix of the turn ids the thread makes up when the wire
    names none. ``task_id`` is set (non-empty) for a sub-agent's thread: its
    turns carry ``Turn.taskId``. ``streamed``: the current round streamed
    text (a later ``response_done`` repeats it). ``spoke``: the current turn
    has a text block.
    """

    key: str
    task_id: str = ""
    turn_no: int = 0
    turn_id: str | None = None
    next_block: int = 0
    text_id: str | None = None
    thinking_id: str | None = None
    context_id: str | None = None
    context_parts: dict[str, str] = field(default_factory=dict)
    context_summary: str = ""
    streamed: bool = False
    spoke: bool = False
    tools: list[OpenTool] = field(default_factory=list)
    usage: UsageTrack | None = None


@dataclass
class PendingRequest:
    method: str
    params: Rec


@dataclass
class TaskTrack:
    block_id: str | None
    started_at: int


@dataclass
class AskTrack:
    """``own``: the block is an ``ask`` block (closed by the answer), not a
    tool block."""

    block_id: str | None
    own: bool


@dataclass
class ChildLog:
    """``task`` is the sub-agent's task text: the user line of its first turn."""

    thread: Thread
    last_event_id: float = 0
    task: str = ""


@dataclass
class SentSession:
    """The session fields the projection keeps current, as last sent.

    The attribute names are the wire keys of ``session.patch``.
    """

    title: str = ""
    model: str = ""
    mode: str = "chat"
    ctxPct: float = 0  # noqa: N815 - the wire's own key
    state: str = "idle"


@dataclass
class Projection:
    """What ``project()`` remembers. One Projection follows one bridge process.

    * ``sid``: the bridge session the ops belong to; None before
      ``initialize`` answers. ``seq``: the last ``seq`` emitted for ``sid``.
    * ``seq_by_sid``: the last ``seq`` of every session this bridge has
      spoken for.
    * ``out``: the ops of the line being projected.
    * ``pending``: requests by wire id, so a reply can be named.
    * ``pending_user``: the user line of the turn request that has no turn yet.
    * ``stopped``: ``turn_stopped`` closed the turn; its reply is still to come.
    * ``failed``: the last turn failed (the session shows ``error``).
    * ``task_of_child``: child session id -> the Task (agent id) it belongs to.
    * ``asks``: the open Asks by ask id, in the order they opened.
    * ``approval_args``: approval request id -> the arguments of its envelope.
    * ``usage_base``: ``{"tokIn", "tokOut"}`` of the last state reply.
    * ``unknown``: lines the inventory does not list, by ``family:type``.
    """

    sid: str | None = None
    seq: int = 0
    seq_by_sid: dict[str, int] = field(default_factory=dict)
    out: list[Op] = field(default_factory=list)
    pending: dict[str, PendingRequest] = field(default_factory=dict)
    pending_user: str | None = None
    stopped: bool = False
    failed: bool = False
    main: Thread = field(default_factory=lambda: Thread(MAIN_KEY))
    children: dict[str, ChildLog] = field(default_factory=dict)
    task_of_child: dict[str, str] = field(default_factory=dict)
    tasks: dict[str, TaskTrack] = field(default_factory=dict)
    asks: dict[str, AskTrack] = field(default_factory=dict)
    approval_args: dict[str, Rec] = field(default_factory=dict)
    sent: SentSession = field(default_factory=SentSession)
    usage_base: dict[str, float] | None = None
    unknown: dict[str, int] = field(default_factory=dict)


def create_projection() -> Projection:
    return Projection()


# -- Reading wire values -----------------------------------------------------


def rec(value: object) -> Rec:
    """``value`` when it is a JSON object, else ``{}``."""
    return value if isinstance(value, dict) else {}


def text(value: object) -> str:
    """``value`` when it is a string, else ``""``."""
    return value if isinstance(value, str) else ""


def is_number(value: object) -> bool:
    """A finite JSON number. ``True`` and ``False`` are not numbers."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value)


def count(value: object) -> float:
    """``value`` when it is a finite number (an ``int`` stays an ``int``), else 0."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return value if math.isfinite(value) else 0


def wire_id(value: object) -> str:
    """A wire id (a string or a number) as a string; ``""`` when it is neither.

    ``7`` and ``7.0`` both give ``"7"``; ``True`` gives ``""``.
    """
    if not is_number(value):
        return text(value)
    number = count(value)
    return str(int(number)) if float(number).is_integer() else str(number)


def first_line(value: str) -> str:
    """The text before the first ``"\\n"``, stripped."""
    return value.split("\n")[0].strip()


def records(value: object) -> list[Rec]:
    """The JSON objects of a list; ``[]`` when ``value`` is not a list."""
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


# -- JavaScript value semantics ----------------------------------------------
#
# Where the TypeScript projection prints or walks a wire value, JS rules
# decide the text: a string's length counts UTF-16 units, an object's keys
# come array indexes first, and JSON.stringify prints numbers its own way.
# These helpers give the same text (UX-V1 review, 2026-11-27).

_MAX_ARRAY_INDEX = 2**32 - 2
_SAFE_INTEGER = 2**53
_SURROGATE = re.compile("[\ud800-\udfff]")


def js_length(value: str) -> int:
    """``value.length`` in JS: UTF-16 code units (an emoji counts 2)."""
    return len(value.encode("utf-16-le", "surrogatepass")) // 2


def _is_array_index(key: str) -> bool:
    if not (key.isascii() and key.isdigit()) or (len(key) > 1 and key[0] == "0"):
        return False
    return int(key) <= _MAX_ARRAY_INDEX


def js_keys(obj: Rec) -> list[str]:
    """The keys of a JSON object in JS order: array-index keys (``"0"``,
    ``"12"``) ascending first, then the others as inserted."""
    indexes = sorted((key for key in obj if _is_array_index(key)), key=int)
    return [*indexes, *(key for key in obj if not _is_array_index(key))]


def _place_point(digits: str, n: int) -> str:
    """ECMAScript Number::toString for the value ``0.<digits> * 10**n``."""
    k = len(digits)
    if k <= n <= 21:
        return digits + "0" * (n - k)
    if 0 < n <= 21:
        return f"{digits[:n]}.{digits[n:]}"
    if -6 < n <= 0:
        return "0." + "0" * -n + digits
    mantissa = digits[0] + (f".{digits[1:]}" if k > 1 else "")
    return f"{mantissa}e{'+' if n > 1 else '-'}{abs(n - 1)}"


def js_number(value: float) -> str:
    """A number as JSON.stringify prints it: ``30.0`` -> ``30``, ``1e-06``
    -> ``0.000001``, ``1e16`` -> ``10000000000000000``; ``null`` when it
    is not finite."""
    if not math.isfinite(value):
        return "null"
    if value == 0:
        return "0"
    parts = Decimal(repr(abs(value))).normalize().as_tuple()
    digits = "".join(str(digit) for digit in parts.digits)
    sign = "-" if value < 0 else ""
    return sign + _place_point(digits, int(parts.exponent) + len(digits))


def _js_scalar(value: object) -> str:
    if isinstance(value, bool) or value is None:
        return json.dumps(value)
    if isinstance(value, int):
        return str(value) if abs(value) <= _SAFE_INTEGER else js_number(_as_float(value))
    if isinstance(value, float):
        return js_number(value)
    text_value = json.dumps(value if isinstance(value, str) else "", ensure_ascii=False)
    return _SURROGATE.sub(lambda match: f"\\u{ord(match.group()):04x}", text_value)


def _as_float(value: int) -> float:
    """An integer as JS reads it; one too large for a double is infinite."""
    try:
        return float(value)
    except OverflowError:
        return math.inf


def js_json(value: object) -> str:
    """``JSON.stringify(value)`` of a decoded JSON value: compact, keys in
    JS order, numbers printed as JS prints them."""
    if isinstance(value, dict):
        members = (f"{_js_scalar(key)}:{js_json(value[key])}" for key in js_keys(value))
        return "{" + ",".join(members) + "}"
    if isinstance(value, list):
        return "[" + ",".join(js_json(item) for item in value) + "]"
    return _js_scalar(value)


# -- Writing ops -------------------------------------------------------------


def emit(p: Projection, at: int, op: str, fields: Rec) -> None:
    """Append one op for the session; nothing before the session is known.

    The op is ``{"v": 1, "sid", "seq", "at", "op", **fields}`` and ``seq``
    counts up by one.
    """
    if p.sid is None:
        return
    p.seq += 1
    p.out.append({"v": 1, "sid": p.sid, "seq": p.seq, "at": at, "op": op, **fields})


def patch_session(p: Projection, at: int, fields: Rec) -> None:
    """``session.patch`` with the fields that differ from what was last sent.

    ``fields`` uses the keys of :class:`SentSession`. A ``None`` value and a
    value equal to the one last sent are left out; when nothing is left no
    op is emitted. ``p.sent`` is updated.
    """
    changed = {
        key: value
        for key, value in fields.items()
        if value is not None and getattr(p.sent, key) != value
    }
    if not changed:
        return
    for key, value in changed.items():
        setattr(p.sent, key, value)
    emit(p, at, "session.patch", {"patch": changed})


def run_state(p: Projection) -> str:
    if p.asks:
        return "needs_you"
    if p.main.turn_id is not None:
        return "working"
    return "error" if p.failed else "idle"


def sync_run_state(p: Projection, at: int) -> None:
    """Derive the session's run state from the open turn and the open Asks:
    ``needs_you`` when an Ask is open, else ``working`` when the session's
    turn is open, else ``error`` when the last turn failed, else ``idle``."""
    patch_session(p, at, {"state": run_state(p)})


def block_id(thread: Thread, part: str = "b") -> str:
    """The next block id of the thread's open turn: ``<turnId>:<part><n>``,
    ``n`` counting from 1 per turn over every part."""
    thread.next_block += 1
    return f"{thread.turn_id}:{part}{thread.next_block}"


# -- Open tool calls ---------------------------------------------------------


def find_tool(thread: Thread, call_id: str, name: str) -> int:
    """Index in ``thread.tools`` of the open call with that call id; with an
    empty call id, of the oldest open call of that tool name. -1 when none."""
    for index, tool in enumerate(thread.tools):
        if (tool.call_id == call_id) if call_id else (tool.name == name):
            return index
    return -1


def newest_tool_named(thread: Thread, name: str) -> OpenTool | None:
    """The newest open call of that tool name that has a block (``shown``)."""
    for tool in reversed(thread.tools):
        if tool.name == name and tool.shown:
            return tool
    return None


# -- Session fields of a state reply -----------------------------------------

_MODES = ("chat", "plan", "autopilot")


def session_fields(session: Rec) -> Rec:
    """``{"title", "model", "mode"}`` of a bridge session read-model: ``name``,
    ``model`` and ``interaction_mode`` (``chat`` when it is not a known mode)."""
    mode = text(session.get("interaction_mode"))
    return {
        "title": text(session.get("name")),
        "model": text(session.get("model")),
        "mode": mode if mode in _MODES else "chat",
    }


def patch_from_reply(p: Projection, at: int, result: Rec) -> None:
    """A reply that carries this session's read-model keeps title, model and
    mode current. The read-model is ``result["session"]`` when that is an
    object, else ``result["state"]["session"]``; another session's is ignored."""
    session = result.get("session")
    state = session if isinstance(session, dict) else rec(rec(result.get("state")).get("session"))
    if p.sid is None or state.get("id") != p.sid:
        return
    patch_session(p, at, session_fields(state))


def usage_summary(result: Rec) -> dict[str, float] | None:
    """``{"tokIn", "tokOut"}`` from ``result["usage"]["summary"]`` (its
    ``prompt_tokens`` and ``completion_tokens``); None when ``prompt_tokens``
    is not a number."""
    summary = rec(rec(result.get("usage")).get("summary"))
    if not is_number(summary.get("prompt_tokens")):
        return None
    return {
        "tokIn": count(summary.get("prompt_tokens")),
        "tokOut": count(summary.get("completion_tokens")),
    }
