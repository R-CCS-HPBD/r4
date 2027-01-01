"""The agent's to-do list, for the native ``view_op`` emitter (2026-12-25).

The ``todo_write`` tool rewrites its whole list on every call
(``r4/src/r4/agent/tools.py``: ``{"items": [{"id", "title", "status":
"not-started" | "in-progress" | "completed"}]}``). The list is one ``plan``
block of the turn, changed in place by every later call, and the
``todo_write`` call gets no tool row of its own (a failed one does;
next-shell parity rows G15 and TODO-1):

    {"kind": "plan", "state": "running" | "ok" | "stopped",
     "summary": "3/6 done · ▶ fit the residuals",
     "body": "[x] read the picks\\n[>] fit the residuals\\n[ ] write the report"}

A body line is ``[x]`` done, ``[>]`` in progress, ``[ ]`` pending or ``[!]``
cancelled, then the item's text. The block runs while an item is left; a
turn that ends with one left closes it ``stopped``, never ``ok``.

Port of ``packages/r4-console-core/src/project/todos.ts`` (2026-12-24).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from r4.companion.ui.view_ops_lib import parse_tool_args
from r4.companion.ui.view_ops_state import (
    JS_SPACE_CHARS,
    Projection,
    Rec,
    Thread,
    block_id,
    emit,
    js_one_line,
    js_trim,
    text,
)


@dataclass(frozen=True)
class TodoItem:
    """One item of the list: ``state`` is ``done``, ``running``, ``pending``
    or ``cancelled``."""

    text: str
    state: str


_TODO_NAME = re.compile(r"todo_?write|todo", re.IGNORECASE | re.ASCII)
_STATE_GAP = re.compile(f"[{JS_SPACE_CHARS}-]+")
_STATE_OF = {
    "completed": "done",
    "done": "done",
    "finished": "done",
    "in_progress": "running",
    "running": "running",
    "active": "running",
    "cancelled": "cancelled",
    "canceled": "cancelled",
    "failed": "cancelled",
}
_BODY_MARK = {"done": "x", "running": ">", "pending": " ", "cancelled": "!"}
_LABEL_KEYS = ("title", "content", "task")


def is_todo_tool(name: str) -> bool:
    """The tool names of a to-do list: ``todo_write``, ``todowrite`` and
    ``todo`` (any case, trimmed)."""
    return _TODO_NAME.fullmatch(js_trim(name)) is not None


def _state_of(raw: object) -> str:
    key = _STATE_GAP.sub("_", js_trim(text(raw)).lower())
    return _STATE_OF.get(key, "pending")


def _item_of(raw: object) -> TodoItem | None:
    if not isinstance(raw, dict):
        return None
    labels = [text(raw.get(key)) for key in _LABEL_KEYS]
    label = next((value for value in labels if js_trim(value) != ""), None)
    if label is None:
        return None
    return TodoItem(text=js_one_line(label), state=_state_of(raw.get("status")))


def _list_of(args: object) -> list[object] | None:
    """The list behind a call's arguments: the array itself, its ``items``
    (the tool's own key) or its ``todos``; None when there is none."""
    if isinstance(args, list):
        return args
    if not isinstance(args, dict):
        return None
    for key in ("items", "todos"):
        value = args.get(key)
        if isinstance(value, list):
            return value
    return None


def parse_todos(raw_arguments: object) -> list[TodoItem] | None:
    """The to-do items of a ``todo_write`` call's ``arguments`` (a JSON
    string, or already decoded); None when the arguments hold no list or no
    item with a text (the call is then an ordinary tool row).

    An item is an object whose text is the first of ``title``, ``content``
    and ``task`` that is a non-blank string, on one line. Its ``status``
    (trimmed, lower case, spaces and hyphens as ``_``) maps ``completed``,
    ``done``, ``finished`` to ``done``; ``in_progress``, ``running``,
    ``active`` to ``running``; ``cancelled``, ``canceled``, ``failed`` to
    ``cancelled``; anything else is ``pending``.
    """
    found = _list_of(parse_tool_args(raw_arguments))
    if found is None:
        return None
    items = [item for item in map(_item_of, found) if item is not None]
    return items or None


def todo_summary(items: list[TodoItem]) -> str:
    """``3/6 done · ▶ fit the residuals``, ``3/6 done · next: write the
    report``, ``6/6 done``."""
    done = sum(1 for item in items if item.state == "done")
    head = f"{done}/{len(items)} done"
    running = next((item for item in items if item.state == "running"), None)
    if running is not None:
        return f"{head} · ▶ {running.text}"
    pending = next((item for item in items if item.state == "pending"), None)
    return f"{head} · next: {pending.text}" if pending is not None else head


def todo_body(items: list[TodoItem]) -> str:
    return "\n".join(f"[{_BODY_MARK[item.state]}] {item.text}" for item in items)


def _is_open(items: list[TodoItem]) -> bool:
    return any(item.state in ("running", "pending") for item in items)


def set_todos(p: Projection, thread: Thread, at: int, turn_id: str, items: list[TodoItem]) -> None:
    """A ``todo_write`` call was announced with its list: add the turn's
    plan block, or change it.

    The fields are ``{"summary": todo_summary, "body": todo_body, "state":
    "running" while an item is running or pending, else "ok"}``. The first
    call of a turn is ``block.add`` with ``{"id": block_id(thread, "todo"),
    "turnId", "kind": "plan", **fields}``; a later one is ``block.patch``
    with ``patch: fields``.
    """
    facts = thread.facts
    facts.todo_open = _is_open(items)
    fields: Rec = {
        "summary": todo_summary(items),
        "body": todo_body(items),
        "state": "running" if facts.todo_open else "ok",
    }
    if facts.todo_id is not None:
        emit(p, at, "block.patch", {"blockId": facts.todo_id, "patch": fields})
        return
    facts.todo_id = block_id(thread, "todo")
    block = {"id": facts.todo_id, "turnId": turn_id, "kind": "plan", **fields}
    emit(p, at, "block.add", {"block": block})


def settle_todos(p: Projection, thread: Thread, at: int) -> None:
    """The turn ends: a list with an item left is ``stopped``, not done
    (``block.close`` ``stopped``; a reducer would settle a running block of
    a finished turn as ``ok``). Nothing without a list, or with none left."""
    facts = thread.facts
    if facts.todo_id is None or not facts.todo_open:
        return
    emit(p, at, "block.close", {"blockId": facts.todo_id, "state": "stopped"})
    facts.todo_open = False
