"""A sub-agent's event log (lane UX-V1, task v1-06). Reference:
packages/r4-console-core/src/project/subagent.ts.

The legacy event table is a parameter of ``subagent_log``; these tests pass
a small one of their own.
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from typing import Any

import pytest

from r4.companion.ui import view_ops_subagent as subagent
from r4.companion.ui.view_ops_state import (
    Projection,
    Rec,
    TaskTrack,
    Thread,
    create_projection,
)
from r4.companion.ui.view_ops_turn import add_notice, append_text, open_turn

SID = "s1"
T = 1_795_478_400_000  # 2026-11-24T00:00:00.000Z
CALLS: list[tuple[str, str, int, Rec, str]] = []


def _chunk(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    CALLS.append(("response_chunk", thread.key, at, data, message))
    append_text(p, thread, at, message)


def _error(p: Projection, thread: Thread, at: int, data: Rec, message: str) -> None:
    CALLS.append(("error", thread.key, at, data, message))
    add_notice(p, thread, at, f"handler saw: {message}")


HANDLERS = {"response_chunk": _chunk, "error": _error}


@pytest.fixture(autouse=True)
def _no_calls() -> None:
    CALLS.clear()


def _p() -> Projection:
    """A projection with the session's turn ``t1`` open and no ops yet."""
    p = create_projection()
    p.sid = SID
    open_turn(p, p.main, T, "t1", "hi")
    p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq")} for op in p.out]
    p.out = []
    return plain


def _row(row_id: int, event_type: str, message: str = "", **more: Any) -> Rec:
    return {"id": row_id, "event_type": event_type, "message": message, **more}


def _page(*rows: Rec, **session: Any) -> Rec:
    record = {"id": "kid-1", "agent_id": "a1", "task": "check the fit\nwith care", **session}
    return {"session_id": "kid-1", "session": record, "events": list(rows)}


# -- row_time ----------------------------------------------------------------


