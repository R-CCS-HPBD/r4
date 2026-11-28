"""The session snapshot of the native view_op emitter (lane UX-V1, task
v1-03). Reference: the snapshot half of
packages/r4-console-core/src/project/session.ts.
"""

from __future__ import annotations

from typing import Any

import pytest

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
    assert session.history_turns([], T) == []
    assert session.history_turns(None, T) == []
    assert session.history_turns("text", T) == []
    assert session.history_turns({"role": "user"}, T) == []


def test_a_user_message_starts_a_turn_and_assistant_messages_are_its_blocks() -> None:
    messages = [
        {"role": "user", "content": "first question", "metadata": {"turn_id": "tA"}},
        {"role": "assistant", "content": "part one"},
        {"role": "assistant", "content": "part two"},
        {"role": "user", "content": "second question"},
        {"role": "assistant", "content": "answer"},
    ]
    turns = session.history_turns(messages, T)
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
    turns = session.history_turns([{"role": "assistant", "content": "hello"}], T)
    assert len(turns) == 1
    assert turns[0]["id"] == "history-1" and turns[0]["user"] == ""
    assert turns[0]["blocks"][0]["id"] == "history-1:b1"


def test_other_roles_empty_answers_and_non_objects_are_skipped() -> None:
    messages = [
        "noise",
        {"role": "system", "content": "rules"},
        {"role": "user", "content": "q"},
        {"role": "tool", "content": "raw"},
        {"role": "assistant", "content": ""},
        {"role": "assistant", "content": None},
        {"role": "assistant", "content": ["list"]},
        None,
    ]
    turns = session.history_turns(messages, T)
    assert [turn["id"] for turn in turns] == ["history-1"]
    assert turns[0]["blocks"] == []


@pytest.mark.parametrize("metadata", [None, {}, {"turn_id": ""}, {"turn_id": 7}, "x"])
def test_a_user_message_without_a_turn_id_gets_a_counted_id(metadata: object) -> None:
    messages = [
        {"role": "user", "content": "a", "metadata": {"turn_id": "t1"}},
        {"role": "user", "content": "b", "metadata": metadata},
    ]
    assert [turn["id"] for turn in session.history_turns(messages, T)] == ["t1", "history-2"]


def test_user_content_that_is_not_a_string_is_an_empty_user_line() -> None:
    assert session.history_turns([{"role": "user", "content": 5}], T)[0]["user"] == ""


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
    assert p.out[0]["turns"] == session.history_turns(result["messages"], T)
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
