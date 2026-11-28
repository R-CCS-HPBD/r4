"""Sub-agents on the parent's wire for the native ``view_op`` emitter.

A spawn is one Task (``kind: "agent"``, id = the wire's ``agent_id``) and
one task block in the turn that started it. The block outlives the turn: a
background agent's result may arrive after the parent turn closed.

Port of ``packages/r4-console-core/src/project/agents.ts`` (lane UX-V1,
task v1-05).
"""

from __future__ import annotations

from r4.companion.ui.view_ops_state import (
    Projection,
    Rec,
    TaskTrack,
    Thread,
    count,
    emit,
    first_line,
    text,
)
from r4.companion.ui.view_ops_turn import end_text, ensure_turn


def _parent_id(p: Projection, thread: Thread, data: Rec) -> str:
    """The spawning Task's id, or ``""`` when this Task has no parent."""
    if thread.task_id:
        return thread.task_id
    parent = text(data.get("parent_agent_id"))
    return parent if parent in p.tasks else ""


def _respawn(p: Projection, at: int, task_id: str, track: TaskTrack) -> None:
    """Run an existing Task again without changing its tracking record."""
    task = {"id": task_id, "state": "running", "endedAt": None}
    emit(p, at, "task.upsert", {"task": task})
    if track.block_id:
        emit(p, at, "block.patch", {"blockId": track.block_id, "patch": {"state": "running"}})


def agent_spawn(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    """Legacy ``agent_spawn`` seen on ``thread``.

    Nothing when ``data["agent_id"]`` is empty; it is the Task id. A
    non-empty ``data["child_session_id"]`` is always remembered:
    ``p.task_of_child[child] = task_id``.

    A Task already in ``p.tasks`` runs again: ``task.upsert`` with ``task:
    {"id", "state": "running", "endedAt": None}``, then, when it has a
    block, ``block.patch`` with ``patch: {"state": "running"}``. Nothing else.

    A new Task, in this order:

    1. ``task.upsert`` with ``task: {"id", "kind": "agent", "title",
       "state": "running", "startedAt": at, "steerable": False}`` plus
       ``parentId`` when it has a parent. ``title`` is the first line of
       ``data["task"]``, or of ``message`` when the task text is empty. The
       parent is ``thread.task_id`` on a sub-agent's thread; else
       ``data["parent_agent_id"]`` when that names a Task in ``p.tasks``;
       else none.
    2. Make sure the thread's turn is open; close its open text block.
    3. ``block.add`` with ``{"id": "<turnId>:task:<taskId>", "turnId",
       "kind": "task", "summary": title, "ref": {"taskId"}}``.
    4. ``p.tasks[taskId] = TaskTrack(block_id, started_at=at)``.
    """
    task_id = text(data.get("agent_id"))
    if task_id == "":
        return
    child = text(data.get("child_session_id"))
    if child:
        p.task_of_child[child] = task_id
    track = p.tasks.get(task_id)
    if track is not None:
        _respawn(p, at, task_id, track)
        return

    title = first_line(text(data.get("task")) or message)
    task: Rec = {
        "id": task_id,
        "kind": "agent",
        "title": title,
        "state": "running",
        "startedAt": at,
        "steerable": False,
    }
    parent_id = _parent_id(p, thread, data)
    if parent_id:
        task["parentId"] = parent_id
    emit(p, at, "task.upsert", {"task": task})
    turn_id = ensure_turn(p, thread, at)
    end_text(p, thread, at)
    block_id = f"{turn_id}:task:{task_id}"
    block = {
        "id": block_id,
        "turnId": turn_id,
        "kind": "task",
        "summary": title,
        "ref": {"taskId": task_id},
    }
    emit(p, at, "block.add", {"block": block})
    p.tasks[task_id] = TaskTrack(block_id=block_id, started_at=at)


_RESULT_STATES = {
    "completed": ("done", "ok"),
    "cancelled": ("stopped", "stopped"),
}


def _result_states(status: str) -> tuple[str, str]:
    """The Task and block states for a result status."""
    return _RESULT_STATES.get(status, ("failed", "failed"))


def _ended_at(track: TaskTrack | None, at: int, data: Rec) -> float:
    """The tracked start plus the wire duration, else the arrival time."""
    duration = count(data.get("duration_ms"))
    if track is not None and duration > 0:
        return track.started_at + duration
    return at


def agent_result(p: Projection, at: int, data: Rec, message: str) -> None:
    """Legacy ``agent_result``. Nothing when ``data["agent_id"]`` is empty.

    1. ``task.upsert`` with ``task: {"id", "kind": "agent", "state",
       "endedAt"}`` plus ``activity`` when the agent said something.

       * ``state``: ``done`` for the status ``completed``, ``stopped`` for
         ``cancelled``, ``failed`` for anything else.
       * ``endedAt``: the tracked start plus ``data["duration_ms"]`` when
         the Task is tracked and the duration is above 0; else ``at``.
       * What it said: the first non-empty of ``data["result_preview"]``,
         ``data["error"]``, ``message``. ``activity`` is its first line.
    2. When the Task is tracked and has a block: ``block.close`` with the
       state ``ok`` (completed), ``stopped`` (cancelled) or ``failed``, and
       ``patch: {"body": <what it said>}``, or ``patch: {}`` when it said
       nothing. The Task stays in ``p.tasks``.
    """
    task_id = text(data.get("agent_id"))
    if task_id == "":
        return
    track = p.tasks.get(task_id)
    task_state, block_state = _result_states(text(data.get("status")))
    said = text(data.get("result_preview")) or text(data.get("error")) or message
    task: Rec = {
        "id": task_id,
        "kind": "agent",
        "state": task_state,
        "endedAt": _ended_at(track, at, data),
    }
    if said:
        task["activity"] = first_line(said)
    emit(p, at, "task.upsert", {"task": task})
    if track is None or not track.block_id:
        return
    patch: Rec = {"body": said} if said else {}
    emit(
        p,
        at,
        "block.close",
        {"blockId": track.block_id, "state": block_state, "patch": patch},
    )
