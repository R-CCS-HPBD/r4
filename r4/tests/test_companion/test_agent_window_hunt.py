"""Agent-side context fixes from the harness bug hunt (2026-11-23).

#20: the max_tokens clamp counts the tool schemas the request carries.
#21: the in-flight fit keeps the newest tool result (clipped), never turns a
successful call into a synthetic "produced no result" error.
#24: G10 calibration reads the bounded messages actually sent.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from r4.companion.agent import ResearchCompanion
from r4.companion.context import CHARS_PER_TOKEN, ContextManager


@pytest.fixture(autouse=True)
def _scratch(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("R4_COMPANION_DB", str(tmp_path / "companion.db"))
    monkeypatch.setenv("R4_MEMORY_DIR", str(tmp_path / "memory"))
    for name in ("R4_MAX_OUTPUT_TOKENS", "R4_MODEL_CONTEXT_WINDOW", "R4_COMPANION_CHARS_PER_TOKEN"):
        monkeypatch.delenv(name, raising=False)


def _agent(model: str = "qwen3-32b") -> ResearchCompanion:
    return ResearchCompanion(SimpleNamespace(_config=SimpleNamespace(model=model)), model=model)


def _tool(index: int) -> dict[str, Any]:
    properties = {f"arg_{n}": {"type": "string", "description": "a value " * 8} for n in range(8)}
    function = {
        "name": f"tool_{index:02d}",
        "description": "Do one thing in the workspace and report it. " * 6,
        "parameters": {"type": "object", "properties": properties},
    }
    return {"type": "function", "function": function}


def _tokens(value: Any) -> int:
    return int(len(json.dumps(value, ensure_ascii=False, default=str)) / CHARS_PER_TOKEN)


# -- #20 -------------------------------------------------------------------


@pytest.mark.parametrize("streaming", (False, True), ids=("chat", "stream"))
def test_output_limit_leaves_room_for_the_tool_schemas(streaming: bool) -> None:
    agent = _agent()
    agent.model_context_window = 131_072
    tools = [_tool(n) for n in range(48)]
    messages = [{"role": "system", "content": "s" * 12_000}, {"role": "user", "content": "hello"}]
    build = agent._build_stream_payload if streaming else agent._chat_payload
    payload = build(messages, tools)
    assert payload["tools"] == tools
    total = _tokens(payload["messages"]) + _tokens(tools) + payload["max_tokens"]
    assert total <= 131_072


def test_output_limit_margin_grows_with_the_prompt() -> None:
    agent = _agent()
    agent.model_context_window = 140_000
    messages = [{"role": "user", "content": "x" * 70_000}]
    prompt = _tokens(messages)
    assert agent._output_token_limit(messages) == 140_000 - prompt - prompt // 10
    agent.model_context_window = 20_000
    small = [{"role": "user", "content": "hi"}]
    assert agent._output_token_limit(small) == 20_000 - _tokens(small) - 1_024


# -- #21 -------------------------------------------------------------------


def _call(call_id: str) -> dict[str, Any]:
    function = {"name": "file_read", "arguments": json.dumps({"path": f"{call_id}.py"})}
    return {
        "role": "assistant",
        "content": "",
        "tool_calls": [{"id": call_id, "function": function}],
    }


def test_in_flight_fit_keeps_the_newest_tool_result() -> None:
    agent = _agent()
    agent._context = ContextManager(max_context_tokens=6_000)
    messages = [
        {"role": "system", "content": "system"},
        {"role": "user", "content": "the task: read both files"},
        _call("c1"),
        {"role": "tool", "tool_call_id": "c1", "content": "older " * 200},
        _call("c2"),
        {"role": "tool", "tool_call_id": "c2", "content": "newest " * 6_000},
    ]
    fitted = agent._fit_agent_messages(messages, None)
    texts = [str(m.get("content")) for m in fitted]
    assert not any("produced no result" in text for text in texts)
    assert fitted[-1]["tool_call_id"] == "c2"
    assert fitted[-1]["content"].startswith("newest")
    assert "the task: read both files" in texts


def test_in_flight_fit_keeps_the_task_after_many_rounds() -> None:
    """Review 2026-11-23: _fit_agent_messages must pass keep_last_user; the
    test above fits whole, so it never reached the anchor."""
    agent = _agent()
    agent._context = ContextManager(max_context_tokens=6_000)
    messages = [{"role": "system", "content": "system"}, {"role": "user", "content": "the task"}]
    for index in range(30):
        result = {"role": "tool", "tool_call_id": f"c{index}", "content": "r" * 2_000}
        messages += [_call(f"c{index}"), result]
    fitted = agent._fit_agent_messages(messages, None)
    assert [m["role"] for m in fitted[:3]] == ["system", "user", "assistant"]
    assert fitted[1]["content"] == "the task"
    assert fitted[-1]["tool_call_id"] == "c29"
    assert len(fitted) < len(messages)


# -- #24 -------------------------------------------------------------------


class _Recorder:
    def __init__(self) -> None:
        self.seen: list[list[dict[str, Any]]] = []

    def observe_prompt_usage(self, *, messages: Any, tools: Any, prompt_tokens: int) -> None:
        self.seen.append(messages)


def _bounded(filtered: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{**m, "content": "bounded"} for m in filtered]


def test_chat_calibrates_on_the_bounded_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    recorder = _Recorder()
    agent._context = recorder
    monkeypatch.setattr(agent, "_bounded_history", _bounded)
    sent: list[dict[str, Any]] = []

    def fake_request(payload: dict[str, Any], **_kw: Any) -> Any:
        sent.append(payload)
        usage = SimpleNamespace(prompt_tokens=100, completion_tokens=5, total_tokens=105)
        return SimpleNamespace(usage=usage, raw_response={"choices": []}, content="ok", model="m")

    monkeypatch.setattr(agent, "_request_with_transient_retry", fake_request)
    agent._chat([{"role": "user", "content": "unbounded " * 500}], None)
    assert recorder.seen == [sent[0]["messages"]]


def test_stream_calibrates_on_the_bounded_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    agent = _agent()
    recorder = _Recorder()
    agent._context = recorder
    monkeypatch.setattr(agent, "_bounded_history", _bounded)
    messages = [{"role": "user", "content": "unbounded " * 500}]
    payload = agent._build_stream_payload(messages, None)
    agent.client._last_stream_usage = {"prompt_tokens": 100, "completion_tokens": 5}
    agent._record_streaming_usage(messages, "ok")
    assert recorder.seen == [payload["messages"]]
