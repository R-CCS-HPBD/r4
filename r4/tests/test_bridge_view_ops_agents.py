"""Sub-agents on the parent's wire (lane UX-V1, task v1-05). Reference:
packages/r4-console-core/src/project/agents.ts.
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.ui import view_ops_agents as agents
from r4.companion.ui.view_ops_state import Projection, TaskTrack, Thread, create_projection
from r4.companion.ui.view_ops_turn import append_text, close_turn, open_turn

SID = "s1"
T = 1000


def _p() -> Projection:
    """A projection with the session's turn ``t1`` open and no ops yet."""
    p = create_projection()
    p.sid = SID
    open_turn(p, p.main, T, "t1", "hi")
    p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq", "at")} for op in p.out]
    p.out = []
    return plain


def _spawn(p: Projection, agent_id: str = "a1", at: int = T, **data: Any) -> None:
    payload = {"agent_id": agent_id, "task": "check the fit residuals\nin detail", **data}
    agents.agent_spawn(p, p.main, at, payload, "Spawning sub-agent")


# -- agent_spawn -------------------------------------------------------------


def test_a_spawn_is_one_task_and_one_task_block() -> None:
    p = _p()
    _spawn(p, at=T + 40, child_session_id="kid-1")
    task = {
        "id": "a1",
        "kind": "agent",
        "title": "check the fit residuals",
        "state": "running",
        "startedAt": T + 40,
        "steerable": False,
    }
    block = {
        "id": "t1:task:a1",
        "turnId": "t1",
        "kind": "task",
        "summary": "check the fit residuals",
        "ref": {"taskId": "a1"},
    }
    assert _ops(p) == [{"op": "task.upsert", "task": task}, {"op": "block.add", "block": block}]
    assert p.tasks == {"a1": TaskTrack(block_id="t1:task:a1", started_at=T + 40)}
    assert p.task_of_child == {"kid-1": "a1"}


def test_a_spawn_without_an_agent_id_is_ignored() -> None:
    p = _p()
    agents.agent_spawn(p, p.main, T, {"task": "x", "child_session_id": "kid"}, "m")
    agents.agent_spawn(p, p.main, T, {"agent_id": 7}, "m")
    assert _ops(p) == [] and p.tasks == {} and p.task_of_child == {}


def test_the_title_falls_back_to_the_message() -> None:
    p = _p()
    agents.agent_spawn(p, p.main, T, {"agent_id": "a1", "task": ""}, "  Spawn: verify  \nmore")
    ops = _ops(p)
    assert ops[0]["task"]["title"] == "Spawn: verify"
    assert ops[1]["block"]["summary"] == "Spawn: verify"


def test_a_spawn_closes_the_open_text_block_before_its_task_block() -> None:
    p = _p()
    append_text(p, p.main, T, "I will delegate.")
    _ops(p)
    _spawn(p)
    assert [op["op"] for op in _ops(p)] == ["task.upsert", "block.close", "block.add"]
    assert p.main.text_id is None


def test_a_spawn_with_no_open_turn_opens_one_after_the_upsert() -> None:
    p = create_projection()
    p.sid = SID
    _spawn(p)
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["task.upsert", "turn.open", "session.patch", "block.add"]
    assert ops[3]["block"]["id"] == "turn-1:task:a1"


def test_the_parent_is_a_known_task_named_by_the_wire() -> None:
    p = _p()
    _spawn(p, "a1", parent_agent_id="lead")
    assert "parentId" not in _ops(p)[0]["task"]
    _spawn(p, "a2", parent_agent_id="a1")
    assert _ops(p)[0]["task"]["parentId"] == "a1"


def test_a_spawn_in_a_sub_agent_log_hangs_under_that_sub_agent() -> None:
    p = _p()
    _spawn(p, "a1")
    _spawn(p, "a2")
    child = Thread("kid:t", task_id="a1")
    open_turn(p, child, T, "", "task")
    _ops(p)
    data = {"agent_id": "a3", "task": "deeper", "parent_agent_id": "a2"}
    agents.agent_spawn(p, child, T, data, "m")
    ops = _ops(p)
    assert ops[0]["task"]["parentId"] == "a1"
    assert ops[1]["block"]["id"] == "kid:t1:task:a3"
    assert ops[1]["block"]["turnId"] == "kid:t1"


def test_a_known_task_runs_again() -> None:
    p = _p()
    _spawn(p)
    _ops(p)
    _spawn(p, child_session_id="kid-2")
    assert _ops(p) == [
        {"op": "task.upsert", "task": {"id": "a1", "state": "running", "endedAt": None}},
        {"op": "block.patch", "blockId": "t1:task:a1", "patch": {"state": "running"}},
    ]
    assert p.task_of_child == {"kid-2": "a1"}
    assert p.tasks == {"a1": TaskTrack(block_id="t1:task:a1", started_at=T)}


