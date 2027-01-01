"""The legacy event table of the native ``view_op`` emitter (dispatch only).

One small handler per legacy event type (``{"event": {"type", "message",
"data"}}``). The same table reads the session's wire and a sub-agent's
event log, whose rows are these events stored (``view_ops_subagent``).

Port of ``packages/r4-console-core/src/project/events.ts`` (lane UX-V1).
The handlers of other modules are called through the module (``tools.
tool_start``), so a test can put a recorder in their place.
"""

from __future__ import annotations

from collections.abc import Callable

from r4.companion.ui import view_ops_agents as agents
from r4.companion.ui import view_ops_replies as replies
from r4.companion.ui import view_ops_tools as tools
from r4.companion.ui.view_ops_closing import start_round
from r4.companion.ui.view_ops_errors import classify_error
from r4.companion.ui.view_ops_state import Projection, Rec, Thread, count, first_line, text
from r4.companion.ui.view_ops_turn import (
    add_error,
    add_notice,
    append_text,
    append_thinking,
    end_text,
    end_thinking,
    set_context,
)

EventHandler = Callable[[Projection, Thread, int, Rec, str], None]
"""``handler(p, thread, at, data, message)``."""


def _plural(n: float, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def is_executor_echo(message: str) -> bool:
    """An executor error is two lines: an ``error`` event with no call id,
    then the ``tool_result`` that carries the same text. The first is the echo."""
    return message.startswith("Error executing ")


def _thinking(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    """``thinking`` is surfaced for two kinds only: the retrieval line and
    the model-scale notice."""
    if data.get("kind") == "context_pack":
        set_context(p, thread, at, {"passages": _plural(count(data.get("n")), "passage")}, "")
    elif data.get("kind") == "model_scale":
        add_notice(p, thread, at, first_line(message))


def _skills_part(data: Rec) -> str:
    selected = data.get("selected_skills")
    skills = (
        [name for name in selected if isinstance(name, str)] if isinstance(selected, list) else []
    )
    return f"skills {', '.join(skills)}" if skills else ""


def _tool_selection(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    """One record per model call; the context line changes only when the
    numbers do."""
    callable_value = data.get("callable_tools")
    wire_value = data.get("wire_tools")
    callable_tools = (
        count(callable_value) if callable_value is not None else count(data.get("candidate_tools"))
    )
    wire_tools = count(wire_value) if wire_value is not None else count(data.get("available_tools"))
    parts = {"skills": _skills_part(data), "tools": f"{callable_tools}/{wire_tools} tools"}
    set_context(p, thread, at, parts, message)


def _turn_opened(p: Projection, thread: Thread, at: int, data: Rec, _message: str) -> None:
    if thread is p.main:
        replies.turn_opened(p, at, data)


def _response_start(_p: Projection, thread: Thread, at: int, _data: Rec, _message: str) -> None:
    """A model round begins: one more entry of the turn's ``rounds``."""
    thread.streamed = False
    start_round(thread, at)


def _response_chunk(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    if message == "":
        return
    thread.streamed = True
    append_text(p, thread, at, message)


def _response_done(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    """A round's closing text. The bridge forwards it only when the round
    streamed nothing; an event log stores it after the chunks too."""
    if not thread.streamed:
        append_text(p, thread, at, message)
    end_text(p, thread, at)


def _reasoning_delta(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    append_thinking(p, thread, at, message)


def _reasoning_done(p: Projection, thread: Thread, at: int, _data: Rec, _message: str) -> None:
    end_thinking(p, thread, at)


def _tool_call(p: Projection, thread: Thread, at: int, data: Rec, _message: str) -> None:
    primary = tools.primary_arg_of(data.get("arguments"))
    args = tools.args_text_of(data.get("arguments"))
    call_id = text(data.get("tool_call_id"))
    name = text(data.get("name"))
    tools.tool_start(p, thread, at, call_id, name, primary, args)
    tools.todo_call(p, thread, at, call_id, name, data.get("arguments"))


def _tool_result(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    tools.tool_result(p, thread, at, data, message)


def _tool_blocked(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    tools.tool_blocked(p, thread, at, data, message)


def _tools_disabled(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    add_notice(p, thread, at, first_line(message))


def _context_compact(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    add_notice(p, thread, at, first_line(message) or "context compacted")


def _agent_spawn(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    agents.agent_spawn(p, thread, at, data, message)


def _agent_result(p: Projection, _thread: Thread, at: int, data: Rec, message: str) -> None:
    agents.agent_result(p, at, data, message)


def _error(p: Projection, thread: Thread, at: int, _data: Rec, message: str) -> None:
    """The executor's error line repeats in the ``tool_result`` that
    follows; any other error is a row of its own."""
    if is_executor_echo(message):
        return
    add_error(p, thread, at, classify_error({"message": message}), first_line(message))


EVENT_HANDLERS: dict[str, EventHandler] = {
    "turn_opened": _turn_opened,
    "thinking": _thinking,
    "tool_selection": _tool_selection,
    "response_start": _response_start,
    "response_chunk": _response_chunk,
    "response_done": _response_done,
    "reasoning_delta": _reasoning_delta,
    "reasoning_done": _reasoning_done,
    "tool_call": _tool_call,
    "tool_result": _tool_result,
    "tool_blocked": _tool_blocked,
    "tools_disabled": _tools_disabled,
    "context_compact": _context_compact,
    "agent_spawn": _agent_spawn,
    "agent_result": _agent_result,
    "error": _error,
}
