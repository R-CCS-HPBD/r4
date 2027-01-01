"""Tool call and result pairing for the native ``view_op`` emitter.

A call is announced twice: a control envelope (``tool_call_start``: a
one-argument summary, often empty) and then the legacy ``tool_call`` event
(the arguments as a JSON string); both carry ``tool_call_id``. It ends with
a legacy ``tool_result`` or ``tool_blocked``. So: the first announcement
adds the block, the second fills the primary argument, and the legacy end
line closes it. A line without a call id pairs with the oldest open call of
the same tool name.

Port of ``packages/r4-console-core/src/project/tools.ts`` (lane UX-V1,
task v1-01).
"""

from __future__ import annotations

import json

from r4.companion.ui.view_ops_edits import record_edit
from r4.companion.ui.view_ops_lib import is_state_change_tool, is_write_family_tool
from r4.companion.ui.view_ops_state import (
    OpenTool,
    Projection,
    Rec,
    Thread,
    block_id,
    count,
    emit,
    find_tool,
    first_line,
    js_keys,
    js_length,
    rec,
    text,
)
from r4.companion.ui.view_ops_todos import is_todo_tool, parse_todos, set_todos
from r4.companion.ui.view_ops_turn import end_text, end_thinking, ensure_turn

_PRIMARY_KEYS = (
    "command",
    "code",
    "pattern",
    "query",
    "q",
    "url",
    "path",
    "file_path",
    "task",
    "question",
)
#: The arguments text is cut at this many UTF-16 units (``ARGS_MAX`` in
#: ``project/tools.ts``).
ARGS_MAX = 4000
_FIGURE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".webp")
_FAILED_STATUSES = {"error", "failed", "fail"}


def _arguments_of(raw_arguments: object) -> object:
    """The decoded arguments: a JSON string parsed, anything else as is."""
    if not isinstance(raw_arguments, str):
        return raw_arguments
    try:
        return json.loads(raw_arguments)
    except ValueError:
        return {}


def _values_of(args: object) -> list[object]:
    """``Object.values(args)`` for an object (JS key order) or an array."""
    if isinstance(args, dict):
        return [args[key] for key in js_keys(args)]
    return list(args) if isinstance(args, list) else []


def _stands_elsewhere(name: str) -> bool:
    """Calls another block stands for: a spawn is drawn as its task block,
    a question as its ask block, a to-do list as the turn's plan block."""
    return name == "ask_user" or name.endswith("agent_spawn") or is_todo_tool(name)


def _stays_hidden(tool: OpenTool) -> bool:
    """A to-do call stands elsewhere only once its list became the plan
    block (``view_ops_todos``); one whose arguments held no list keeps its
    tool row."""
    return not is_todo_tool(tool.name) or tool.replaced


def _newest_call(thread: Thread, call_id: str, name: str) -> OpenTool | None:
    """The newest open call with that call id; with an empty call id, of
    that tool name."""
    for tool in reversed(thread.tools):
        if (tool.call_id == call_id) if call_id else (tool.name == name):
            return tool
    return None


def todo_call(
    p: Projection, thread: Thread, at: int, call_id: str, name: str, raw_arguments: object
) -> None:
    """The legacy ``tool_call`` of a ``todo_write``: its list is the turn's
    plan block (2026-12-25, parity row G15).

    Nothing for another tool, or when the arguments hold no list
    (``parse_todos``). Else make sure a turn is open, ``set_todos`` with
    the items, and mark the newest open call with that call id (with an
    empty id: of that name) ``replaced``, so its result adds no tool row.
    """
    items = parse_todos(raw_arguments) if is_todo_tool(name) else None
    if not items:
        return
    set_todos(p, thread, at, ensure_turn(p, thread, at), items)
    tool = _newest_call(thread, call_id, name)
    if tool is not None:
        tool.replaced = True


