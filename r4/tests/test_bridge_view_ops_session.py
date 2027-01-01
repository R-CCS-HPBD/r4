"""The session snapshot of the native view_op emitter (lane UX-V1, task
v1-03). Reference: the snapshot half of
packages/r4-console-core/src/project/session.ts, and project/history.ts
for the earlier messages (2026-12-25: ``history_turns`` moved to
``view_ops_history``; what it gained is tested in
``test_bridge_view_ops_parity_2026_12_25.py``).
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.ui import view_ops
from r4.companion.ui import view_ops_history as history
from r4.companion.ui import view_ops_session as session
from r4.companion.ui.view_ops_state import (
    MAIN_KEY,
    AskTrack,
    ChildLog,
    PendingRequest,
    Projection,
    SentSession,
    TaskTrack,
    Thread,
    WireEntry,
    create_projection,
)
from r4.companion.ui.view_ops_turn import open_turn

T = 5000


def _result(**session_fields: Any) -> dict[str, Any]:
    state = {
        "id": "s1",
        "name": "fixture session",
        "model": "fixture-model",
        "interaction_mode": "plan",
        "venue": "local",
        **session_fields,
    }
    return {"session": state, "config": {"project_id": "proj-a"}, "messages": []}


# -- history_turns -----------------------------------------------------------


def test_no_messages_no_turns() -> None:
    assert history.history_turns([], T) == []
    assert history.history_turns(None, T) == []
    assert history.history_turns("text", T) == []
    assert history.history_turns({"role": "user"}, T) == []


def test_a_user_message_starts_a_turn_and_assistant_messages_are_its_blocks() -> None:
    messages = [
        {"role": "user", "content": "first question", "metadata": {"turn_id": "tA"}},
        {"role": "assistant", "content": "part one"},
        {"role": "assistant", "content": "part two"},
        {"role": "user", "content": "second question"},
        {"role": "assistant", "content": "answer"},
    ]
    turns = history.history_turns(messages, T)
    assert turns == [
        {
            "id": "tA",
            "user": "first question",
            "status": "done",
            "startedAt": T,
            "endedAt": T,
            "blocks": [
                {
                    "id": "tA:b1",
                    "kind": "text",
                    "state": "ok",
                    "body": "part one",
                    "startedAt": T,
                    "endedAt": T,
                },
                {
                    "id": "tA:b2",
                    "kind": "text",
                    "state": "ok",
                    "body": "part two",
                    "startedAt": T,
                    "endedAt": T,
                },
            ],
        },
        {
            "id": "history-2",
            "user": "second question",
            "status": "done",
            "startedAt": T,
            "endedAt": T,
            "blocks": [
                {
                    "id": "history-2:b1",
                    "kind": "text",
                    "state": "ok",
                    "body": "answer",
                    "startedAt": T,
                    "endedAt": T,
                }
            ],
        },
    ]


def test_a_history_that_starts_with_the_assistant_gets_a_turn_with_no_user_line() -> None:
    turns = history.history_turns([{"role": "assistant", "content": "hello"}], T)
    assert len(turns) == 1
    assert turns[0]["id"] == "history-1" and turns[0]["user"] == ""
    assert turns[0]["blocks"][0]["id"] == "history-1:b1"


def test_other_roles_empty_answers_and_non_objects_are_skipped() -> None:
    """2026-12-25 (parity row G16): a ``system`` message is no longer one
    of the skipped roles (it is a notice of its turn), and a blank answer
    is skipped as an empty one is."""
    messages = [
        "noise",
        {"role": "system", "content": ""},
        {"role": "user", "content": "q"},
        {"role": "tool", "content": "raw"},
        {"role": "assistant", "content": ""},
        {"role": "assistant", "content": " \n\t"},
        {"role": "assistant", "content": None},
        {"role": "assistant", "content": ["list"]},
        None,
    ]
    turns = history.history_turns(messages, T)
    assert [turn["id"] for turn in turns] == ["history-1"]
    assert turns[0]["blocks"] == []


@pytest.mark.parametrize("metadata", [None, {}, {"turn_id": ""}, {"turn_id": 7}, "x"])
def test_a_user_message_without_a_turn_id_gets_a_counted_id(metadata: object) -> None:
    messages = [
        {"role": "user", "content": "a", "metadata": {"turn_id": "t1"}},
        {"role": "user", "content": "b", "metadata": metadata},
    ]
    assert [turn["id"] for turn in history.history_turns(messages, T)] == ["t1", "history-2"]


def test_user_content_that_is_not_a_string_is_an_empty_user_line() -> None:
    assert history.history_turns([{"role": "user", "content": 5}], T)[0]["user"] == ""


# -- reset_for ---------------------------------------------------------------


def _busy() -> Projection:
    p = create_projection()
    p.sid = "old"
    p.seq = 7
    open_turn(p, p.main, T, "t1", "hi")
    p.children["kid"] = ChildLog(thread=Thread("kid:t", task_id="a1"))
    p.task_of_child["kid"] = "a1"
    p.tasks["a1"] = TaskTrack(block_id=None, started_at=T)
    p.asks["approval:1"] = AskTrack(block_id=None, own=False)
    p.approval_args["1"] = {"command": "ls"}
    p.pending_user = "next"
    p.stopped = True
    p.failed = True
    p.pending["3"] = PendingRequest("list_jobs", {})
    p.unknown["event:new"] = 2
    return p


def test_reset_for_forgets_the_pairing_facts() -> None:
    p = _busy()
    seq = p.seq
    session.reset_for(p, "new")
    assert p.sid == "new" and p.seq == 0
    assert p.seq_by_sid == {"old": seq}
    assert p.main == Thread(MAIN_KEY)
    assert (p.children, p.task_of_child, p.tasks, p.asks, p.approval_args) == ({}, {}, {}, {}, {})
    assert p.pending_user is None and p.stopped is False and p.failed is False


def test_reset_for_keeps_pending_requests_and_unknown_counts() -> None:
    p = _busy()
    session.reset_for(p, "new")
    assert p.pending == {"3": PendingRequest("list_jobs", {})}
    assert p.unknown == {"event:new": 2}


def test_a_session_that_is_loaded_again_keeps_counting() -> None:
    p = create_projection()
    session.reset_for(p, "a")
    assert p.seq == 0 and p.seq_by_sid == {}
    p.seq = 12
    session.reset_for(p, "b")
    p.seq = 3
    session.reset_for(p, "a")
    assert p.seq == 12
    assert p.seq_by_sid == {"a": 12, "b": 3}
    session.reset_for(p, "a")
    assert p.seq == 12


# -- session_reply -----------------------------------------------------------


def test_the_first_reply_is_a_snapshot_with_seq_1() -> None:
    p = create_projection()
    session.session_reply(p, T, _result())
    assert p.out == [
        {
            "v": 1,
            "sid": "s1",
            "seq": 1,
            "at": T,
            "op": "session.snapshot",
            "session": {
                "id": "s1",
                "project": "proj-a",
                "venue": "local",
                "title": "fixture session",
                "model": "fixture-model",
                "mode": "plan",
                "ctxPct": 0,
                "state": "idle",
                "detail": "full",
            },
            "turns": [],
            "tasks": [],
            "asks": [],
            "artifacts": [],
        }
    ]
    assert p.sid == "s1"
    assert p.sent == SentSession(
        title="fixture session", model="fixture-model", mode="plan", ctxPct=0, state="idle"
    )


@pytest.mark.parametrize("sid", [None, "", 7, ["s1"]])
def test_a_reply_without_a_session_id_does_nothing(sid: object) -> None:
    p = create_projection()
    session.session_reply(p, T, _result(id=sid))
    session.session_reply(p, T, {})
    session.session_reply(p, T, {"session": "x"})
    assert p.out == [] and p.sid is None and p.seq == 0


def test_a_session_in_a_venue_has_limited_detail() -> None:
    p = create_projection()
    session.session_reply(p, T, _result(venue="cluster-a"))
    snapshot = p.out[0]["session"]
    assert snapshot["venue"] == "cluster-a" and snapshot["detail"] == "limited"


@pytest.mark.parametrize("venue", [None, "", 3])
def test_a_missing_venue_is_local(venue: object) -> None:
    p = create_projection()
    session.session_reply(p, T, _result(venue=venue))
    snapshot = p.out[0]["session"]
    assert snapshot["venue"] == "local" and snapshot["detail"] == "full"


def test_missing_fields_get_their_defaults() -> None:
    p = create_projection()
    session.session_reply(p, T, {"session": {"id": "s2", "interaction_mode": "turbo"}})
    assert p.out[0]["session"] == {
        "id": "s2",
        "project": "",
        "venue": "local",
        "title": "",
        "model": "",
        "mode": "chat",
        "ctxPct": 0,
        "state": "idle",
        "detail": "full",
    }
    assert p.out[0]["turns"] == []
    assert p.usage_base is None


def test_the_messages_become_the_snapshot_turns() -> None:
    p = create_projection()
    result = _result()
    result["messages"] = [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]
    session.session_reply(p, T, result)
    assert p.out[0]["turns"] == history.history_turns(result["messages"], T)
    assert p.out[0]["turns"][0]["blocks"][0]["body"] == "a"


def test_the_usage_summary_is_the_base_of_the_next_turn() -> None:
    p = create_projection()
    p.usage_base = {"tokIn": 1, "tokOut": 1}
    result = _result()
    result["usage"] = {"summary": {"prompt_tokens": 120, "completion_tokens": 30}}
    session.session_reply(p, T, result)
    assert p.usage_base == {"tokIn": 120, "tokOut": 30}
    session.session_reply(p, T, _result())
    assert p.usage_base is None


def test_a_reply_resets_the_projection_and_the_sent_fields() -> None:
    p = _busy()
    p.sent = SentSession(title="old", model="m", mode="plan", ctxPct=40, state="working")
    session.session_reply(p, T, _result(interaction_mode="autopilot"))
    assert p.sid == "s1" and p.main == Thread(MAIN_KEY) and p.asks == {}
    assert p.sent == SentSession(
        title="fixture session", model="fixture-model", mode="autopilot", ctxPct=0, state="idle"
    )
    assert [op["op"] for op in p.out] == ["turn.open", "session.patch", "session.snapshot"]
    assert p.out[-1]["sid"] == "s1" and p.out[-1]["seq"] == 1


def test_loading_the_same_session_again_continues_its_seq() -> None:
    p = create_projection()
    session.session_reply(p, T, _result())
    session.session_reply(p, T, _result(id="s2"))
    session.session_reply(p, T + 1, _result())
    assert [(op["sid"], op["seq"]) for op in p.out] == [("s1", 1), ("s2", 1), ("s1", 2)]
    assert all(op["op"] == "session.snapshot" for op in p.out)


def test_a_pending_plan_in_the_raw_snapshot_becomes_the_stable_plan_ask() -> None:
    request = "Refit every station, then write the report.\nKeep the input files unchanged."
    p = create_projection()
    session.session_reply(
        p,
        T,
        _result(plan_awaiting_confirmation=True, plan_pending_request=request),
    )
    assert [op["op"] for op in p.out] == ["session.snapshot"]
    assert p.out[0]["session"]["state"] == "needs_you"
    assert p.out[0]["asks"] == [
        {
            "id": "plan:s1",
            "kind": "plan",
            "prompt": "Plan awaiting confirmation",
            "preview": request,
            "options": [
                {"id": "execute_auto", "label": "accept — switch to autopilot and run"},
                {"id": "execute_ask", "label": "accept — switch to chat (manual approval) and run"},
                {"id": "keep_planning", "label": "keep planning — revise with the next message"},
            ],
            "allowNote": False,
        }
    ]


def test_an_identical_pending_plan_snapshot_keeps_one_id_and_only_snapshot_ops() -> None:
    p = create_projection()
    result = _result(plan_awaiting_confirmation=True, plan_pending_request="fit the residuals")
    session.session_reply(p, T, result)
    session.session_reply(p, T + 1, result)
    assert [op["op"] for op in p.out] == ["session.snapshot", "session.snapshot"]
    assert [[ask["id"] for ask in op["asks"]] for op in p.out] == [["plan:s1"], ["plan:s1"]]


def test_a_no_plan_snapshot_has_no_ask_and_a_non_boolean_flag_is_not_pending() -> None:
    p = create_projection()
    session.session_reply(
        p,
        T,
        _result(plan_awaiting_confirmation=True, plan_pending_request="fit the residuals"),
    )
    session.session_reply(
        p,
        T + 1,
        _result(plan_awaiting_confirmation=False, plan_pending_request="stale request"),
    )
    session.session_reply(
        p,
        T + 2,
        _result(plan_awaiting_confirmation="true", plan_pending_request="not trusted"),
    )
    session.session_reply(
        p, T + 3, _result(plan_awaiting_confirmation=True, plan_pending_request=None)
    )
    assert [op["asks"] for op in p.out[1:3]] == [[], []]
    assert "preview" not in p.out[-1]["asks"][0]


# -- plan lifecycle on turn requests and replies ------------------------------


def _turn_state(awaiting: object, pending: object, mode: str = "plan") -> dict[str, Any]:
    read_model = {
        "id": "s1",
        "name": "fixture session",
        "model": "fixture-model",
        "interaction_mode": mode,
        "plan_awaiting_confirmation": awaiting,
        "plan_pending_request": pending,
    }
    return {"session": read_model}


def _project_plan_lines(lines: list[tuple[int, str, dict[str, Any]]]) -> list[dict[str, Any]]:
    projection = view_ops.create_projection()
    ops: list[dict[str, Any]] = []
    for at, direction, line in lines:
        ops.extend(view_ops.project(projection, WireEntry(at=at, dir=direction, line=line)))
    assert [op["seq"] for op in ops] == list(range(1, len(ops) + 1))
    return ops


def _plan_ops(ops: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [op for op in ops if op["op"] in {"ask.open", "ask.resolve"}]


def _assert_plan_failure_resolved(ops: list[dict[str, Any]], at: int = 30) -> None:
    assert [(op["op"], op["at"]) for op in _plan_ops(ops)] == [("ask.resolve", at)]
    assert not any(op.get("state") == "needs_you" for op in ops)
    assert not any(op["op"] == "turn.close" and op["status"] == "done" for op in ops)


def _error_block(ops: list[dict[str, Any]]) -> dict[str, Any]:
    return next(
        op["block"] for op in ops if op["op"] == "block.add" and op["block"]["kind"] == "error"
    )


def _request(
    at: int, request_id: int, method: str, **params: Any
) -> tuple[int, str, dict[str, Any]]:
    return at, "in", {"id": request_id, "method": method, "params": params}


def _ok(at: int, request_id: int, result: dict[str, Any]) -> tuple[int, str, dict[str, Any]]:
    return at, "out", {"id": request_id, "ok": True, "result": result}


def _opened(at: int, turn_id: str = "run") -> tuple[int, str, dict[str, Any]]:
    event = {"type": "turn_opened", "message": "", "data": {"turn_id": turn_id}}
    return at, "out", {"event": event}


def _plan_request(pending: str = "fit the residuals") -> list[tuple[int, str, dict[str, Any]]]:
    result = _result(plan_awaiting_confirmation=True, plan_pending_request=pending)
    return [_request(10, 1, "initialize"), _ok(20, 1, result)]


def test_keep_planning_then_the_revised_send_reply_reopens_the_stable_plan_ask() -> None:
    lines = _plan_request()
    lines.extend(
        [
            _request(30, 2, "confirm_plan", action="keep_planning"),
            _ok(40, 2, {"response": "", "state": _turn_state(False, "")}),
            _request(50, 3, "send_message", text="use local velocities"),
            _opened(60, "revise"),
            _ok(70, 3, {"response": "revised", "state": _turn_state(True, "use local velocities")}),
        ]
    )
    lifecycle = _plan_ops(_project_plan_lines(lines))
    assert [(op["op"], op["at"]) for op in lifecycle] == [("ask.resolve", 40), ("ask.open", 70)]
    assert lifecycle[0]["answer"] == "keep_planning"
    assert lifecycle[1]["ask"]["id"] == "plan:s1"
    assert lifecycle[1]["ask"]["preview"] == "use local velocities"


def _assert_plan_failure(
    ops: list[dict[str, Any]], summary: str, body_fragments: tuple[str, ...]
) -> None:
    _assert_plan_failure_resolved(ops)
    failure = _error_block(ops)
    assert failure["summary"] == summary
    for fragment in body_fragments:
        assert fragment in failure["body"]


def test_after_turn_failure_leaves_a_resolved_until_bs_fresh_snapshot() -> None:
    lines = _plan_request()
    lines.extend(
        [
            _request(30, 2, "confirm_plan", action="execute_auto"),
            _opened(40, "execute-turn"),
            (
                50,
                "out",
                {
                    "id": 2,
                    "ok": False,
                    "error": {
                        "message": "another owner saved a newer session; do not send it again",
                        "hint": "Reload this session before continuing.",
                        "data": {
                            "code": "session_conflict",
                            "stage": "after_turn",
                            "session_id": "s1",
                        },
                        "state": _turn_state(True, "fit the residuals"),
                    },
                },
            ),
        ]
    )
    failed = _project_plan_lines(lines)
    _assert_plan_failure(
        failed,
        "another owner saved a newer session; do not send it again",
        (
            "Reload this session before continuing.",
            "session_conflict / after_turn",
            "Reload the session before another plan decision",
        ),
    )

    lines.extend(
        [
            _request(60, 3, "initialize"),
            _ok(
                70,
                3,
                _result(plan_awaiting_confirmation=True, plan_pending_request="owner B's revision"),
            ),
        ]
    )
    fresh = _project_plan_lines(lines)
    _assert_plan_failure_resolved(fresh)
    assert [(ask["id"], ask.get("preview")) for ask in fresh[-1]["asks"]] == [
        ("plan:s1", "owner B's revision")
    ]


def test_before_turn_failure_needs_a_fresh_owner_snapshot_even_for_the_same_request() -> None:
    lines = _plan_request()
    lines.extend(
        [
            _request(30, 2, "confirm_plan", action="execute_ask"),
            (
                40,
                "out",
                {
                    "id": 2,
                    "ok": False,
                    "error": {
                        "message": "a newer session revision exists",
                        "hint": "The new turn was not run.",
                        "data": {
                            "code": "session_conflict",
                            "stage": "before_turn",
                            "session_id": "s1",
                        },
                    },
                },
            ),
        ]
    )
    failed = _project_plan_lines(lines)
    _assert_plan_failure(failed, "a newer session revision exists", ("The new turn was not run.",))

    lines.extend(
        [
            _request(50, 3, "load_session", session_id="s1"),
            _ok(
                60,
                3,
                _result(plan_awaiting_confirmation=True, plan_pending_request="fit the residuals"),
            ),
        ]
    )
    fresh = _project_plan_lines(lines)
    _assert_plan_failure_resolved(fresh)
    assert fresh[-1]["asks"][0]["preview"] == "fit the residuals"


def test_failed_reply_after_cancellation_never_reopens_the_accepted_plan() -> None:
    lines = _plan_request()
    lines.extend(
        [
            _request(30, 2, "confirm_plan", action="execute_auto"),
            _opened(40, "cancel-plan-turn"),
            (45, "out", {"turn_stopped": {}}),
            (
                50,
                "out",
                {
                    "id": 2,
                    "ok": False,
                    "error": {
                        "message": "cancelled, then the save conflicted",
                        "data": {"code": "session_conflict", "stage": "after_turn"},
                    },
                },
            ),
        ]
    )
    ops = _project_plan_lines(lines)
    _assert_plan_failure_resolved(ops)


def test_execute_success_and_cancellation_use_the_owner_snapshot() -> None:
    success = _plan_request()
    success.extend(
        [
            _request(30, 2, "confirm_plan", action="execute_auto"),
            _opened(40),
            _ok(50, 2, {"response": "done", "state": _turn_state(False, "", "autopilot")}),
        ]
    )
    assert [op["op"] for op in _plan_ops(_project_plan_lines(success))] == ["ask.resolve"]

    cancelled = _plan_request()
    cancelled.extend(
        [
            _request(30, 2, "confirm_plan", action="execute_auto"),
            _opened(40),
            (45, "out", {"turn_stopped": {}}),
            _ok(
                50,
                2,
                {
                    "cancelled": True,
                    "response": "(Generation stopped.)",
                    "state": _turn_state(True, "fit the residuals"),
                },
            ),
        ]
    )
    assert [(op["op"], op["at"]) for op in _plan_ops(_project_plan_lines(cancelled))] == [
        ("ask.resolve", 30),
        ("ask.open", 50),
    ]
