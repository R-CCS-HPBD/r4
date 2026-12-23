"""The wire inventory of the native view_op emitter (lane UX-V1).

``view_ops_lines`` must hold the same table as the TypeScript
``BRIDGE_LINES`` (packages/r4-console-core/src/project/lines.ts) and sort
every wire line into the same family and type.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from r4.companion.ui import view_ops_lines as lines
from r4.companion.ui.view_ops_state import WireEntry

REPO = Path(__file__).resolve().parents[2]
LINES_TS = REPO / "packages" / "r4-console-core" / "src" / "project" / "lines.ts"
ROW = re.compile(r'^  "([a-z]+:[A-Za-z_.*]+)": \{ (ops|dropped): ', re.M)


def _ts_rows() -> dict[str, str]:
    """``family:type`` -> ``ops`` or ``dropped``, read from the TypeScript table."""
    return dict(ROW.findall(LINES_TS.read_text(encoding="utf-8")))


def _kind(direction: str, line: dict) -> tuple[str, str, dict]:
    kind = lines.line_kind(WireEntry(at=1, dir=direction, line=line))  # type: ignore[arg-type]
    return kind.family, kind.type, kind.body


def test_the_typescript_table_was_read() -> None:
    rows = _ts_rows()
    # 59 since the idle job-notification row (2026-12-19); every row starts a line.
    assert len(rows) == 59
    assert "reply:*" in rows
    assert rows["event:tool_call"] == "ops"
    assert rows["channel:team_event"] == "dropped"


def test_the_table_has_the_same_keys_as_the_typescript_table() -> None:
    assert sorted(lines.BRIDGE_LINES) == sorted(_ts_rows())


def test_every_row_is_ops_or_dropped_as_in_the_typescript_table() -> None:
    mine = {key: next(iter(row)) for key, row in lines.BRIDGE_LINES.items()}
    assert mine == _ts_rows()


def test_every_row_is_one_non_empty_string() -> None:
    for key, row in lines.BRIDGE_LINES.items():
        assert len(row) == 1, key
        (reason,) = row.values()
        assert isinstance(reason, str) and reason.strip(), key


def test_turn_methods() -> None:
    assert tuple(lines.TURN_METHODS) == ("send_message", "confirm_plan", "dispatch_slash_command")


# -- line_kind: what the bridge wrote ----------------------------------------


def test_an_event_line() -> None:
    event = {"type": "tool_call", "message": "m", "data": {"name": "x"}}
    assert _kind("out", {"event": event}) == ("event", "tool_call", event)


def test_an_event_without_a_type_has_the_type_none_as_text() -> None:
    assert _kind("out", {"event": {"message": "m"}})[:2] == ("event", "None")


def test_an_event_that_is_not_an_object_is_not_an_event() -> None:
    assert _kind("out", {"event": "x"})[:2] == ("unknown", "event")


@pytest.mark.parametrize(
    "channel",
    [
        "approval_request",
        "ask_user_request",
        "turn_stopped",
        "session_title",
        "team_event",
        "project_job_event",
        "worktree_event",
        "search_server_event",
        "session_inbox",
    ],
)
def test_a_channel_line(channel: str) -> None:
    assert _kind("out", {channel: {"id": 3}}) == ("channel", channel, {"id": 3})


def test_a_channel_whose_value_is_not_an_object_has_an_empty_body() -> None:
    assert _kind("out", {"turn_stopped": True}) == ("channel", "turn_stopped", {})


def test_a_channel_key_with_a_falsy_value_is_not_a_channel_line() -> None:
    assert _kind("out", {"turn_stopped": None})[:2] == ("unknown", "turn_stopped")
    assert _kind("out", {"turn_stopped": False, "id": 4})[:2] == ("reply", "")
    assert _kind("out", {"session_title": "", "id": 4})[:2] == ("reply", "")
    assert _kind("out", {"team_event": 0})[:2] == ("unknown", "team_event")


def test_an_empty_object_or_list_is_a_channel_value() -> None:
    assert _kind("out", {"team_event": {}, "id": 4}) == ("channel", "team_event", {})
    assert _kind("out", {"team_event": []}) == ("channel", "team_event", {})


def test_an_event_wins_over_a_channel_and_a_channel_over_an_envelope() -> None:
    both = {"event": {"type": "error"}, "team_event": {"a": 1}}
    assert _kind("out", both)[:2] == ("event", "error")
    mixed = {"team_event": {"a": 1}, "type": "cost", "payload": {}}
    assert _kind("out", mixed)[:2] == ("channel", "team_event")


def test_an_envelope_line() -> None:
    payload = {"version": 1, "text": "x"}
    assert _kind("out", {"type": "thinking_delta", "payload": payload}) == (
        "envelope",
        "thinking_delta",
        payload,
    )


def test_an_envelope_needs_a_string_type_and_an_object_payload() -> None:
    assert _kind("out", {"type": 3, "payload": {}})[:2] == ("unknown", "type")
    assert _kind("out", {"type": "cost", "payload": "x"})[:2] == ("unknown", "type")


def test_a_reply_line_has_no_type_yet_and_the_whole_line_as_body() -> None:
    line = {"id": 7, "ok": True, "result": {}}
    assert _kind("out", line) == ("reply", "", line)
    assert _kind("out", {"id": None})[:2] == ("reply", "")


def test_an_unknown_out_line_is_named_by_its_first_key() -> None:
    line = {"hello": 1, "world": 2}
    assert _kind("out", line) == ("unknown", "hello", line)
    assert _kind("out", {}) == ("unknown", "", {})


# -- line_kind: what the console sent ----------------------------------------


def test_a_request_line() -> None:
    line = {"id": 2, "method": "send_message", "params": {"text": "hi"}}
    assert _kind("in", line) == ("request", "send_message", line)


def test_a_method_that_is_not_a_string_is_not_a_request() -> None:
    assert _kind("in", {"method": 5})[:2] == ("unknown", "method")


@pytest.mark.parametrize("answer", ["approval_response", "ask_user_response"])
def test_an_answer_line(answer: str) -> None:
    body = {"id": 1, "decision": "once"}
    assert _kind("in", {answer: body}) == ("answer", answer, body)


def test_cancel_turn_is_an_answer_with_an_empty_body() -> None:
    assert _kind("in", {"cancel_turn": True}) == ("answer", "cancel_turn", {})


def test_an_answer_key_counts_even_with_a_null_value() -> None:
    assert _kind("in", {"ask_user_response": None}) == ("answer", "ask_user_response", {})


def test_an_unknown_in_line_is_named_by_its_first_key() -> None:
    assert _kind("in", {"hello": 1})[:2] == ("unknown", "hello")
    assert _kind("in", {})[:2] == ("unknown", "")


def test_direction_decides_how_a_line_is_read() -> None:
    line = {"id": 2, "method": "send_message"}
    assert _kind("out", line)[:2] == ("reply", "")
    assert _kind("in", {"event": {"type": "error"}})[:2] == ("unknown", "event")


# -- disposition_of ----------------------------------------------------------


def test_disposition_of_a_named_row() -> None:
    assert lines.disposition_of("event", "tool_call") is lines.BRIDGE_LINES["event:tool_call"]
    assert "dropped" in (lines.disposition_of("channel", "team_event") or {})


def test_requests_and_replies_fall_back_to_their_wildcard_row() -> None:
    assert lines.disposition_of("reply", "set_model") is lines.BRIDGE_LINES["reply:*"]
    assert lines.disposition_of("reply", "?") is lines.BRIDGE_LINES["reply:*"]
    assert lines.disposition_of("request", "list_jobs") is lines.BRIDGE_LINES["request:*"]
    assert lines.disposition_of("reply", "initialize") is lines.BRIDGE_LINES["reply:initialize"]


def test_a_type_nobody_listed_has_no_disposition() -> None:
    assert lines.disposition_of("event", "brand_new") is None
    assert lines.disposition_of("channel", "view_op") is None
    assert lines.disposition_of("unknown", "hello") is None
    assert lines.disposition_of("answer", "other") is None