def _add_tool_block(p: Projection, thread: Thread, at: int, tool: OpenTool) -> None:
    turn_id = ensure_turn(p, thread, at)
    tool.block_id = f"{turn_id}:tool:{tool.call_id}" if tool.call_id else block_id(thread, "tool")
    tool.shown = True
    block = {
        "id": tool.block_id,
        "turnId": turn_id,
        "kind": "tool",
        "tool": _tool_fields(tool),
    }
    emit(p, at, "block.add", {"block": block})


def _tool_fields(tool: OpenTool) -> Rec:
    """The ``tool`` field of a block: ``args`` only when there is one."""
    fields: Rec = {"name": tool.name, "primaryArg": tool.primary_arg}
    if tool.args:
        fields["args"] = tool.args
    return fields


def _refill_arg(p: Projection, at: int, tool: OpenTool, primary_arg: str, args: str) -> None:
    """The second announcement of a call: what it adds is patched in."""
    primary_arg = primary_arg or tool.primary_arg
    args = args or tool.args
    if primary_arg == tool.primary_arg and args == tool.args:
        return
    tool.primary_arg = primary_arg
    tool.args = args
    if not tool.shown:
        return
    emit(p, at, "block.patch", {"blockId": tool.block_id, "patch": {"tool": _tool_fields(tool)}})


def _take_tool(p: Projection, thread: Thread, at: int, data: Rec, must_show: bool) -> OpenTool:
    call_id = text(data.get("tool_call_id"))
    name = text(data.get("name"))
    index = find_tool(thread, call_id, name)
    if index >= 0:
        tool = thread.tools.pop(index)
    else:
        tool = OpenTool(block_id="", call_id=call_id, name=name, primary_arg="", shown=False)
    hidden = index >= 0 and not must_show and _stands_elsewhere(name) and _stays_hidden(tool)
    if not tool.shown and not hidden:
        _add_tool_block(p, thread, at, tool)
    return tool


def _strip_prefix(line: str, prefix: str) -> str:
    return line[len(prefix) :].strip() if line.startswith(prefix) else line


def _artifact_kind(path: str) -> str:
    return "figure" if path.lower().endswith(_FIGURE_SUFFIXES) else "file"


def _register_write(p: Projection, thread: Thread, at: int, tool: OpenTool) -> None:
    if not is_write_family_tool(tool.name) or tool.primary_arg == "":
        return
    produced_by: Rec = {"turnId": thread.turn_id}
    if thread.task_id:
        produced_by["taskId"] = thread.task_id
    artifact = {
        "id": f"file:{tool.primary_arg}",
        "kind": _artifact_kind(tool.primary_arg),
        "title": tool.primary_arg,
        "ref": tool.primary_arg,
        "producedBy": produced_by,
    }
    emit(p, at, "artifact.add", {"artifact": artifact})


def _close_ok(p: Projection, thread: Thread, at: int, tool: OpenTool, data: Rec) -> None:
    result = text(data.get("result"))
    tool_fields: Rec = {
        **_tool_fields(tool),
        "resultSize": result_size_of(result, count(data.get("result_chars"))),
    }
    if data.get("result_truncated") is True:
        tool_fields["truncated"] = True
    patch = {"tool": tool_fields, "body": result}
    emit(p, at, "block.close", {"blockId": tool.block_id, "state": "ok", "patch": patch})
    _register_write(p, thread, at, tool)
    # G01 (2026-12-25): the edit and its diff, a row when the turn closes.
    if is_write_family_tool(tool.name):
        record_edit(thread, tool, result)


def _close_failed(p: Projection, at: int, tool: OpenTool, data: Rec, message: str) -> None:
    summary = _strip_prefix(first_line(message), f"Error executing {tool.name}:")
    patch = {"summary": summary, "body": text(data.get("result")), "error": {"kind": "tool"}}
    emit(p, at, "block.close", {"blockId": tool.block_id, "state": "failed", "patch": patch})


