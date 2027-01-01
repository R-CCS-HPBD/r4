"""Turn start and end of the native view_op emitter (lane UX-V1, task
v1-04). Reference: the turn half of
packages/r4-console-core/src/project/session.ts.
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.ui import view_ops_replies as replies
from r4.companion.ui.view_ops_state import (
    AskTrack,
    Projection,
    SentSession,
    UsageTrack,
    create_projection,
)
from r4.companion.ui.view_ops_turn import append_text, open_turn

SID = "s1"
T = 1000
IDLE = {"op": "session.patch", "patch": {"state": "idle"}}
WORKING = {"op": "session.patch", "patch": {"state": "working"}}
ERROR = {"op": "session.patch", "patch": {"state": "error"}}


def _idle() -> Projection:
    """A projection whose session is known and has no open turn."""
    p = create_projection()
    p.sid = SID
    p.sent = SentSession(title="title", model="m1", mode="chat", ctxPct=0, state="idle")
    return p


def _p() -> Projection:
    """The same with the session's turn ``t1`` open and no ops yet."""
    p = _idle()
    open_turn(p, p.main, T, "t1", "hi")
    p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq", "at")} for op in p.out]
    p.out = []
    return plain


def _state(prompt: int, completion: int, **session: Any) -> dict[str, Any]:
    """The ``state`` a turn reply carries: this session and its usage."""
    read_model = {"id": SID, "name": "title", "model": "m1", "interaction_mode": "chat", **session}
    summary = {"prompt_tokens": prompt, "completion_tokens": completion}
    return {"session": read_model, "usage": {"summary": summary}}


# -- turn_request / turn_opened ----------------------------------------------


@pytest.mark.parametrize(
    ("params", "want"),
    [
        ({"text": "fit the picks"}, "fit the picks"),
        ({"command": "/compact"}, "/compact"),
        ({"text": "", "command": "/clear"}, "/clear"),
        ({"text": "words", "command": "/x"}, "words"),
        ({"text": 5}, ""),
        ({}, ""),
    ],
)
def test_a_turn_request_keeps_the_user_line(params: dict, want: str) -> None:
    p = _idle()
    p.stopped = True
    replies.turn_request(p, params)
    assert p.pending_user == want
    assert p.stopped is False
    assert p.out == []


def test_turn_opened_opens_the_turn_with_the_pending_user_line() -> None:
    p = _idle()
    p.pending_user = "fit the picks"
    replies.turn_opened(p, T, {"turn_id": "t9"})
    assert _ops(p) == [{"op": "turn.open", "turn": {"id": "t9", "user": "fit the picks"}}, WORKING]
    assert p.main.turn_id == "t9" and p.pending_user is None


def test_turn_opened_without_an_id_makes_one_up() -> None:
    p = _idle()
    replies.turn_opened(p, T, {})
    assert _ops(p)[0] == {"op": "turn.open", "turn": {"id": "turn-1", "user": ""}}


def test_turn_opened_does_nothing_while_a_turn_is_open() -> None:
    p = _p()
    p.pending_user = "queued"
    replies.turn_opened(p, T, {"turn_id": "t2"})
    assert _ops(p) == []
    assert p.main.turn_id == "t1" and p.pending_user == "queued"


# -- cost_envelope -----------------------------------------------------------


def test_cost_patches_the_context_gauge_and_the_model() -> None:
    p = _idle()
    payload = {"context_used_tokens": 12800, "context_limit_tokens": 128000, "model": "m2"}
    replies.cost_envelope(p, T, payload)
    assert _ops(p) == [{"op": "session.patch", "patch": {"ctxPct": 10, "model": "m2"}}]
    assert p.main.usage is None
    replies.cost_envelope(p, T, payload)
    assert _ops(p) == []


@pytest.mark.parametrize(
    ("used", "limit", "want"),
    [(1, 8, 13), (5, 1000, 1), (4, 1000, 0), (25, 1000, 3), (1000, 1000, 100), (15, 1000, 2)],
)
def test_the_context_gauge_rounds_half_up(used: int, limit: int, want: int) -> None:
    p = _idle()
    p.sent.ctxPct = -1
    replies.cost_envelope(p, T, {"context_used_tokens": used, "context_limit_tokens": limit})
    patch = _ops(p)[0]["patch"]
    assert patch == {"ctxPct": want}
    assert isinstance(patch["ctxPct"], int)


