"""The seam of the native view_op emitter (lane UX-V1): the projection
state, turns and plain blocks, typed errors and the legacy event table.
These modules were written with the design; the worker tasks build on them.
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.ui import view_ops_events as events
from r4.companion.ui import view_ops_state as state
from r4.companion.ui import view_ops_turn as turn
from r4.companion.ui.view_ops_errors import classify_error, retry_after_of
from r4.companion.ui.view_ops_state import AskTrack, OpenTool, Projection, Thread

SID = "s1"
T = 1000


def _p(opened: bool = True) -> Projection:
    p = state.create_projection()
    p.sid = SID
    if opened:
        turn.open_turn(p, p.main, T, "t1", "hi")
        p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq", "at")} for op in p.out]
    p.out = []
    return plain


# -- readers -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("reader", "value", "want"),
    [
        (state.rec, {"a": 1}, {"a": 1}),
        (state.rec, [1], {}),
        (state.rec, None, {}),
        (state.text, "x", "x"),
        (state.text, 5, ""),
        (state.text, None, ""),
        (state.count, 5, 5),
        (state.count, 2.5, 2.5),
        (state.count, True, 0),
        (state.count, "5", 0),
        (state.count, float("nan"), 0),
        (state.first_line, "  one  \ntwo", "one"),
        (state.first_line, "", ""),
        (state.records, [{"a": 1}, "x", None], [{"a": 1}]),
        (state.records, "x", []),
    ],
)
def test_readers_never_trust_a_wire_value(reader: Any, value: object, want: object) -> None:
    assert reader(value) == want


@pytest.mark.parametrize(
    ("value", "want"),
    [(7, "7"), (7.0, "7"), (1.5, "1.5"), ("r-1", "r-1"), (True, ""), (None, ""), ([1], "")],
)
def test_wire_id(value: object, want: str) -> None:
    assert state.wire_id(value) == want


def test_emit_needs_a_session_and_counts_seq() -> None:
    p = state.create_projection()
    state.emit(p, T, "turn.open", {"turn": {"id": "t"}})
    assert p.out == [] and p.seq == 0
    p.sid = SID
    state.emit(p, T, "turn.open", {"turn": {"id": "t"}})
    state.emit(p, T + 1, "turn.close", {"turnId": "t", "status": "done"})
    assert p.out[0] == {
        "v": 1,
        "sid": SID,
        "seq": 1,
        "at": T,
        "op": "turn.open",
        "turn": {"id": "t"},
    }
    assert [op["seq"] for op in p.out] == [1, 2]


def test_patch_session_sends_only_a_change() -> None:
    p = _p(opened=False)
    state.patch_session(p, T, {"title": "a", "model": None, "mode": "chat"})
    state.patch_session(p, T, {"title": "a"})
    assert _ops(p) == [{"op": "session.patch", "patch": {"title": "a"}}]
    assert p.sent.title == "a"


def test_the_run_state_follows_asks_turn_and_failure() -> None:
    p = _p(opened=False)
    assert state.run_state(p) == "idle"
    p.failed = True
    assert state.run_state(p) == "error"
    p.main.turn_id = "t1"
    assert state.run_state(p) == "working"
    p.asks["approval:1"] = AskTrack(block_id=None, own=False)
    assert state.run_state(p) == "needs_you"


def test_block_ids_count_per_turn_over_every_part() -> None:
    thread = Thread("turn-", turn_id="t1")
    assert [state.block_id(thread), state.block_id(thread, "ask"), state.block_id(thread)] == [
        "t1:b1",
        "t1:ask2",
        "t1:b3",
    ]


def test_find_tool_and_newest_tool_named() -> None:
    thread = Thread("turn-")
    thread.tools = [
        OpenTool("b1", "c1", "read", "", True),
        OpenTool("", "c2", "read", "", False),
        OpenTool("b3", "c3", "grep", "", True),
    ]
    assert state.find_tool(thread, "c2", "ignored") == 1
    assert state.find_tool(thread, "", "read") == 0
    assert state.find_tool(thread, "zz", "read") == -1
    assert state.newest_tool_named(thread, "read") is thread.tools[0]
    assert state.newest_tool_named(thread, "none") is None


def test_patch_from_reply_reads_this_session_only() -> None:
    p = _p(opened=False)
    mine = {"id": SID, "name": "renamed", "model": "m2", "interaction_mode": "autopilot"}
    state.patch_from_reply(p, T, {"session": {**mine, "id": "other"}})
    state.patch_from_reply(p, T, {"state": {"session": mine}})
    patch = {"title": "renamed", "model": "m2", "mode": "autopilot"}
    assert _ops(p) == [{"op": "session.patch", "patch": patch}]


def test_usage_summary() -> None:
    result = {"usage": {"summary": {"prompt_tokens": 9, "completion_tokens": 2}}}
    assert state.usage_summary(result) == {"tokIn": 9, "tokOut": 2}
    assert state.usage_summary({"usage": {"summary": {"prompt_tokens": "9"}}}) is None
    assert state.usage_summary({}) is None


# -- turns -------------------------------------------------------------------


def test_open_and_close_a_turn_of_the_session() -> None:
    p = _p(opened=False)
    p.pending_user = "fit"
    assert turn.ensure_turn(p, p.main, T) == "turn-1"
    turn.close_turn(p, p.main, T, "failed", {"tokIn": 1, "tokOut": 0})
    assert _ops(p) == [
        {"op": "turn.open", "turn": {"id": "turn-1", "user": "fit"}},
        {"op": "session.patch", "patch": {"state": "working"}},
        {
            "op": "turn.close",
            "turnId": "turn-1",
            "status": "failed",
            "usage": {"tokIn": 1, "tokOut": 0},
        },
        {"op": "session.patch", "patch": {"state": "error"}},
    ]
    turn.close_turn(p, p.main, T, "done")
    assert _ops(p) == []
    assert turn.ensure_turn(p, p.main, T) == "turn-2"


def test_closing_the_session_turn_expires_open_asks() -> None:
    p = _p()
    p.asks = {"approval:1": AskTrack("t1:tool:c1", False), "question:2": AskTrack(None, True)}
    turn.close_turn(p, p.main, T, "stopped")
    assert _ops(p) == [
        {"op": "ask.resolve", "askId": "approval:1", "state": "expired"},
        {"op": "block.close", "blockId": "t1:tool:c1", "state": "stopped"},
        {"op": "ask.resolve", "askId": "question:2", "state": "expired"},
        {"op": "turn.close", "turnId": "t1", "status": "stopped"},
        {"op": "session.patch", "patch": {"state": "idle"}},
    ]
    assert p.asks == {}


def test_a_child_turn_carries_its_task_and_leaves_the_session_alone() -> None:
    p = _p()
    child = Thread("kid:t", task_id="a1")
    turn.open_turn(p, child, T, "", "task text")
    turn.close_turn(p, child, T, "done")
    assert _ops(p) == [
        {"op": "turn.open", "turn": {"id": "kid:t1", "user": "task text", "taskId": "a1"}},
        {"op": "turn.close", "turnId": "kid:t1", "status": "done"},
    ]


def test_text_and_thinking_stream_into_one_block_each() -> None:
    p = _p()
    turn.append_thinking(p, p.main, T, "hm ")
    turn.append_thinking(p, p.main, T, "ok")
    turn.append_text(p, p.main, T, "an")
    turn.append_text(p, p.main, T, "swer")
    turn.append_text(p, p.main, T, "")
    turn.end_text(p, p.main, T)
    turn.end_text(p, p.main, T)
    assert _ops(p) == [
        {
            "op": "block.add",
            "block": {"id": "t1:b1", "turnId": "t1", "kind": "thinking", "body": "hm "},
        },
        {"op": "block.patch", "blockId": "t1:b1", "append": "ok"},
        {"op": "block.close", "blockId": "t1:b1", "state": "ok"},
        {"op": "block.add", "block": {"id": "t1:b2", "turnId": "t1", "kind": "text", "body": "an"}},
        {"op": "block.patch", "blockId": "t1:b2", "append": "swer"},
        {"op": "block.close", "blockId": "t1:b2", "state": "ok"},
    ]
    assert p.main.spoke is True


def test_end_thinking_carries_a_summary() -> None:
    p = _p()
    turn.append_thinking(p, p.main, T, "x")
    turn.end_thinking(p, p.main, T, "planned the fit")
    close = _ops(p)[1]
    assert close == {
        "op": "block.close",
        "blockId": "t1:b1",
        "state": "ok",
        "patch": {"summary": "planned the fit"},
    }


def test_one_context_line_per_turn() -> None:
    p = _p()
    turn.set_context(p, p.main, T, {"tools": "31/125 tools", "skills": ""}, "why")
    turn.set_context(p, p.main, T, {"tools": "31/125 tools"}, "again")
    turn.set_context(p, p.main, T, {"passages": "3 passages"}, "")
    block = {
        "id": "t1:b1",
        "turnId": "t1",
        "kind": "context",
        "state": "ok",
        "summary": "31/125 tools",
        "body": "why",
    }
    patch = {"summary": "3 passages · 31/125 tools"}
    assert _ops(p) == [
        {"op": "block.add", "block": block},
        {"op": "block.patch", "blockId": "t1:b1", "patch": patch},
    ]


def test_notice_error_and_bridge_exit() -> None:
    p = _p()
    turn.add_notice(p, p.main, T, "")
    turn.add_notice(p, p.main, T, "context compacted")
    turn.add_error(p, p.main, T, {"kind": "auth"}, "not signed in", "run r4 login")
    turn.bridge_exit(p, T, 2)
    ops = _ops(p)
    assert ops[0]["block"] == {
        "id": "t1:b1",
        "turnId": "t1",
        "kind": "notice",
        "state": "ok",
        "summary": "context compacted",
    }
    assert ops[1]["block"]["body"] == "run r4 login" and ops[1]["block"]["state"] == "failed"
    assert ops[2]["block"]["summary"] == "R4 bridge exited (code 2)"
    assert ops[2]["block"]["error"] == {"kind": "bridge_exit"}
    assert ops[3:] == [
        {"op": "turn.close", "turnId": "t1", "status": "failed"},
        {"op": "session.patch", "patch": {"state": "error"}},
    ]
    idle = _p(opened=False)
    turn.bridge_exit(idle, T, None)
    assert _ops(idle) == [{"op": "session.patch", "patch": {"state": "error"}}]


# -- errors ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "want"),
    [
        ({"type": "RateLimitError", "message": "slow down"}, {"kind": "rate_limit"}),
        (
            {"type": "QuotaRefusedError", "message": "quota.rpm: try again in 20s"},
            {"kind": "rate_limit", "retryAfterS": 20},
        ),
        ({"type": "APIError", "message": "HTTP 429"}, {"kind": "rate_limit"}),
        ({"type": "APIError", "message": "retry after 1.5 seconds"}, {"kind": "model"}),
        (
            {"message": "Too Many Requests, retry in 1.5s"},
            {"kind": "rate_limit", "retryAfterS": 1.5},
        ),
        ({"type": "AuthenticationError", "message": "x"}, {"kind": "auth"}),
        ({"message": "401 Unauthorized"}, {"kind": "auth"}),
        ({"type": "R4TimeoutError", "message": ""}, {"kind": "timeout"}),
        ({"message": "request timed out"}, {"kind": "timeout"}),
        ({"type": "PermissionError", "message": "x"}, {"kind": "policy"}),
        ({"message": "blocked by policy"}, {"kind": "policy"}),
        ({"type": "ValueError", "message": "boom"}, {"kind": "model"}),
        ({}, {"kind": "model"}),
    ],
)
def test_classify_error(error: dict, want: dict) -> None:
    assert classify_error(error) == want


def test_retry_after_of() -> None:
    assert retry_after_of("try again in 20s") == 20
    assert retry_after_of("Retry after 7 seconds") == 7
    assert retry_after_of("no delay named") is None


# -- the legacy event table --------------------------------------------------


def _event(p: Projection, event_type: str, message: str = "", /, **data: Any) -> None:
    events.EVENT_HANDLERS[event_type](p, p.main, T, data, message)


def test_the_table_names_the_sixteen_legacy_events() -> None:
    assert sorted(events.EVENT_HANDLERS) == sorted(
        [
            "turn_opened",
            "thinking",
            "tool_selection",
            "response_start",
            "response_chunk",
            "response_done",
            "reasoning_delta",
            "reasoning_done",
            "tool_call",
            "tool_result",
            "tool_blocked",
            "tools_disabled",
            "context_compact",
            "agent_spawn",
            "agent_result",
            "error",
        ]
    )


def test_thinking_is_surfaced_for_two_kinds_only() -> None:
    p = _p()
    _event(p, "thinking", "Processing", kind="progress")
    _event(p, "thinking", "", kind="context_pack", n=1)
    _event(p, "thinking", "", kind="context_pack", n=3)
    _event(p, "thinking", "Small model: plan in steps\nmore", kind="model_scale")
    ops = _ops(p)
    assert ops[0]["block"]["summary"] == "1 passage"
    assert ops[1]["patch"] == {"summary": "3 passages"}
    assert ops[2]["block"] == {
        "id": "t1:b2",
        "turnId": "t1",
        "kind": "notice",
        "state": "ok",
        "summary": "Small model: plan in steps",
    }


def test_tool_selection_writes_the_context_line() -> None:
    p = _p()
    _event(
        p,
        "tool_selection",
        "why",
        callable_tools=31,
        wire_tools=125,
        selected_skills=["code", 3, "fit"],
    )
    _event(
        p,
        "tool_selection",
        "why",
        candidate_tools=31,
        available_tools=125,
        selected_skills=["code", "fit"],
    )
    ops = _ops(p)
    assert len(ops) == 1
    assert ops[0]["block"]["summary"] == "skills code, fit · 31/125 tools"
    assert ops[0]["block"]["body"] == "why"


@pytest.mark.parametrize(
    ("data", "want"),
    [
        ({"callable_tools": 0, "candidate_tools": 31, "wire_tools": 125}, "0/125 tools"),
        ({"callable_tools": 31, "wire_tools": 0, "available_tools": 125}, "31/0 tools"),
    ],
)
def test_tool_selection_preserves_explicit_zero_counts(data: dict[str, Any], want: str) -> None:
    p = _p()
    _event(p, "tool_selection", **data)
    assert _ops(p)[0]["block"]["summary"] == want


@pytest.mark.parametrize("primary", [{}, {"callable_tools": None, "wire_tools": None}])
def test_tool_selection_falls_back_for_absent_or_null_counts(primary: dict[str, Any]) -> None:
    p = _p()
    _event(p, "tool_selection", **primary, candidate_tools=31, available_tools=125)
    assert _ops(p)[0]["block"]["summary"] == "31/125 tools"


def test_a_round_that_streamed_is_not_printed_twice() -> None:
    p = _p()
    _event(p, "response_start")
    _event(p, "response_chunk", "")
    _event(p, "response_chunk", "streamed")
    _event(p, "response_done", "streamed")
    _event(p, "response_start")
    _event(p, "response_done", "whole")
    assert [(op["op"], op.get("block", {}).get("body")) for op in _ops(p)] == [
        ("block.add", "streamed"),
        ("block.close", None),
        ("block.add", "whole"),
        ("block.close", None),
    ]


def test_reasoning_notices_and_errors() -> None:
    p = _p()
    _event(p, "reasoning_delta", "hm")
    _event(p, "reasoning_done")
    _event(p, "tools_disabled", "tools are off\nmore")
    _event(p, "context_compact", "")
    _event(p, "error", "Error executing python_exec: boom")
    _event(p, "error", "401 Unauthorized\ntrace")
    ops = _ops(p)
    assert [op["op"] for op in ops] == [
        "block.add",
        "block.close",
        "block.add",
        "block.add",
        "block.add",
    ]
    assert ops[2]["block"]["summary"] == "tools are off"
    assert ops[3]["block"]["summary"] == "context compacted"
    assert ops[4]["block"]["error"] == {"kind": "auth"}
    assert ops[4]["block"]["summary"] == "401 Unauthorized"


def test_the_table_calls_the_other_modules_with_the_wire_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[Any, ...]] = []

    def record(name: str) -> Any:
        return lambda *args: calls.append((name, *args[1:]))

    monkeypatch.setattr(events.tools, "primary_arg_of", lambda raw: f"arg of {raw}")
    monkeypatch.setattr(events.tools, "tool_start", record("tool_start"))
    monkeypatch.setattr(events.tools, "tool_result", record("tool_result"))
    monkeypatch.setattr(events.tools, "tool_blocked", record("tool_blocked"))
    monkeypatch.setattr(events.agents, "agent_spawn", record("agent_spawn"))
    monkeypatch.setattr(events.agents, "agent_result", record("agent_result"))
    monkeypatch.setattr(events.replies, "turn_opened", record("turn_opened"))
    p = _p()
    main = p.main
    child = Thread("kid:t", task_id="a1")
    _event(p, "tool_call", "m", tool_call_id="c1", name="grep", arguments="{}")
    _event(p, "tool_result", "m", name="grep")
    _event(p, "tool_blocked", "m", name="grep")
    _event(p, "agent_spawn", "m", agent_id="a1")
    _event(p, "agent_result", "m", agent_id="a1")
    _event(p, "turn_opened", "", turn_id="t2")
    events.EVENT_HANDLERS["turn_opened"](p, child, T, {"turn_id": "t3"}, "")
    assert calls == [
        ("tool_start", main, T, "c1", "grep", "arg of {}", ""),
        ("tool_result", main, T, {"name": "grep"}, "m"),
        ("tool_blocked", main, T, {"name": "grep"}, "m"),
        ("agent_spawn", main, T, {"agent_id": "a1"}, "m"),
        ("agent_result", T, {"agent_id": "a1"}, "m"),
        ("turn_opened", T, {"turn_id": "t2"}),
    ]