@pytest.fixture
def host_tz(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    """Set this process's time zone for one test (``TZ`` + ``tzset``)."""
    if not hasattr(time, "tzset"):
        pytest.skip("time.tzset is POSIX only")

    def use(zone: str) -> None:
        monkeypatch.setenv("TZ", zone)
        time.tzset()

    yield use
    monkeypatch.undo()
    time.tzset()


@pytest.mark.parametrize(
    ("stamp", "want"),
    [
        ("2026-11-24T00:00:01.940Z", T + 1940),
        ("2026-11-24T00:00:00Z", T),
        ("2026-11-24T00:00:02.500+00:00", T + 2500),
        ("2026-11-24T09:00:00+09:00", T),
        ("2026-11-24T00:00:00.123456Z", T + 123),
        ("2026-11-24T00:00:00.9996Z", T + 999),
    ],
)
def test_row_time_reads_an_iso_timestamp(stamp: str, want: int) -> None:
    got = subagent.row_time({"timestamp": stamp}, 7)
    assert got == want and isinstance(got, int)


@pytest.mark.parametrize(
    ("zone", "stamp", "want"),
    [
        ("UTC0", "2026-11-24T00:00:03", T + 3000),
        ("JST-9", "2026-11-24T09:00:03", T + 3000),
        ("JST-9", "2026-11-24 09:00:04", T + 4000),
        ("EST5", "2026-11-23T19:00:00.250", T + 250),
        ("JST-9", "2026-11-24", T),
    ],
)
def test_row_time_reads_a_time_without_offset_as_local_like_date_parse(
    host_tz: Any, zone: str, stamp: str, want: int
) -> None:
    """JS ``Date.parse`` reads a date-time without an offset as local time
    (a date alone as UTC): the TypeScript projection gives these times."""
    host_tz(zone)
    assert subagent.row_time({"timestamp": stamp}, 7) == want


@pytest.mark.parametrize("stamp", [None, "", "yesterday", 5, "2026-13-45T00:00:00Z"])
def test_row_time_falls_back_to_the_arrival_time(stamp: object) -> None:
    assert subagent.row_time({"timestamp": stamp}, 4242) == 4242
    assert subagent.row_time({}, 4242) == 4242


# -- the Task and the child's log --------------------------------------------


def test_a_page_for_an_unannounced_agent_announces_its_task() -> None:
    p = _p()
    subagent.subagent_log(p, T + 5, _page(status="completed", parent_agent_id="lead"), HANDLERS)
    task = {
        "id": "a1",
        "kind": "agent",
        "title": "check the fit",
        "state": "done",
        "steerable": False,
    }
    assert _ops(p) == [{"op": "task.upsert", "at": T + 5, "task": task}]
    assert p.tasks == {"a1": TaskTrack(block_id=None, started_at=T + 5)}
    log = p.children["kid-1"]
    assert log.thread == Thread("kid-1:t", task_id="a1")
    assert log.task == "check the fit\nwith care" and log.last_event_id == 0


def test_a_first_page_makes_the_child_known_by_its_task() -> None:
    # 2026-12-25 (TS 2026-12-24, audit AGENT-4): no ``agent_spawn`` named this
    # child on the wire; its first page does, so its next page can be asked
    # for by Task. An announced child keeps the Task it was announced with.
    p = _p()
    assert p.task_of_child == {}
    subagent.subagent_log(p, T + 5, _page(status="running"), HANDLERS)
    assert p.task_of_child == {"kid-1": "a1"}
    p.task_of_child["kid-1"] = "announced"
    subagent.subagent_log(p, T + 6, _page(status="running"), HANDLERS)
    assert p.task_of_child == {"kid-1": "announced"}


@pytest.mark.parametrize(
    ("status", "state"),
    [
        ("running", "running"),
        ("completed", "done"),
        ("cancelled", "stopped"),
        ("failed", "failed"),
        ("paused", "running"),
        (None, "running"),
    ],
)
def test_the_task_state_comes_from_the_session_status(status: object, state: str) -> None:
    p = _p()
    subagent.subagent_log(p, T, _page(status=status), HANDLERS)
    assert _ops(p)[0]["task"]["state"] == state


def test_the_title_falls_back_to_the_task_id_and_the_parent_must_be_known() -> None:
    p = _p()
    p.tasks["boss"] = TaskTrack(block_id=None, started_at=T)
    subagent.subagent_log(p, T, _page(task="", parent_agent_id="boss"), HANDLERS)
    task = _ops(p)[0]["task"]
    assert task["title"] == "a1" and task["parentId"] == "boss"
    assert p.children["kid-1"].task == ""


def test_a_known_task_is_not_announced_again() -> None:
    p = _p()
    p.tasks["a1"] = TaskTrack(block_id="t1:task:a1", started_at=T)
    subagent.subagent_log(p, T, _page(), HANDLERS)
    subagent.subagent_log(p, T, _page(), HANDLERS)
    assert _ops(p) == []
    assert p.tasks["a1"] == TaskTrack(block_id="t1:task:a1", started_at=T)


@pytest.mark.parametrize(
    ("status", "state"),
    [("completed", "done"), ("failed", "failed"), ("cancelled", "stopped")],
)
def test_a_later_terminal_page_settles_a_known_task(status: str, state: str) -> None:
    p = _p()
    subagent.subagent_log(p, T, _page(status="running"), HANDLERS)
    _ops(p)
    subagent.subagent_log(p, T + 1000, _page(status=status), HANDLERS)
    assert _ops(p) == [
        {"op": "task.upsert", "at": T + 1000, "task": {"id": "a1", "state": state}},
    ]


def test_the_ids_fall_back_to_the_session_record_and_the_spawn() -> None:
    p = _p()
    p.task_of_child["kid-9"] = "a9"
    page = {"session": {"id": "kid-9", "task": "x"}, "events": []}
    subagent.subagent_log(p, T, page, HANDLERS)
    assert _ops(p)[0]["task"]["id"] == "a9"
    assert p.children["kid-9"].thread == Thread("kid-9:t", task_id="a9")


@pytest.mark.parametrize(
    "page",
    [
        {},
        {"session_id": "kid-1", "session": {"task": "x"}, "events": []},
        {"session": {"agent_id": "a1"}, "events": []},
        {"session_id": "", "session": "x"},
    ],
)
def test_a_page_without_a_child_or_a_task_id_is_ignored(page: Rec) -> None:
    p = _p()
    subagent.subagent_log(p, T, page, HANDLERS)
    assert _ops(p) == [] and p.children == {} and p.tasks == {}


# -- rows --------------------------------------------------------------------


def _known() -> Projection:
    p = _p()
    p.tasks["a1"] = TaskTrack(block_id="t1:task:a1", started_at=T)
    return p


def test_a_run_from_start_to_end_is_one_turn_of_the_task() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start", "Subagent started", timestamp="2026-11-24T00:00:01.000Z"),
        _row(2, "response_chunk", "residuals look gaussian", timestamp="2026-11-24T00:00:02.000Z"),
        _row(3, "session_end", timestamp="2026-11-24T00:00:03.000Z"),
    )
    subagent.subagent_log(p, T + 9000, page, HANDLERS)
    turn = {"id": "kid-1:t1", "user": "check the fit\nwith care", "taskId": "a1"}
    block = {
        "id": "kid-1:t1:b1",
        "turnId": "kid-1:t1",
        "kind": "text",
        "body": "residuals look gaussian",
    }
    assert _ops(p) == [
        {"op": "turn.open", "at": T + 1000, "turn": turn},
        {"op": "block.add", "at": T + 2000, "block": block},
        {"op": "turn.close", "at": T + 3000, "turnId": "kid-1:t1", "status": "done"},
    ]
    assert CALLS == [("response_chunk", "kid-1:t", T + 2000, {}, "residuals look gaussian")]
    assert p.children["kid-1"].last_event_id == 3
    assert p.main.turn_id == "t1"