@pytest.mark.parametrize("limit", [0, None, "128000", -5])
def test_no_gauge_without_a_limit(limit: object) -> None:
    p = _idle()
    payload = {"context_used_tokens": 50, "context_limit_tokens": limit, "model": ""}
    replies.cost_envelope(p, T, payload)
    assert _ops(p) == []


def test_cost_tracks_the_turn_usage_from_the_session_totals() -> None:
    p = _p()
    first = {
        "total_tokens": 50000,
        "turn_tokens": 3000,
        "cost_usd_total": 0.5,
        "cost_usd_turn": 0.125,
        "price_known": True,
    }
    replies.cost_envelope(p, T, first)
    assert p.main.usage == UsageTrack(
        base_tokens=47000, base_cost=0.375, tokens=3000, cost=0.125, priced=True
    )
    second = {
        "total_tokens": 58000,
        "turn_tokens": 8000,
        "cost_usd_total": 0.75,
        "cost_usd_turn": 0.25,
    }
    replies.cost_envelope(p, T, second)
    assert p.main.usage == UsageTrack(
        base_tokens=47000, base_cost=0.375, tokens=11000, cost=0.375, priced=False
    )
    assert _ops(p) == []


def test_price_known_must_be_true() -> None:
    p = _p()
    replies.cost_envelope(p, T, {"total_tokens": 10, "turn_tokens": 10, "price_known": "yes"})
    assert p.main.usage is not None and p.main.usage.priced is False


# -- usage_of_turn -----------------------------------------------------------


def test_usage_is_the_split_between_two_state_replies() -> None:
    p = _p()
    p.usage_base = {"tokIn": 1000, "tokOut": 200}
    usage = replies.usage_of_turn(p, {"state": _state(1900, 260)}, 0)
    assert usage == {"tokIn": 900, "tokOut": 60}
    assert p.usage_base == {"tokIn": 1900, "tokOut": 260}


def test_without_a_split_the_whole_count_is_tok_in() -> None:
    p = _p()
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=45150, cost=0.0169, priced=True)
    assert replies.usage_of_turn(p, {}, 1) == {
        "tokIn": 45150,
        "tokOut": 0,
        "cost": 0.0169,
        "cited": 1,
    }


def test_no_usage_when_the_wire_gave_none() -> None:
    p = _p()
    assert replies.usage_of_turn(p, {}, 3) is None
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=0, cost=0.5, priced=True)
    assert replies.usage_of_turn(p, {}, 0) is None


def test_a_first_state_reply_sets_the_base_and_gives_no_split() -> None:
    p = _p()
    assert replies.usage_of_turn(p, {"state": _state(500, 50)}, 0) is None
    assert p.usage_base == {"tokIn": 500, "tokOut": 50}


def test_a_split_of_zero_falls_back_to_the_tracked_total() -> None:
    p = _p()
    p.usage_base = {"tokIn": 500, "tokOut": 50}
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=77)
    # Unknown and free prices never add a synthetic cost field.
    usage = {"tokIn": 77, "tokOut": 0}
    assert replies.usage_of_turn(p, {"state": _state(500, 50)}, 0) == usage


def test_the_split_wins_over_the_tracked_total_and_keeps_the_cost() -> None:
    p = _p()
    p.usage_base = {"tokIn": 100, "tokOut": 10}
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=999, cost=0.0000125, priced=True)
    usage = replies.usage_of_turn(p, {"state": _state(150, 30)}, 2)
    assert usage == {"tokIn": 50, "tokOut": 20, "cost": 0.000013, "cited": 2}


def test_an_unpriced_turn_and_a_turn_with_no_cost_line_have_no_cost() -> None:
    p = _p()
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=10, cost=0.5, priced=False)
    usage = replies.usage_of_turn(p, {}, 0)
    assert usage == {"tokIn": 10, "tokOut": 0}
    free = _p()
    free.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=10, cost=0, priced=True)
    assert replies.usage_of_turn(free, {}, 0) == {"tokIn": 10, "tokOut": 0}
    split = _p()
    split.usage_base = {"tokIn": 10, "tokOut": 5}
    assert replies.usage_of_turn(split, {"state": _state(30, 9)}, 0) == {"tokIn": 20, "tokOut": 4}


