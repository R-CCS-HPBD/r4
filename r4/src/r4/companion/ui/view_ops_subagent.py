"""A sub-agent's event log for the native ``view_op`` emitter.

The sub-agent's own tool calls never reach the parent's wire; they are in
its event log, read page by page with ``inspect_subagent``. A page row is a
stored legacy event plus four bookkeeping rows:

* ``session_start``   -> turn.open (the user line is the task text)
* ``session_resume``  -> turn.open (a follow-up; the user line is its message)
* ``session_end``     -> turn.close done
* ``error`` with ``data["status"]`` -> an error row, then turn.close

Every other row goes through the legacy event table on the child's own
Thread. Rows are taken once by their log id.

Port of ``packages/r4-console-core/src/project/subagent.ts`` (lane UX-V1,
task v1-06). The event table is a parameter, so this module does not import
``view_ops_events``.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import datetime, timedelta, timezone

from r4.companion.ui.view_ops_errors import classify_error
from r4.companion.ui.view_ops_state import (
    ChildLog,
    Projection,
    Rec,
    TaskTrack,
    Thread,
    count,
    emit,
    first_line,
    rec,
    records,
    text,
)
from r4.companion.ui.view_ops_turn import add_error, close_turn, open_turn

EventHandler = Callable[[Projection, Thread, int, Rec, str], None]
"""``handler(p, thread, at, data, message)`` for one legacy event type."""

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_DATE_ONLY_LENGTH = len("2026-11-24")


def _aware(parsed: datetime, stamp: str) -> datetime:
    """``parsed`` with its offset. As JS ``Date.parse`` reads ISO 8601: a
    date alone (``2026-11-24``) is UTC, a date and time without an offset
    is this host's local time."""
    if parsed.tzinfo is not None:
        return parsed
    if len(stamp) <= _DATE_ONLY_LENGTH:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone()


def row_time(row: Rec, at: int) -> int:
    """The row's own time in epoch milliseconds: ``row["timestamp"]`` as an
    ISO 8601 time (``2026-11-24T00:00:01.940Z``; a trailing ``Z`` is UTC; a
    time without an offset is local time and a date alone is UTC, as JS
    ``Date.parse`` reads them). ``at`` when the row has no timestamp or it
    cannot be read. Sub-millisecond digits are cut, not rounded, as JS
    ``Date.parse`` does."""
    stamp = text(row.get("timestamp"))
    if not stamp:
        return at
    try:
        parsed = _aware(datetime.fromisoformat(stamp.replace("Z", "+00:00")), stamp)
    except (ValueError, OverflowError, OSError):
        return at
    # Whole milliseconds, cut like JS Date.parse (never rounded up into the
    # next millisecond), in integer arithmetic so no float error creeps in.
    return (parsed - _EPOCH) // timedelta(milliseconds=1)


_TASK_STATES = {
    "running": "running",
    "completed": "done",
    "cancelled": "stopped",
    "failed": "failed",
}


def _ensure_task(p: Projection, at: int, task_id: str, session: Rec, *, later_page: bool) -> None:
    """Announce a new Task, or settle a known one from a later terminal page."""
    state = _TASK_STATES.get(text(session.get("status")), "running")
    if task_id in p.tasks:
        if later_page and state != "running":
            emit(p, at, "task.upsert", {"task": {"id": task_id, "state": state}})
        return
    title = first_line(text(session.get("task"))) or task_id
    task: Rec = {
        "id": task_id,
        "kind": "agent",
        "title": title,
        "state": state,
        "steerable": False,
    }
    parent = text(session.get("parent_agent_id"))
    if parent in p.tasks:
        task["parentId"] = parent
    emit(p, at, "task.upsert", {"task": task})
    p.tasks[task_id] = TaskTrack(block_id=None, started_at=at)


def _child_log(p: Projection, child: str, task_id: str, session: Rec) -> ChildLog:
    """The child's existing log, or a new one on its own thread."""
    log = p.children.get(child)
    if log is not None:
        return log
    log = ChildLog(
        thread=Thread(f"{child}:t", task_id=task_id),
        task=text(session.get("task")),
    )
    p.children[child] = log
    return log