def primary_arg_of(raw_arguments: object) -> str:
    """The primary argument of a call, from the ``arguments`` of the legacy
    ``tool_call`` event (a JSON string, or already an object): the first line
    of the first non-empty string among the keys ``command, code, pattern,
    query, q, url, path, file_path, task, question`` (in that order), else of
    the first non-empty string value in JS order (``Object.values``: an
    object's array-index keys first; an array's items). ``""`` when there is
    none or the JSON is broken. A JSON string or number has no value here
    (``Object.values`` of a JS string would give its characters)."""
    args = _arguments_of(raw_arguments)
    named = [rec(args).get(key) for key in _PRIMARY_KEYS]
    for value in [*named, *_values_of(args)]:
        if isinstance(value, str) and value:
            return first_line(value)
    return ""


def _arg_value(value: object) -> str:
    """One argument as text: a string as it is, anything else as compact
    JSON (``JSON.stringify``)."""
    if isinstance(value, str):
        return value
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def _cut_args(full: str) -> str:
    """``full`` cut at ``ARGS_MAX`` UTF-16 units, with what was left out
    named; a cut inside a surrogate pair leaves no half character."""
    length = js_length(full)
    if length <= ARGS_MAX:
        return full
    units = full.encode("utf-16-le", "surrogatepass")[: ARGS_MAX * 2]
    kept = units.decode("utf-16-le", "ignore")
    return f"{kept}\n… {length - js_length(kept)} more chars"


def args_text_of(raw_arguments: object) -> str:
    """The arguments of a call as display text (2026-12-14: an expanded
    tool block shows the call, then the result). One string argument is its
    value (the whole command, the whole code); several are ``key: value``
    lines in JS key order, a value that is not a string as compact JSON.
    Empty and null values are left out. ``""`` when there is none. Port of
    ``argsTextOf`` in ``project/tools.ts``."""
    args = rec(_arguments_of(raw_arguments))
    entries = [(key, args[key]) for key in js_keys(args) if args[key] not in (None, "")]
    if len(entries) == 1 and isinstance(entries[0][1], str):
        return _cut_args(entries[0][1])
    return _cut_args("\n".join(f"{key}: {_arg_value(value)}" for key, value in entries))


def result_size_of(result: str, chars: float) -> str:
    """``40 lines``, or ``9 chars`` for a one-line result. Trailing newlines
    do not count as lines. ``chars`` is the size of the full result when the
    wire names it (``result_chars``); 0 means the JS ``result.length``
    (UTF-16 units: an emoji counts 2). A whole float prints without
    ``.0``, as JS prints it."""
    lines = len(result.rstrip("\n").split("\n"))
    if lines > 1:
        return f"{lines} lines"
    size = chars or js_length(result)
    shown = int(size) if float(size).is_integer() else size
    return f"{shown} chars"


def tool_start(
    p: Projection,
    thread: Thread,
    at: int,
    call_id: str,
    name: str,
    primary_arg: str,
    args: str = "",
) -> None:
    """A call was announced (either line). Idempotent by call id.

    A known call id only refills the primary argument and the arguments
    text (``args``, :func:`args_text_of`): when a new one is not empty and
    differs, the tool remembers it and, if it has a block, ``block.patch``
    with ``patch: {"tool": {"name", "primaryArg"}}`` (plus ``args`` when
    the tool has one; every ``tool`` field below carries it the same way).

    A new call (or one with an empty call id): make sure a turn is open,
    close the open thinking block, then the open text block, append the
    :class:`OpenTool` to ``thread.tools``, and add its block unless the tool
    is ``ask_user``, its name ends with ``agent_spawn`` or it is a to-do
    tool (``is_todo_tool``; then ``shown`` stays False and ``block_id``
    ``""``). The block is ``block.add`` with
    ``{"id", "turnId", "kind": "tool", "tool": {"name", "primaryArg"}}``; its
    id is ``<turnId>:tool:<callId>``, or ``block_id(thread, "tool")`` when
    the call id is empty.
    """
    index = find_tool(thread, call_id, name) if call_id else -1
    if index >= 0:
        _refill_arg(p, at, thread.tools[index], primary_arg, args)
        return
    ensure_turn(p, thread, at)
    end_thinking(p, thread, at)
    end_text(p, thread, at)
    tool = OpenTool(
        block_id="", call_id=call_id, name=name, primary_arg=primary_arg, shown=False, args=args
    )
    thread.tools.append(tool)
    if not _stands_elsewhere(name):
        _add_tool_block(p, thread, at, tool)


