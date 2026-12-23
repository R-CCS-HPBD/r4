"""The message that started a turn survives context trimming (2026-12-22).

A notice during the turn (a finished job, a worker's time limit) is a user
message too; the trimming took it for the turn's own and dropped the task."""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion.agent import ResearchCompanion, _trim_messages_on_overflow
from r4.companion.context import ContextManager

TASK = "Change a.txt. Do not commit."


def _rounds(count: int, first: int = 0) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for number in range(first, first + count):
        call = {"id": f"c{number}", "type": "function"}
        call["function"] = {"name": "file_read", "arguments": "{}"}  # type: ignore[assignment]
        found.append({"role": "assistant", "content": None, "tool_calls": [call]})
        found.append({"role": "tool", "tool_call_id": f"c{number}", "content": f"{number} " * 700})
    return found


@pytest.fixture
def agent() -> ResearchCompanion:
    client = MagicMock()
    return ResearchCompanion(
        client, context_manager=ContextManager(client=client, max_context_tokens=30_000)
    )


def _texts(messages: list[dict[str, Any]]) -> list[str]:
    return [str(m.get("content")) for m in messages if m["role"] == "user"]


@pytest.mark.parametrize("continued", [False, True])
def test_the_task_stays_after_a_notice_in_a_long_turn(
    agent: ResearchCompanion, continued: bool
) -> None:
    if continued:
        agent.prior_rounds = [{"role": "user", "content": "the old task"}, *_rounds(5, 900)]
        agent.prior_rounds.append({"role": "assistant", "content": "the old answer"})
    messages = agent._build_messages(TASK, None, "")
    for number in range(80):
        if number == 40:
            messages.append({"role": "user", "content": "[time] About 27 min are left."})
        messages = agent._fit_agent_messages(messages, None)
        messages.extend(_rounds(1, number))

    assert len(messages) < 160, "the window forced trimming"
    assert any(TASK in text for text in _texts(messages))


def test_overflow_recovery_keeps_the_new_task_of_a_continued_turn() -> None:
    messages = [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "the old task"},
        *_rounds(5),
        {"role": "assistant", "content": "the old answer"},
        {"role": "user", "content": TASK},
        *_rounds(30, 100),
    ]

    assert TASK in _texts(_trim_messages_on_overflow(messages, TASK))


def test_a_shortened_earlier_result_can_still_be_fetched(agent: ResearchCompanion) -> None:
    agent.prior_rounds = _rounds(1, 7)

    found = agent.tool_result_record("c7")

    assert found is not None
    assert found[1].startswith("7 7")
    assert agent.tool_result_record("nobody") is None
