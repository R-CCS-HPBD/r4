"""Context-window fixes from the harness bug hunt (2026-11-23, items 21-23).

#21: history trimming keeps a contiguous suffix, clips an oversized newest
message instead of dropping it, never keeps a tool result without its call,
and (in flight) keeps the turn's own user message.
#22: OpenAI-shaped ``{type: function, function: {...}}`` schemas count at
their real size.
#23: 4k and 8k windows keep a usable budget: the reply reserve scales with it.
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.context import (
    DEFAULT_MAX_TOKENS,
    MIN_RESPONSE_RESERVE_TOKENS,
    ContextManager,
)
from r4.companion.context_budget import effective_context_budget


@pytest.fixture(autouse=True)
def _scratch(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("R4_COMPANION_DB", str(tmp_path / "companion.db"))
    monkeypatch.setenv("R4_MEMORY_DIR", str(tmp_path / "memory"))
    monkeypatch.delenv("R4_COMPANION_CHARS_PER_TOKEN", raising=False)


def _manager(budget: int = 100_000) -> ContextManager:
    return ContextManager(max_context_tokens=budget)


def _call(call_id: str, args: str = "{}") -> dict[str, Any]:
    function = {"name": "file_read", "arguments": args}
    return {
        "role": "assistant",
        "content": "",
        "tool_calls": [{"id": call_id, "function": function}],
    }


def _result(call_id: str, text: str) -> dict[str, Any]:
    return {"role": "tool", "tool_call_id": call_id, "content": text}


def _is_suffix(kept: list[dict[str, Any]], history: list[dict[str, Any]]) -> bool:
    """``kept`` is a tail of ``history``, its first message possibly clipped."""
    tail = history[len(history) - len(kept) :]
    return [m["role"] for m in kept] == [m["role"] for m in tail]


# -- #21 -------------------------------------------------------------------


def test_oversized_newest_answer_is_clipped_not_dropped() -> None:
    history = [
        {"role": "user", "content": "q1 what is X"},
        {"role": "assistant", "content": "a1 short"},
        {"role": "user", "content": "q2 write the whole module"},
        {"role": "assistant", "content": "def f():\n    pass\n" * 2_000},
    ]
    kept = _manager()._trim_history_to_budget(history, 1_000)
    assert kept and kept[-1]["role"] == "assistant"
    assert "trimmed to fit the context budget" in kept[-1]["content"]
    assert kept[-1]["content"].startswith("def f():")
    assert _is_suffix(kept, history)


def test_newest_message_that_fits_stays_whole() -> None:
    """Review 2026-11-23: a newest result over half the budget but within it
    used to be clipped to half although it fit (the old trim kept it whole)."""
    manager = _manager()
    budget = 4_000
    whole = "x" * int(0.6 * budget * manager._chars_per_token)
    history = [{"role": "user", "content": "task"}]
    for index in range(5):
        history += [_call(f"o{index}"), _result(f"o{index}", "old" * 400)]
    history += [_call("c1"), _result("c1", whole)]
    assert manager.estimate_messages_tokens(history) > budget
    kept = manager._trim_history_to_budget(history, budget)
    assert kept[-1]["content"] == whole
    assert _is_suffix(kept, history)


def test_trim_never_skips_a_message_and_keeps_older_ones() -> None:
    history = [
        {"role": "user", "content": "old " * 20},
        {"role": "assistant", "content": "x" * 40_000},
        {"role": "user", "content": "q"},
        {"role": "assistant", "content": "a"},
    ]
    kept = _manager()._trim_history_to_budget(history, 2_000)
    assert kept == history[2:]


def test_tool_result_never_kept_without_its_call() -> None:
    history = [
        {"role": "user", "content": "task"},
        _call("c1", '{"path": "' + "p" * 20_000 + '"}'),
        _result("c1", "r" * 200),
    ]
    kept = _manager()._trim_history_to_budget(history, 500)
    assert not any(m["role"] == "tool" for m in kept)


def test_in_flight_trim_keeps_the_task_message() -> None:
    history = [
        {"role": "user", "content": "the task: fix the parser"},
        _call("c1", '{"path": "' + "p" * 20_000 + '"}'),
        _result("c1", "r" * 20_000),
        _call("c2"),
        _result("c2", "short result"),
    ]
    kept = _manager()._trim_history_to_budget(history, 1_000, keep_last_user=True)
    assert kept[0] == history[0]
    assert kept[1:] == history[3:]


def test_fit_payload_in_flight_keeps_contiguous_rounds() -> None:
    manager = _manager(4_000)
    history = [
        {"role": "user", "content": "task"},
        _call("c1"),
        _result("c1", "first " * 100),
        _call("c2"),
        _result("c2", "big " * 20_000),
    ]
    _extra, fitted, _tools, _budget = manager.fit_payload(
        system_prompt="system",
        extra_system="",
        history=history,
        user_message=" ",
        keep_last_user=True,
    )
    assert fitted[0]["content"] == "task"
    assert fitted[-1]["tool_call_id"] == "c2"
    assert "trimmed to fit the context budget" in fitted[-1]["content"]
    assert fitted[-2]["tool_calls"][0]["id"] == "c2"


# -- #22 -------------------------------------------------------------------


def test_openai_shaped_schemas_count_their_size() -> None:
    raw = {
        "name": "file_read",
        "description": "Read a file from the workspace and return its text. " * 10,
        "parameters": {
            "type": "object",
            "properties": {f"a{n}": {"type": "string"} for n in range(20)},
        },
    }
    wired = {"type": "function", "function": raw}
    manager = _manager()
    assert manager.estimate_tool_tokens([wired]) == manager.estimate_tool_tokens([raw])
    assert manager.estimate_tool_tokens([wired]) > 100


# -- #23 -------------------------------------------------------------------

_WINDOWS = (4_096, 8_192, 32_768, 131_072, 1_048_576, None)


@pytest.mark.parametrize("window", _WINDOWS, ids=lambda w: f"window-{w or 'unknown'}")
def test_small_and_large_windows_keep_a_usable_budget(window: int | None) -> None:
    budget = effective_context_budget(window) if window else DEFAULT_MAX_TOKENS
    manager = _manager(budget)
    breakdown = manager.estimate_payload_budget(
        system_prompt="s" * 2_500,  # ~712 tokens, the dry run's system prompt
        extra_system="",
        history=[{"role": "user", "content": "earlier question"}],
        user_message="hello",
    )
    assert not breakdown.hard_limit_exceeded
    assert breakdown.available_history_tokens >= 500
    assert MIN_RESPONSE_RESERVE_TOKENS <= manager.response_reserve_tokens <= 4_096
    if window:
        assert budget < window


@pytest.mark.parametrize("window", (32_768, 131_072, 1_048_576, None))
def test_large_windows_keep_the_full_reserve(window: int | None) -> None:
    budget = effective_context_budget(window) if window else DEFAULT_MAX_TOKENS
    assert _manager(budget).response_reserve_tokens == 4_096
    if window == 32_768:
        assert budget == 25_395  # the tutorial's number, unchanged


def test_reserve_follows_a_synced_budget() -> None:
    manager = _manager()
    manager.max_context_tokens = effective_context_budget(8_192)
    assert manager.response_reserve_tokens == manager.max_context_tokens // 4
    manager.response_reserve_tokens = 600
    assert manager.response_reserve_tokens == 600