def test_rows_are_taken_once_by_their_log_id() -> None:
    p = _known()
    first = _page(_row(1, "session_start"), _row(2, "response_chunk", "one "))
    subagent.subagent_log(p, T, first, HANDLERS)
    _ops(p)
    again = _page(
        _row(1, "session_start"),
        _row(2, "response_chunk", "one "),
        _row(3, "response_chunk", "two"),
    )
    subagent.subagent_log(p, T, again, HANDLERS)
    assert _ops(p) == [{"op": "block.patch", "at": T, "blockId": "kid-1:t1:b1", "append": "two"}]
    subagent.subagent_log(p, T, again, HANDLERS)
    assert _ops(p) == []
    assert p.children["kid-1"].last_event_id == 3


def test_out_of_order_rows_at_or_below_the_current_cursor_are_skipped() -> None:
    p = _known()
    page = _page(
        _row(5, "session_start"),
        _row(2, "response_chunk", "late"),
        _row(6, "response_chunk", "new"),
        _row(5, "response_chunk", "at cursor"),
        _row("x", "session_end"),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["turn.open", "block.add"]
    assert ops[1]["block"]["body"] == "new"
    assert CALLS == [("response_chunk", "kid-1:t", T, {}, "new")]
    assert p.children["kid-1"].last_event_id == 6


def test_duplicate_ids_in_a_page_are_projected_only_once() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"),
        _row(2, "response_chunk", "first"),
        _row(3, "response_chunk", "newer"),
        _row(2, "response_chunk", "duplicate"),
        _row(3, "response_chunk", "duplicate newer"),
        _row(4, "response_chunk", "latest"),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    assert [call[-1] for call in CALLS] == ["first", "newer", "latest"]
    assert p.children["kid-1"].last_event_id == 4


def test_rows_that_are_not_objects_and_events_that_are_not_a_list_are_skipped() -> None:
    p = _known()
    page = _page()
    page["events"] = ["noise", None, _row(1, "session_start")]
    subagent.subagent_log(p, T, page, HANDLERS)
    assert [op["op"] for op in _ops(p)] == ["turn.open"]
    page["events"] = "nothing"
    subagent.subagent_log(p, T, page, HANDLERS)
    assert _ops(p) == []


def test_a_resume_closes_the_open_turn_and_opens_one_with_its_message() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"),
        _row(2, "session_resume", "now check station B"),
        _row(3, "session_start"),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    ops = _ops(p)
    assert [(op["op"], op.get("turnId") or op["turn"]["id"]) for op in ops] == [
        ("turn.open", "kid-1:t1"),
        ("turn.close", "kid-1:t1"),
        ("turn.open", "kid-1:t2"),
        ("turn.close", "kid-1:t2"),
        ("turn.open", "kid-1:t3"),
    ]
    assert ops[2]["turn"] == {"id": "kid-1:t2", "user": "now check station B", "taskId": "a1"}
    assert ops[4]["turn"]["user"] == "check the fit\nwith care"
    assert ops[1]["status"] == "done"


def test_a_session_end_with_no_open_turn_emits_nothing() -> None:
    p = _known()
    subagent.subagent_log(p, T, _page(_row(1, "session_end")), HANDLERS)
    assert _ops(p) == []
    assert p.children["kid-1"].last_event_id == 1


def test_a_terminal_error_row_fails_the_turn_with_an_error_block() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"),
        _row(2, "error", "429 too many requests\ntrace", data={"status": "failed"}),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    block = {
        "id": "kid-1:t1:b1",
        "turnId": "kid-1:t1",
        "kind": "error",
        "state": "failed",
        "summary": "429 too many requests",
        "error": {"kind": "rate_limit"},
    }
    assert _ops(p)[1:] == [
        {"op": "block.add", "at": T, "block": block},
        {"op": "turn.close", "at": T, "turnId": "kid-1:t1", "status": "failed"},
    ]
    assert CALLS == []


def test_a_terminal_error_row_without_a_message() -> None:
    p = _known()
    page = _page(_row(1, "session_start"), _row(2, "error", "", data={"status": "failed"}))
    subagent.subagent_log(p, T, page, HANDLERS)
    block = _ops(p)[1]["block"]
    assert block["summary"] == "the sub-agent failed" and block["error"] == {"kind": "model"}


def test_a_cancelled_error_row_stops_the_turn() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"), _row(2, "error", "cancelled", data={"status": "cancelled"})
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    assert _ops(p)[1:] == [{"op": "turn.close", "at": T, "turnId": "kid-1:t1", "status": "stopped"}]


def test_an_error_row_without_a_status_goes_to_the_error_handler() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"),
        _row(2, "error", "Error executing x: boom", data={"name": "x"}),
        _row(3, "error", "plain", data={"status": 5}),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    assert [call[0] for call in CALLS] == ["error", "error"]
    assert CALLS[0][3] == {"name": "x"} and CALLS[0][4] == "Error executing x: boom"
    assert [op["op"] for op in _ops(p)] == ["turn.open", "block.add", "block.add"]
    assert p.children["kid-1"].thread.turn_id == "kid-1:t1"


def test_an_error_row_without_a_status_and_without_a_handler_is_skipped() -> None:
    p = _known()
    page = _page(_row(1, "session_start"), _row(2, "error", "boom"))
    subagent.subagent_log(p, T, page, {})
    assert [op["op"] for op in _ops(p)] == ["turn.open"]


def test_other_rows_go_through_the_table_and_unknown_types_are_skipped() -> None:
    p = _known()
    page = _page(
        _row(1, "session_start"),
        _row(2, "tool_call", "Calling tool", data={"name": "file_read"}),
        _row(3, "response_chunk", "text", data="not an object"),
        _row(4, "response_chunk", None),
    )
    subagent.subagent_log(p, T, page, HANDLERS)
    assert CALLS == [
        ("response_chunk", "kid-1:t", T, {}, "text"),
        ("response_chunk", "kid-1:t", T, {}, ""),
    ]
    assert p.children["kid-1"].last_event_id == 4


def test_two_children_have_two_logs() -> None:
    p = _known()
    p.tasks["a2"] = TaskTrack(block_id=None, started_at=T)
    subagent.subagent_log(p, T, _page(_row(1, "session_start")), HANDLERS)
    other = {"session_id": "kid-2", "session": {"agent_id": "a2", "task": "other"}}
    other["events"] = [_row(1, "session_start")]
    subagent.subagent_log(p, T, other, HANDLERS)
    turns = [op["turn"] for op in _ops(p)]
    assert turns == [
        {"id": "kid-1:t1", "user": "check the fit\nwith care", "taskId": "a1"},
        {"id": "kid-2:t1", "user": "other", "taskId": "a2"},
    ]
