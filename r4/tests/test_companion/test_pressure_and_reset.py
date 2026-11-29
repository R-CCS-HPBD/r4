"""G12 + G20 (2026-10-29): pressure levels, the compaction circuit breaker,
and the reset-vs-compaction bench lane (R4_COMPANION_CONTEXT_RESET)."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from r4.companion.agent import COMPANION_SYSTEM_PROMPT
from r4.companion.context import ContextManager
from r4.companion.session_turns import compact_turn_history, prepare_turn_payload


def _manager(**kwargs) -> ContextManager:
    return ContextManager(max_context_tokens=1_000, **kwargs)


def test_pressure_level_boundaries() -> None:
    manager = _manager()
    quiet = [{"role": "user", "content": "x" * 100}]
    level1 = [{"role": "user", "content": "x" * 2_500}]  # ~0.70 of 1000
    level2 = [{"role": "user", "content": "x" * 2_900}]  # ~0.83 (over 0.80)
    level3 = [{"role": "user", "content": "x" * 3_400}]  # ~0.97
    assert manager.pressure_level(quiet) == 0
    assert manager.pressure_level(level1) == 1
    assert manager.pressure_level(level2) == 2
    assert manager.pressure_level(level3) == 3


def test_breaker_stops_burning_calls_after_a_failure_streak() -> None:
    calls = 0

    def boom(_messages, **_kw):
        nonlocal calls
        calls += 1
        raise RuntimeError("summariser down")

    manager = _manager()
    history = [{"role": "user", "content": f"turn {i} body"} for i in range(20)]
    for _ in range(3):
        manager.compact_turn(history, request=boom, keep_recent=6)
    assert calls == 3
    # Fourth compaction never reaches the request — deterministic digest only.
    assert manager.compact_turn(history, request=boom, keep_recent=6)
    assert calls == 3


def test_legacy_compact_honours_the_same_failure_breaker() -> None:
    client = MagicMock()
    client.chat.side_effect = RuntimeError("summariser down")
    manager = ContextManager(client=client, max_context_tokens=1_000)
    history = [{"role": "user", "content": f"turn {i} body"} for i in range(20)]

    compacted = []
    for _ in range(4):
        compacted = manager.compact(history, keep_recent=6)

    assert client.chat.call_count == 3
    assert "Previous conversation:" in compacted[0]["content"]


_SUMMARY_USAGE = type("U", (), {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2})


class _Resp:
    content = "a summary"
    usage = _SUMMARY_USAGE()
    model = "test-model"


def test_success_resets_the_streak_before_it_trips() -> None:
    calls = 0

    def flaky(_messages, **_kw):
        nonlocal calls
        calls += 1
        if calls % 2 == 1:
            raise RuntimeError("intermittent")
        return _Resp()

    manager = _manager()
    history = [{"role": "user", "content": f"turn {i} body"} for i in range(20)]
    for _ in range(4):
        manager.compact_turn(history, request=flaky, keep_recent=6)
    assert manager._compaction_failures == 0  # fail, succeed, fail, succeed


def test_env_changes_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_COMPANION_COMPACTION_BREAKER", "1")
    calls = 0

    def boom(_messages, **_kw):
        nonlocal calls
        calls += 1
        raise RuntimeError("down")

    manager = _manager()
    history = [{"role": "user", "content": f"turn {i} body"} for i in range(20)]
    manager.compact_turn(history, request=boom, keep_recent=6)
    manager.compact_turn(history, request=boom, keep_recent=6)
    assert calls == 1, "limit 1 trips after one failure; the retry never calls"


class _Agent:
    def __init__(self) -> None:
        self.events: list = []

    class _EventType:
        CONTEXT_COMPACT = "context_compact"

    def _emit(self, event_type, message, data=None):
        self.events.append((str(event_type), message, data or {}))


def _useful_old_bulk() -> list[dict[str, str]]:
    return [
        {
            "role": "user" if index % 2 == 0 else "assistant",
            "content": "x" * 3_000 if index < 24 else f"small recent turn {index}",
        }
        for index in range(30)
    ]


def _large_recent_history() -> list[dict[str, str]]:
    old = [{"role": "user", "content": f"older fact {index} " + "o" * 5_000} for index in range(6)]
    recent = [
        {"role": "user" if index % 2 == 0 else "assistant", "content": "r" * 1_500}
        for index in range(6)
    ]
    return [*old, *recent]


def _budget(manager: ContextManager, history: list[dict[str, str]], user: str = "next"):
    return manager.estimate_payload_budget(
        system_prompt=COMPANION_SYSTEM_PROMPT,
        extra_system="",
        history=history,
        user_message=user,
        tools=[],
    )


def test_over_threshold_recent_window_skips_repeated_paid_summaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_STABLE_PREFIX", "1")
    manager = ContextManager(max_context_tokens=4_000, response_reserve_tokens=100)
    agent = _Agent()
    calls = 0

    def request(_messages, **_kwargs):
        nonlocal calls
        calls += 1
        return _Resp()

    agent.compaction_request = request
    original = _large_recent_history()
    compacted_runs = []
    for index in range(2):
        extension = [{"role": "assistant", "content": "n" * 1_500}] if index else []
        compacted, error = compact_turn_history(
            context_manager=manager,
            agent=agent,
            user_message="next",
            extra_system="",
            history=[*original, *extension],
            active_tools=[],
            summary_system="",
        )
        assert error is None
        compacted_runs.append(compacted)

    assert calls == 0
    assert all("Previous conversation:" in run[0]["content"] for run in compacted_runs)
    assert all("older fact 0" in run[0]["content"] for run in compacted_runs)


def test_no_progress_guard_still_hard_fits_and_preserves_current_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_STABLE_PREFIX", "1")
    manager = ContextManager(max_context_tokens=4_000, response_reserve_tokens=100)
    agent = _Agent()
    calls = 0
    fitted_users: list[str] = []
    original_fit = manager.fit_payload

    def request(_messages, **_kwargs):
        nonlocal calls
        calls += 1
        return _Resp()

    def recording_fit(**kwargs):
        fitted_users.append(kwargs["user_message"])
        return original_fit(**kwargs)

    agent.compaction_request = request
    monkeypatch.setattr(manager, "fit_payload", recording_fit)
    current_user = "CURRENT REQUEST: keep this exact question"
    original = _large_recent_history()
    original_budget = _budget(manager, original, current_user)
    recent_budget = _budget(manager, original[-6:], current_user)
    assert (
        original_budget.hard_limit_exceeded,
        recent_budget.exceeded,
        recent_budget.hard_limit_exceeded,
    ) == (True, True, False)
    payload, error = prepare_turn_payload(
        context_manager=manager,
        agent=agent,
        user_message=current_user,
        base_extra_system="",
        history=original,
        active_tools=[],
    )

    assert (calls, error, fitted_users) == (0, None, [current_user])
    assert payload is not None
    extra_system, history, tools = payload
    budget = manager.estimate_payload_budget(
        system_prompt=COMPANION_SYSTEM_PROMPT,
        extra_system=extra_system,
        history=history,
        user_message=current_user,
        tools=tools,
    )
    assert not budget.hard_limit_exceeded
    assert (
        "Previous conversation:" in history[0]["content"],
        "older fact 0" in history[0]["content"],
        history[1:] == original[-6:],
        agent.events[-1][2]["how"],
    ) == (True, True, True, "digest")


def test_slightly_over_digest_is_bounded_for_the_later_hard_fit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_STABLE_PREFIX", "1")
    manager = ContextManager(max_context_tokens=4_000, response_reserve_tokens=100)
    agent = _Agent()
    calls = 0
    fitted_users: list[str] = []
    original_fit = manager.fit_payload

    def request(_messages, **_kwargs):
        nonlocal calls
        calls += 1
        return _Resp()

    def recording_fit(**kwargs):
        fitted_users.append(kwargs["user_message"])
        return original_fit(**kwargs)

    agent.compaction_request = request
    monkeypatch.setattr(manager, "fit_payload", recording_fit)
    current_user = "CURRENT REQUEST: keep this exact question"
    older = [
        {"role": "user", "content": f"older fact {index} " + "o" * 5_000} for index in range(10)
    ]
    recent = [
        {"role": "user" if index % 2 == 0 else "assistant", "content": "r" * 1_491}
        for index in range(6)
    ]
    original = [*older, *recent]
    unbounded = manager.compact_deterministic(original)
    excess = _budget(manager, unbounded, current_user).total_with_reserve_tokens - 4_000
    recent_budget = _budget(manager, original[-6:], current_user)
    assert (0 < excess < 30, recent_budget.exceeded, recent_budget.hard_limit_exceeded) == (
        True,
        True,
        False,
    )

    payload, error = prepare_turn_payload(
        context_manager=manager,
        agent=agent,
        user_message=current_user,
        base_extra_system="",
        history=original,
        active_tools=[],
    )

    assert payload is not None
    extra_system, history, tools = payload
    final_budget = manager.estimate_payload_budget(
        system_prompt=COMPANION_SYSTEM_PROMPT,
        extra_system=extra_system,
        history=history,
        user_message=current_user,
        tools=tools,
    )
    assert (
        calls,
        error,
        fitted_users,
        "Previous conversation:" in history[0]["content"],
        "older fact 2" in history[0]["content"],
        history[1:] == original[-6:],
        final_budget.hard_limit_exceeded,
    ) == (0, None, [current_user], True, True, True, False)


def test_no_progress_legacy_digest_preserves_system_layout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_STABLE_PREFIX", "0")
    client = MagicMock()
    client.chat.return_value = _Resp()
    manager = ContextManager(client=client, max_context_tokens=4_000, response_reserve_tokens=100)
    agent = _Agent()
    system = {"role": "system", "content": "legacy layout"}
    original = [system, *_large_recent_history()]

    compacted, error = compact_turn_history(
        context_manager=manager,
        agent=agent,
        user_message="next",
        extra_system="",
        history=original,
        active_tools=[],
        summary_system="",
    )

    assert (error, client.chat.call_count) == (None, 0)
    assert compacted[0] == system
    assert "Previous conversation:" in compacted[1]["content"]
    assert compacted[2:] == original[-6:]
    assert not _budget(manager, compacted).hard_limit_exceeded
    assert agent.events[-1][2]["how"] == "digest"


def test_useful_old_bulk_still_earns_a_summary() -> None:
    manager = ContextManager(max_context_tokens=4_000, response_reserve_tokens=100)
    agent = _Agent()
    calls = 0

    def request(_messages, **_kwargs):
        nonlocal calls
        calls += 1
        return _Resp()

    agent.compaction_request = request
    history, error = compact_turn_history(
        context_manager=manager,
        agent=agent,
        user_message="next",
        extra_system="",
        history=_useful_old_bulk(),
        active_tools=[],
        summary_system="",
    )

    assert (calls, error) == (1, None)
    assert any("a summary" in message["content"] for message in history)
    assert history[-1]["content"] == "small recent turn 29"


def test_reset_lane_drops_without_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_COMPANION_CONTEXT_RESET", "1")

    def request(_messages, **_kw):
        raise AssertionError("reset lane must not call the summariser")

    agent = _Agent()
    agent.compaction_request = request
    turns = [
        {"role": "user" if i % 2 == 0 else "assistant", "content": "x" * 3_000} for i in range(30)
    ]
    manager = _manager()
    history, error = compact_turn_history(
        context_manager=manager,
        agent=agent,
        user_message="next",
        extra_system="",
        history=turns,
        active_tools=[],
        summary_system="",
    )
    assert error is None
    assert history[0]["content"].startswith("[context reset")
    assert len(history) <= 7
    assert agent.events, "the reset is announced"


def test_reset_lane_off_is_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("R4_COMPANION_CONTEXT_RESET", raising=False)
    manager = ContextManager(max_context_tokens=4_000, response_reserve_tokens=100)
    called = []

    def request(messages, **_kw):
        called.append(messages)
        return type("R", (), {"content": "s", "usage": _SUMMARY_USAGE(), "model": "m"})()

    agent = _Agent()
    agent.compaction_request = request
    history, _ = compact_turn_history(
        context_manager=manager,
        agent=agent,
        user_message="next",
        extra_system="",
        history=_useful_old_bulk(),
        active_tools=[],
        summary_system="",
    )
    assert called, "default path still summarizes"
    assert any("summary" in str(m.get("content", "")).lower() for m in history)