# -- turn_done ---------------------------------------------------------------


def test_a_reply_closes_the_turn_that_streamed_its_answer() -> None:
    p = _p()
    append_text(p, p.main, T, "streamed answer")
    _ops(p)
    replies.turn_done(p, T + 9, {"response": "streamed answer", "state": _state(10, 5)})
    assert _ops(p) == [{"op": "turn.close", "turnId": "t1", "status": "done"}, IDLE]
    assert p.main.turn_id is None


def test_a_turn_that_streamed_nothing_prints_the_response() -> None:
    p = _p()
    p.usage_base = {"tokIn": 0, "tokOut": 0}
    replies.turn_done(p, T, {"response": "whole answer", "state": _state(40, 2)})
    block = {"id": "t1:b1", "turnId": "t1", "kind": "text", "body": "whole answer"}
    assert _ops(p) == [
        {"op": "block.add", "block": block},
        {"op": "turn.close", "turnId": "t1", "status": "done", "usage": {"tokIn": 40, "tokOut": 2}},
        IDLE,
    ]


def test_a_reply_with_no_turn_open_opens_one_for_its_response() -> None:
    p = _idle()
    p.pending_user = "/status"
    replies.turn_done(p, T, {"response": "all good"})
    ops = _ops(p)
    assert [op["op"] for op in ops] == [
        "turn.open",
        "session.patch",
        "block.add",
        "turn.close",
        "session.patch",
    ]
    assert ops[0]["turn"] == {"id": "turn-1", "user": "/status"}
    assert ops[2]["block"]["body"] == "all good"
    assert p.pending_user is None


def test_a_method_that_ran_no_turn_only_patches_the_session() -> None:
    p = _idle()
    p.pending_user = "/model m2"
    replies.turn_done(p, T, {"response": "", "state": _state(1, 1, model="m2")})
    assert _ops(p) == [{"op": "session.patch", "patch": {"model": "m2"}}]
    assert p.pending_user is None and p.main.turn_id is None
    replies.turn_done(p, T, {})
    assert _ops(p) == []


def test_citations_become_artifacts_before_the_turn_closes() -> None:
    p = _p()
    append_text(p, p.main, T, "answer [S1]")
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=500)
    _ops(p)
    citations = [
        {"sid": "S1", "artifact_id": "art-1", "title": "travel-time tables"},
        "noise",
        {"sid": "S2"},
    ]
    replies.turn_done(p, T, {"response": "answer [S1]", "citations": citations})
    first = {
        "id": "cite:art-1",
        "kind": "citation",
        "title": "travel-time tables",
        "ref": "S1",
        "producedBy": {"turnId": "t1"},
    }
    second = {
        "id": "cite:S2",
        "kind": "citation",
        "title": "S2",
        "ref": "S2",
        "producedBy": {"turnId": "t1"},
    }
    first_block = {
        "id": "t1:cite2",
        "turnId": "t1",
        "kind": "artifact",
        "state": "ok",
        "summary": "travel-time tables",
        "ref": {"artifactId": "cite:art-1"},
    }
    second_block = {
        "id": "t1:cite3",
        "turnId": "t1",
        "kind": "artifact",
        "state": "ok",
        "summary": "S2",
        "ref": {"artifactId": "cite:S2"},
    }
    usage = {"tokIn": 500, "tokOut": 0, "cited": 2}
    assert _ops(p) == [
        {"op": "artifact.add", "artifact": first},
        {"op": "block.add", "block": first_block},
        {"op": "artifact.add", "artifact": second},
        {"op": "block.add", "block": second_block},
        {"op": "turn.close", "turnId": "t1", "status": "done", "usage": usage},
        IDLE,
    ]


def test_the_reply_keeps_title_model_and_mode_current_after_the_close() -> None:
    p = _p()
    append_text(p, p.main, T, "x")
    _ops(p)
    result = {"response": "x", "state": _state(1, 1, name="renamed", interaction_mode="plan")}
    replies.turn_done(p, T, result)
    assert _ops(p) == [
        {"op": "turn.close", "turnId": "t1", "status": "done"},
        IDLE,
        {"op": "session.patch", "patch": {"title": "renamed", "mode": "plan"}},
    ]