def _error_row(
    p: Projection,
    log: ChildLog,
    at: int,
    row: Rec,
    handlers: Mapping[str, EventHandler],
) -> None:
    """Handle a terminal error row, or delegate a tool executor's error."""
    data = rec(row.get("data"))
    message = text(row.get("message"))
    status = data.get("status")
    if not isinstance(status, str):
        handler = handlers.get("error")
        if handler is not None:
            handler(p, log.thread, at, data, message)
        return
    if status == "cancelled":
        close_turn(p, log.thread, at, "stopped")
        return
    summary = first_line(message) or "the sub-agent failed"
    add_error(p, log.thread, at, classify_error({"message": message}), summary)
    close_turn(p, log.thread, at, "failed")


def _project_row(
    p: Projection,
    log: ChildLog,
    at: int,
    row: Rec,
    handlers: Mapping[str, EventHandler],
) -> None:
    """Project one new event row onto the child's thread."""
    kind = text(row.get("event_type"))
    thread = log.thread
    if kind == "session_start":
        close_turn(p, thread, at, "done")
        open_turn(p, thread, at, "", log.task)
        return
    if kind == "session_resume":
        close_turn(p, thread, at, "done")
        open_turn(p, thread, at, "", text(row.get("message")))
        return
    if kind == "session_end":
        close_turn(p, thread, at, "done")
        return
    if kind == "error":
        _error_row(p, log, at, row, handlers)
        return
    handler = handlers.get(kind)
    if handler is not None:
        handler(p, thread, at, rec(row.get("data")), text(row.get("message")))


def subagent_log(p: Projection, at: int, result: Rec, handlers: Mapping[str, EventHandler]) -> None:
    """One ``inspect_subagent`` page (the result of the reply).

    ``handlers`` is the legacy event table: event type -> ``handler(p,
    thread, at, data, message)``. Call only what it holds; never import the
    table.

    * ``session = rec(result["session"])``. The child id is
      ``result["session_id"]``, or ``session["id"]``. The Task id is
      ``session["agent_id"]``, or ``p.task_of_child[child]``. Nothing when
      either is empty.
    * A Task that is not in ``p.tasks`` is announced first: ``task.upsert``
      with ``task: {"id", "kind": "agent", "title", "state", "steerable":
      False}`` plus ``parentId`` when ``session["parent_agent_id"]`` names a
      Task in ``p.tasks``. ``title``: the first line of ``session["task"]``,
      or the Task id. ``state``: ``session["status"]`` mapped ``running ->
      running, completed -> done, cancelled -> stopped, failed -> failed``,
      anything else ``running``. Then ``p.tasks[taskId] = TaskTrack(None, at)``.
      A known Task receives a ``task.upsert`` with only ``id`` and ``state``
      when a later page reports a terminal status; its first page and running
      pages add no Task op.
    * The child's log is ``p.children[child]``; a new one is
      ``ChildLog(Thread("<child>:t", task_id=taskId), task=session["task"])``.
    * The rows are the objects of ``result["events"]`` whose ``id`` (read
      with ``count``) is above the current ``log.last_event_id``. For each,
      in order: ``log.last_event_id = max(it, id)``; the row's time is
      ``row_time(row, at)``; then by ``row["event_type"]``:

      - ``session_start``: close the child's open turn as ``done`` (nothing
        when none is open), then open a turn (id made up) with the user
        line ``log.task``.
      - ``session_resume``: the same, with the user line ``row["message"]``.
      - ``session_end``: close the child's open turn as ``done``.
      - ``error`` with a string ``row["data"]["status"]``: unless the status
        is ``cancelled``, add an error block (``classify_error({"message":
        message})``, summary = the first line of the message, or ``the
        sub-agent failed``); then close the turn as ``stopped``
        (cancelled) or ``failed``.
      - ``error`` without such a status: ``handlers["error"]`` when the
        table has it.
      - any other type the table holds: ``handlers[type](p, log.thread,
        time, rec(row["data"]), text(row["message"]))``.
      - a type the table does not hold: skipped.
    """
    session = rec(result.get("session"))
    child = text(result.get("session_id")) or text(session.get("id"))
    task_id = text(session.get("agent_id")) or p.task_of_child.get(child, "")
    if not child or not task_id:
        return
    # 2026-12-25 (TS 2026-12-24, audit AGENT-4): a child no ``agent_spawn``
    # announced on this wire is known by its first page. No op.
    p.task_of_child.setdefault(child, task_id)
    _ensure_task(p, at, task_id, session, later_page=child in p.children)
    log = _child_log(p, child, task_id, session)
    for row in records(result.get("events")):
        row_id = count(row.get("id"))
        if row_id <= log.last_event_id:
            continue
        log.last_event_id = max(log.last_event_id, row_id)
        _project_row(p, log, row_time(row, at), row, handlers)
