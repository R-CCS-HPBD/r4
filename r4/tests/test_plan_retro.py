"""Fixed-rule plan-run reviews (ADR-127)."""

from __future__ import annotations

import pytest

from r4.teams.plan.retro import (
    FAILURE_REASON_MIN,
    FAILURE_REASON_SHARE,
    MACHINERY_MIN,
    MACHINERY_SHARE,
    STEP_REASON_MIN,
    WASTED_TOKENS_MIN,
    layer,
    review,
)


def agent(
    step: str = "draft",
    *,
    ok: bool = False,
    reason: str = "agent_failed",
    tokens: object = 0,
) -> dict[str, object]:
    return {
        "step": step,
        "ok": ok,
        "reason": "" if ok else reason,
        "usage": {"total_tokens": tokens},
        "model": "test-model",
        "attempt": 1,
    }


def test_empty_review_has_zero_counts_and_no_findings():
    assert review([]) == {
        "calls": 0,
        "ok": 0,
        "failures": {},
        "layers": {},
        "tokens": 0,
        "wasted_tokens": 0,
        "findings": [],
    }


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("cancelled", "machinery"),
        ("agent broker not wired", "machinery"),
        ("broker_error:TimeoutError", "machinery"),
        ("budget_exhausted:tokens", "machinery"),
        ("schema_invalid:missing field", "work"),
        ("empty_output", "work"),
        ("agent_failed", "work"),
    ],
)
def test_layer(reason, expected):
    assert layer(reason) == expected


def test_summary_ignores_markers_and_non_dicts_and_counts_tokens():
    records = [
        agent("one", reason="schema_invalid:missing", tokens=10),
        {"kind": "gate_answer", "step": "ignored", "ok": False, "usage": {"total_tokens": 999}},
        agent("one", reason="schema_invalid:type", tokens=20),
        "not a record",
        agent("two", ok=True, tokens=30),
        agent("two", reason="cancelled", tokens=40),
        agent("three", reason="empty_output", tokens="not numeric"),
        agent("three", reason="agent_failed", tokens=None),
    ]
    result = review(records)
    assert result["calls"] == 6
    assert result["ok"] == 1
    assert result["failures"] == {
        "schema_invalid": 2,
        "cancelled": 1,
        "empty_output": 1,
        "agent_failed": 1,
    }
    assert result["layers"] == {"work": 4, "machinery": 1}
    assert result["tokens"] == 100
    assert result["wasted_tokens"] == 30


def test_dominant_reason_below_count_threshold_has_no_finding():
    result = review([agent("a", reason="empty_output"), agent("b", reason="empty_output")])
    assert not any("Failure reason" in finding for finding in result["findings"])


def test_dominant_reason_below_share_threshold_has_no_finding():
    records = [agent(str(n), reason="empty_output") for n in range(3)]
    records += [agent(str(n + 3), reason=f"work_{n}") for n in range(5)]
    result = review(records)
    assert not any("Failure reason" in finding for finding in result["findings"])


def test_dominant_reason_at_threshold_is_reported():
    count = 4
    total = 10
    assert count >= FAILURE_REASON_MIN
    assert count / total == FAILURE_REASON_SHARE
    records = [agent(str(n), reason="schema_invalid:detail") for n in range(count)]
    records += [agent(str(n + count), reason=f"work_{n}") for n in range(total - count)]
    result = review(records)
    assert any(
        "Failure reason 'schema_invalid'" in finding and "40%" in finding
        for finding in result["findings"]
    )


def test_step_reason_below_and_at_threshold():
    below = review([agent("draft", reason="empty_output") for _ in range(STEP_REASON_MIN - 1)])
    assert not any("Step 'draft' failed" in finding for finding in below["findings"])

    records = [agent("draft", reason="empty_output") for _ in range(STEP_REASON_MIN)]
    records += [agent(f"other-{n}", reason=f"agent_failed:{n}") for n in range(5)]
    at = review(records)
    assert any(
        "Step 'draft' failed 3 times with reason 'empty_output'" in finding
        for finding in at["findings"]
    )


def test_machinery_below_count_and_share_thresholds():
    below_count = review(
        [
            agent("a", reason="cancelled"),
            agent("b", reason="broker_error:TimeoutError"),
        ]
    )
    assert not any(
        "plan's steps are not the cause" in finding for finding in below_count["findings"]
    )

    records = [
        agent("a", reason="cancelled"),
        agent("b", reason="broker_error:TimeoutError"),
        agent("c", reason="budget_exhausted:tokens"),
    ]
    records += [agent(f"work-{n}", reason=f"agent_failed:{n}") for n in range(4)]
    below_share = review(records)
    assert not any(
        "plan's steps are not the cause" in finding for finding in below_share["findings"]
    )


def test_machinery_at_threshold_says_steps_are_not_cause():
    records = [
        agent("a", reason="cancelled"),
        agent("b", reason="broker_error:TimeoutError"),
        agent("c", reason="budget_exhausted:tokens"),
    ]
    records += [agent(f"work-{n}", reason=f"agent_failed:{n}") for n in range(3)]
    assert len(records) == 2 * MACHINERY_MIN
    assert MACHINERY_SHARE == 0.5
    result = review(records)
    assert any(
        "3 of 6 failures are machinery" in finding and "plan's steps are not the cause" in finding
        for finding in result["findings"]
    )


def test_wasted_tokens_below_and_at_threshold():
    below = review([agent("expensive", tokens=WASTED_TOKENS_MIN - 1)])
    assert below["wasted_tokens"] == WASTED_TOKENS_MIN - 1
    assert not any("used" in finding and "expensive" in finding for finding in below["findings"])

    at = review([agent("expensive", tokens=WASTED_TOKENS_MIN)])
    assert at["wasted_tokens"] == WASTED_TOKENS_MIN
    assert any(
        "Step 'expensive' used 2,000,000 tokens" in finding
        and "no record of that step ended ok" in finding
        for finding in at["findings"]
    )


def test_step_that_later_succeeds_is_not_wasted():
    result = review(
        [
            agent("eventual", reason="agent_failed", tokens=WASTED_TOKENS_MIN),
            agent("eventual", ok=True, tokens=25),
        ]
    )
    assert result["tokens"] == WASTED_TOKENS_MIN + 25
    assert result["wasted_tokens"] == 0
    assert not any("eventual" in finding and "tokens" in finding for finding in result["findings"])


def test_gate_record_between_agent_records_changes_nothing():
    first = agent("one", reason="empty_output", tokens=10)
    second = agent("two", ok=True, tokens=20)
    gate = {"kind": "gate_answer", "step": "one", "ok": False, "usage": {"total_tokens": 1000}}
    assert review([first, gate, second]) == review([first, second])