def test_a_cancelled_reply_only_confirms_the_stop() -> None:
    p = _p()
    p.pending_user = "queued"
    replies.turn_done(p, T, {"cancelled": True, "response": "[stopped]"})
    assert _ops(p) == [{"op": "turn.close", "turnId": "t1", "status": "stopped"}, IDLE]
    assert p.pending_user is None


def test_the_reply_after_turn_stopped_never_opens_a_turn() -> None:
    p = _idle()
    p.stopped = True
    p.pending_user = "left over"
    replies.turn_done(p, T, {"response": "[stopped]", "state": _state(1, 1, name="t2")})
    assert _ops(p) == [{"op": "session.patch", "patch": {"title": "t2"}}]
    assert p.stopped is False and p.pending_user is None and p.main.turn_id is None


def test_stopped_is_cleared_by_any_reply() -> None:
    p = _p()
    p.stopped = True
    replies.turn_done(p, T, {"response": "x"})
    assert p.stopped is False
    assert _ops(p)[0] == {"op": "turn.close", "turnId": "t1", "status": "stopped"}


def test_closing_the_turn_expires_its_open_asks() -> None:
    p = _p()
    append_text(p, p.main, T, "x")
    p.asks["approval:1"] = AskTrack(block_id="t1:tool:c1", own=False)
    _ops(p)
    replies.turn_done(p, T, {"response": "x"})
    assert [op["op"] for op in _ops(p)] == [
        "ask.resolve",
        "block.close",
        "turn.close",
        "session.patch",
    ]


# -- turn_failed -------------------------------------------------------------


def test_a_failed_reply_adds_a_typed_error_and_fails_the_turn() -> None:
    p = _p()
    error = {
        "type": "RateLimitError",
        "message": "quota.rpm reached, try again in 20s\ndetails",
        "hint": "Wait, or switch the model.",
    }
    replies.turn_failed(p, T, error)
    block = {
        "id": "t1:b1",
        "turnId": "t1",
        "kind": "error",
        "state": "failed",
        "summary": "quota.rpm reached, try again in 20s",
        "error": {"kind": "rate_limit", "retryAfterS": 20},
        "body": "Wait, or switch the model.",
    }
    assert _ops(p) == [
        {"op": "block.add", "block": block},
        {"op": "turn.close", "turnId": "t1", "status": "failed"},
        ERROR,
    ]
    assert p.failed is True


def test_a_failure_without_a_message_or_a_hint() -> None:
    p = _p()
    replies.turn_failed(p, T, {})
    block = _ops(p)[0]["block"]
    assert block["summary"] == "the request failed"
    assert block["error"] == {"kind": "model"}
    assert "body" not in block


def test_a_failure_with_no_turn_open_opens_one_first() -> None:
    p = _idle()
    p.pending_user = "fit"
    replies.turn_failed(p, T, {"type": "AuthenticationError", "message": "not signed in"})
    ops = _ops(p)
    assert [op["op"] for op in ops] == [
        "turn.open",
        "session.patch",
        "block.add",
        "turn.close",
        "session.patch",
    ]
    assert ops[0]["turn"] == {"id": "turn-1", "user": "fit"}
    assert ops[2]["block"]["error"] == {"kind": "auth"}
    assert ops[4] == ERROR


def test_a_failed_turn_keeps_the_usage_the_cost_lines_gave() -> None:
    p = _p()
    p.usage_base = {"tokIn": 5, "tokOut": 5}
    p.main.usage = UsageTrack(base_tokens=0, base_cost=0, tokens=320, cost=0.002, priced=True)
    replies.turn_failed(p, T, {"message": "boom"})
    close = _ops(p)[1]
    assert close["usage"] == {"tokIn": 320, "tokOut": 0, "cost": 0.002}
    assert p.usage_base == {"tokIn": 5, "tokOut": 5}


def test_a_failure_after_turn_stopped_only_clears_the_flag() -> None:
    p = _idle()
    p.stopped = True
    p.pending_user = "kept"
    replies.turn_failed(p, T, {"message": "cancelled"})
    assert _ops(p) == []
    assert p.stopped is False and p.pending_user == "kept"