def test_a_known_task_without_a_block_only_upserts() -> None:
    p = _p()
    p.tasks["a1"] = TaskTrack(block_id=None, started_at=T)
    _spawn(p)
    assert [op["op"] for op in _ops(p)] == ["task.upsert"]


# -- agent_result ------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "task_state", "block_state"),
    [
        ("completed", "done", "ok"),
        ("cancelled", "stopped", "stopped"),
        ("failed", "failed", "failed"),
        ("timeout", "failed", "failed"),
        (None, "failed", "failed"),
    ],
)
def test_a_result_ends_the_task_and_closes_its_block(
    status: object, task_state: str, block_state: str
) -> None:
    p = _p()
    _spawn(p)
    _ops(p)
    data = {"agent_id": "a1", "status": status, "result_preview": "residuals look gaussian\nmore"}
    agents.agent_result(p, T + 500, data, "Sub-agent finished")
    task = {
        "id": "a1",
        "kind": "agent",
        "state": task_state,
        "endedAt": T + 500,
        "activity": "residuals look gaussian",
    }
    close = {
        "op": "block.close",
        "blockId": "t1:task:a1",
        "state": block_state,
        "patch": {"body": "residuals look gaussian\nmore"},
    }
    assert _ops(p) == [{"op": "task.upsert", "task": task}, close]
    assert "a1" in p.tasks


def test_the_duration_dates_the_end_from_the_start() -> None:
    p = _p()
    _spawn(p, at=T + 40)
    _ops(p)
    data = {"agent_id": "a1", "status": "completed", "duration_ms": 41000}
    agents.agent_result(p, T + 99, data, "")
    assert _ops(p)[0]["task"]["endedAt"] == T + 40 + 41000


@pytest.mark.parametrize("duration", [0, -5, None, "41000"])
def test_without_a_duration_the_task_ends_when_the_line_arrived(duration: object) -> None:
    p = _p()
    _spawn(p)
    _ops(p)
    data = {"agent_id": "a1", "status": "completed", "duration_ms": duration}
    agents.agent_result(p, T + 99, data, "")
    assert _ops(p)[0]["task"]["endedAt"] == T + 99


@pytest.mark.parametrize(
    ("data", "message", "said"),
    [
        ({"result_preview": "preview", "error": "err"}, "msg", "preview"),
        ({"result_preview": "", "error": "err line\nrest"}, "msg", "err line\nrest"),
        ({}, "the message", "the message"),
    ],
)
def test_what_the_agent_said(data: dict, message: str, said: str) -> None:
    p = _p()
    _spawn(p)
    _ops(p)
    agents.agent_result(p, T, {"agent_id": "a1", "status": "failed", **data}, message)
    ops = _ops(p)
    assert ops[0]["task"]["activity"] == said.split("\n")[0]
    assert ops[1]["patch"] == {"body": said}


def test_an_agent_that_said_nothing_has_no_activity_and_an_empty_patch() -> None:
    p = _p()
    _spawn(p)
    _ops(p)
    agents.agent_result(p, T, {"agent_id": "a1", "status": "completed"}, "")
    ops = _ops(p)
    assert ops[0]["task"] == {"id": "a1", "kind": "agent", "state": "done", "endedAt": T}
    assert ops[1] == {"op": "block.close", "blockId": "t1:task:a1", "state": "ok", "patch": {}}


def test_a_result_for_an_unknown_task_only_upserts() -> None:
    p = _p()
    data = {"agent_id": "zz", "status": "completed", "duration_ms": 900, "result_preview": "ok"}
    agents.agent_result(p, T, data, "")
    task = {"id": "zz", "kind": "agent", "state": "done", "endedAt": T, "activity": "ok"}
    assert _ops(p) == [{"op": "task.upsert", "task": task}]
    assert p.tasks == {}


def test_a_result_for_a_task_without_a_block_only_upserts() -> None:
    p = _p()
    p.tasks["a1"] = TaskTrack(block_id=None, started_at=T - 100)
    agents.agent_result(p, T, {"agent_id": "a1", "status": "completed", "duration_ms": 30}, "")
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["task.upsert"]
    assert ops[0]["task"]["endedAt"] == T - 100 + 30


def test_a_result_without_an_agent_id_is_ignored() -> None:
    p = _p()
    agents.agent_result(p, T, {"status": "completed"}, "m")
    assert _ops(p) == []


def test_the_result_may_arrive_after_the_parent_turn_closed() -> None:
    p = _p()
    _spawn(p)
    close_turn(p, p.main, T + 1, "done")
    _ops(p)
    agents.agent_result(p, T + 2, {"agent_id": "a1", "status": "completed"}, "done")
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["task.upsert", "block.close"]
    assert ops[1]["blockId"] == "t1:task:a1"
    assert p.main.turn_id is None
