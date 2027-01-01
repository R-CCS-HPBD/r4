"""The clock, the inbox and the handoff of a worker turn (ADR-134): pure parts."""

from __future__ import annotations

import json

import pytest

from r4 import worker_handoff
from r4.worker_control import TurnControl, parse_inbox


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


def _control(clock: Clock, limit: float) -> TurnControl:
    control = TurnControl(limit, clock)
    control.start()
    return control


def _item(kind: str, text: str = "") -> dict[str, str]:
    return {"at": "2026-12-22T00:00:00+00:00", "kind": kind, "text": text}


def test_a_long_turn_hears_its_time_twice(clock: Clock) -> None:
    control = _control(clock, 5400)
    assert control.notes() == []

    clock.now += 0.7 * 5400
    first = control.notes()
    assert "27 min" in first[0]
    assert control.notes() == []  # said once

    clock.now += 0.15 * 5400
    assert "handoff" in control.notes()[0]
    assert control.must_close() is False


def test_a_long_turn_has_to_close_before_it_is_cut_off(clock: Clock) -> None:
    control = _control(clock, 5400)
    clock.now += 0.95 * 5400

    assert "no more tool calls" in control.notes()[-1]
    assert (control.must_close(), control.notes(), control.expired()) == (True, [], False)

    clock.now = 1000 + 5400
    assert control.expired() is True


def test_a_round_that_ran_past_both_notices_says_only_the_later_one(clock: Clock) -> None:
    control = _control(clock, 5400)
    clock.now += 0.9 * 5400

    said = control.notes()

    assert len(said) == 1
    assert "Finish the edit in hand" in said[0]


def test_a_short_turn_is_never_closed_early(clock: Clock) -> None:
    control = _control(clock, 60)
    clock.now += 59

    assert (control.notes(), control.must_close(), control.expired()) == ([], False, False)


def test_a_message_is_handed_over_once_and_marked_delivered(clock: Clock) -> None:
    control = _control(clock, 900)
    control.feed([_item("tell", "use x.py")])
    assert control.received[0]["delivered"] is False

    assert control.notes() == ["[message from the orchestrator] use x.py"]
    control.feed([_item("tell", "use x.py")])  # the inbox is read again from the start

    assert control.notes() == []
    assert [row["delivered"] for row in control.received] == [True]


def test_stop_leaves_time_for_a_handoff_then_cancels(clock: Clock) -> None:
    control = _control(clock, 5400)
    control.feed([_item("stop", "wrong file")])

    said = control.notes()
    assert "wrong file" in said[0]
    assert (control.stopping, control.must_close(), control.expired()) == (True, False, False)
    clock.now += 180
    assert control.must_close() is True
    clock.now += 120
    assert control.expired() is True


def test_stop_never_makes_a_turn_longer(clock: Clock) -> None:
    control = _control(clock, 900)
    clock.now += 880
    control.feed([_item("stop")])
    clock.now += 20

    assert control.expired() is True


def test_stop_now_ends_the_turn_at_once(clock: Clock) -> None:
    control = _control(clock, 5400)
    control.feed([_item("stop_now")])

    assert (control.expired(), control.stopping) == (True, True)


def test_the_inbox_skips_what_it_cannot_read() -> None:
    lines = ["not json", json.dumps(["tell"]), json.dumps({"kind": "delete"})]
    lines.append(json.dumps(_item("tell", "ok")))

    assert parse_inbox("\n".join(lines)) == [_item("tell", "ok")]


def _block(data: object) -> str:
    return f"I did it.\n\n```handoff\n{json.dumps(data)}\n```\n"


def test_the_handoff_is_read_and_taken_out_of_the_text() -> None:
    summary, handoff = worker_handoff.split(
        _block({"state": "partial", "remaining": ["add the test"], "findings": "a.py:3 is shared"})
    )

    assert summary == "I did it."
    assert handoff == {
        "state": "partial",
        "done": [],
        "failed": [],
        "remaining": ["add the test"],
        "findings": ["a.py:3 is shared"],
        "blockers": [],
    }


@pytest.mark.parametrize("data", [{"state": "finished"}, {}, ["done"]])
def test_an_unreadable_handoff_is_none_and_stays_in_the_text(data: object) -> None:
    answer = _block(data)

    assert worker_handoff.split(answer) == (answer, None)


def test_the_handoff_is_bounded() -> None:
    _text, handoff = worker_handoff.split(_block({"state": "done", "done": ["x" * 9000] * 50}))

    assert handoff is not None
    assert len(handoff["done"]) == worker_handoff.MAX_ITEMS
    assert {len(row) for row in handoff["done"]} == {worker_handoff.ITEM_CHARS}


def test_the_example_in_the_instructions_is_itself_readable() -> None:
    _text, handoff = worker_handoff.split(worker_handoff.INSTRUCTIONS)

    assert handoff is not None
    assert handoff["state"] == "done"


def test_a_line_separator_inside_a_message_does_not_cut_it() -> None:
    line = json.dumps(_item("stop", "a\u2028b"), ensure_ascii=False)

    assert parse_inbox(line + "\n") == [_item("stop", "a\u2028b")]


def test_what_arrives_after_the_turn_is_noted_and_does_not_stop_it(clock: Clock) -> None:
    control = _control(clock, 900)
    control.note_late([_item("stop")])

    assert (control.stopping, control.received[0]["delivered"]) == (False, False)


def test_a_handoff_that_cannot_be_written_or_is_nested_too_deep_costs_nothing() -> None:
    _text, handoff = worker_handoff.split(_block({"state": "done", "findings": ["\ud83d x"]}))
    deep = '```handoff\n{"state": "done", "findings": ' + "[" * 100_000 + "\n```"

    assert handoff is not None
    handoff["findings"][0].encode("utf-8")
    assert worker_handoff.split(deep) == (deep, None)


def test_an_entry_is_one_line() -> None:
    _text, handoff = worker_handoff.split(_block({"state": "done", "done": ["a\n  issues  none"]}))

    assert handoff is not None
    assert handoff["done"] == ["a issues none"]


def test_a_turn_waits_for_a_helper_until_its_closing_answer_is_due(clock: Clock) -> None:
    control = _control(clock, 5400)
    assert control.may_wait() is True

    clock.now += 0.95 * 5400

    assert (control.may_wait(), control.wait_over()) == (False, True)


def test_a_message_ends_the_wait_for_a_helper(clock: Clock) -> None:
    control = _control(clock, 60)
    control.feed([_item("tell", "use x.py")])

    assert (control.may_wait(), control.wait_over(), control.closed) == (False, True, False)


def test_a_stop_that_was_heard_ends_the_wait_for_a_helper(clock: Clock) -> None:
    """The answer to it is the last one, also once its closing answer is due."""
    control = _control(clock, 5400)
    control.feed([_item("stop", "")])
    assert (control.may_wait(), control.wait_over()) == (False, True)

    control.notes()

    assert (control.time_to_wait(), control.may_wait(), control.wait_over()) == (False,) * 3
    clock.now += 200
    assert control.wait_over() is False


def test_a_short_turn_stops_waiting_before_it_is_cut_off(clock: Clock) -> None:
    """It has no closing answer: it ends out of time with the one it has."""
    control = _control(clock, 60)
    clock.now += 58

    assert (control.may_wait(), control.wait_over()) == (False, False)
    assert (control.closed, control.expired()) == (True, False)