def tool_result(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    """Legacy ``tool_result``: the call ended.

    The call is found by ``data["tool_call_id"]``, or with no id by
    ``data["name"]`` (the oldest open one), and leaves ``thread.tools``. A
    result with no announced call gets a tool block now (empty primary
    argument). ``data["status"]``:

    * ``error``, ``failed`` or ``fail``: ``block.close`` ``failed`` with
      ``patch: {"summary", "body", "error": {"kind": "tool"}}``. The summary
      is the first line of ``message`` without a leading
      ``Error executing <name>:``, stripped; the body is ``data["result"]``.
      A failed call is never hidden: an ``ask_user``, ``*agent_spawn`` or
      to-do call gets its block first.
    * ``cancelled``: ``block.close`` ``stopped``, no patch.
    * anything else: ``block.close`` ``ok`` with ``patch: {"tool": {"name",
      "primaryArg", "resultSize"}, "body": result}``; ``truncated: True`` in
      the tool when ``data["result_truncated"] is True``. ``resultSize`` is
      ``result_size_of(result, data["result_chars"])``. Then, for a tool
      named ``file_write``, ``file_edit`` or ``apply_patch`` (name stripped,
      lower case) with a primary argument: ``artifact.add`` with
      ``{"id": "file:<path>", "kind", "title": path, "ref": path,
      "producedBy": {"turnId"}}`` (plus ``taskId`` on a sub-agent's thread);
      ``kind`` is ``figure`` for a path ending in ``.png .jpg .jpeg .gif
      .svg .pdf .webp`` (any case), else ``file``. The same three tools
      then remember the edit for the turn's edit rows
      (``view_ops_edits.record_edit``, 2026-12-25).

    A known call that stands elsewhere and did not fail emits nothing; a
    to-do call stands elsewhere only once its list became the plan block
    (:func:`todo_call`). Any result that is not ``cancelled`` of a tool
    that changes state (``is_state_change_tool``) sets
    ``thread.facts.changed``, the ghost gate's evidence.
    """
    failed = text(data.get("status")) in _FAILED_STATUSES
    tool = _take_tool(p, thread, at, data, failed)
    # The ghost gate's evidence (G14): a tool that changes state ran.
    if data.get("status") != "cancelled" and is_state_change_tool(tool.name):
        thread.facts.changed = True
    if not tool.shown:
        return
    if failed:
        _close_failed(p, at, tool, data, message)
    elif data.get("status") == "cancelled":
        emit(p, at, "block.close", {"blockId": tool.block_id, "state": "stopped"})
    else:
        _close_ok(p, thread, at, tool, data)


def tool_blocked(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    """Legacy ``tool_blocked``: policy refused the call; it has no result
    event. The call is taken as in :func:`tool_result` and always has a
    block. ``block.close`` ``blocked`` with ``patch: {"summary", "error":
    {"kind": "policy"}}``; the summary is the first line of ``message``
    without a leading ``Tool <name>``, stripped."""
    tool = _take_tool(p, thread, at, data, True)
    summary = _strip_prefix(first_line(message), f"Tool {tool.name}")
    patch = {"summary": summary, "error": {"kind": "policy"}}
    emit(p, at, "block.close", {"blockId": tool.block_id, "state": "blocked", "patch": patch})
