"""Exact plain-text formatting regressions for reasoning traces."""

from datetime import datetime, timedelta

import pytest

from r4.search.trace import (
    DecisionTrace,
    ReasoningTrace,
    ToolCallTrace,
    TraceEvent,
    TraceEventType,
    TraceFormatter,
)


def test_to_text_populated_trace_exact_output():
    start = datetime(2024, 1, 2, 3, 4, 5)
    trace = ReasoningTrace(
        session_id="session-123",
        query="find the answer",
        start_time=start,
        end_time=start + timedelta(milliseconds=1234.4),
        events=[
            TraceEvent(
                event_type=TraceEventType.SEARCH_START,
                timestamp=datetime(2024, 1, 2, 3, 4, 5, 123456),
                message="Started",
            ),
            TraceEvent(
                event_type=TraceEventType.TOOL_RESULT,
                timestamp=datetime(2024, 1, 2, 3, 4, 6, 987654),
                message="Nested result",
                parent_event_id="event-1",
            ),
        ],
        tool_calls=[
            ToolCallTrace("lookup", {}, result={"hits": 2}, duration_ms=12.6),
            ToolCallTrace("fetch", {}, error="not found"),
            ToolCallTrace("pending", {}),
        ],
        decisions=[
            DecisionTrace(
                decision_type="source",
                options=["a", "b"],
                chosen="a",
                reasoning="best match",
            )
        ],
        final_confidence=0.875,
        success=True,
    )

    assert TraceFormatter.to_text(trace) == (
        "=== Reasoning Trace: session-123 ===\n"
        "Query: find the answer\n"
        "Duration: 1234ms\n"
        "Success: True\n"
        "Confidence: 0.88\n"
        "\n"
        "--- Events ---\n"
        "[03:04:05.123] search_start: Started\n"
        "  [03:04:06.987] tool_result: Nested result\n"
        "\n"
        "--- Tool Calls ---\n"
        "  ✓ lookup (13ms)\n"
        "  ✗ fetch\n"
        "  ? pending\n"
        "\n"
        "--- Decisions ---\n"
        "  [source] Chose: a\n"
        "    Reasoning: best match"
    )


def test_to_text_empty_trace_exact_output():
    trace = ReasoningTrace(session_id="empty", query="")

    assert TraceFormatter.to_text(trace) == (
        "=== Reasoning Trace: empty ===\n"
        "Query: \n"
        "\n"
        "Success: False\n"
        "Confidence: 0.00\n"
        "\n"
        "--- Events ---"
    )


@pytest.mark.parametrize(
    "end_time",
    [None, datetime(2024, 1, 2, 3, 4, 5)],
    ids=["none", "zero"],
)
def test_to_text_zero_and_none_duration_exact_output(end_time):
    trace = ReasoningTrace(
        session_id="duration",
        query="duration",
        start_time=datetime(2024, 1, 2, 3, 4, 5),
        end_time=end_time,
    )

    assert TraceFormatter.to_text(trace) == (
        "=== Reasoning Trace: duration ===\n"
        "Query: duration\n"
        "\n"
        "Success: False\n"
        "Confidence: 0.00\n"
        "\n"
        "--- Events ---"
    )


def test_to_text_tool_truthiness_and_duration_exact_output():
    trace = ReasoningTrace(
        session_id="tools",
        query="tools",
        tool_calls=[
            ToolCallTrace("success", {}, result="ok", error="ignored", duration_ms=12.6),
            ToolCallTrace("failure", {}, result=0, error="boom", duration_ms=0),
            ToolCallTrace("pending", {}, result=[], error="", duration_ms=None),
        ],
    )

    assert TraceFormatter.to_text(trace) == (
        "=== Reasoning Trace: tools ===\n"
        "Query: tools\n"
        "\n"
        "Success: False\n"
        "Confidence: 0.00\n"
        "\n"
        "--- Events ---\n"
        "\n"
        "--- Tool Calls ---\n"
        "  ✓ success (13ms)\n"
        "  ✗ failure\n"
        "  ? pending"
    )


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        (0, "0"),
        (False, "False"),
        ("", ""),
        ([], "[]"),
        ({}, "{}"),
    ],
    ids=["zero", "false", "empty-string", "empty-list", "empty-dict"],
)
def test_to_dict_preserves_falsy_tool_results(result, expected):
    call = ToolCallTrace("tool", {}, result=result)

    assert call.to_dict()["result"] == expected


def test_to_dict_preserves_none_tool_result():
    call = ToolCallTrace("tool", {})

    assert call.to_dict()["result"] is None


def test_to_dict_truncates_truthy_tool_result():
    call = ToolCallTrace("tool", {}, result="x" * 501)

    assert call.to_dict()["result"] == "x" * 500
