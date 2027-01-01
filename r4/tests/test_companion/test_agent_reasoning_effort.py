"""ADR-129 wave E1: the companion sends ``reasoning_effort`` only when asked.

Unset sends no key on either payload path (D-2); the constructor or
``R4_COMPANION_REASONING_EFFORT`` sets it; a sub-agent inherits it (D-4); an
HTTP 400 naming it drops it for the session and the round is retried once
without it, with one notice (D-6).
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4.chat_types import ChatResponse
from r4.companion.agent import ResearchCompanion
from r4.errors import APIError

_MESSAGES = [{"role": "system", "content": "sys"}, {"role": "user", "content": "task"}]
_REFUSAL = '{"error": {"message": "Unrecognized request argument: reasoning_effort"}}'


def _agent(client: Any = None, **kwargs) -> ResearchCompanion:
    model = "kimi-k3.1-pro@rccs"
    client = client or SimpleNamespace(_config=SimpleNamespace(model=model))
    return ResearchCompanion(client, model=model, **kwargs)


def _payloads(agent: ResearchCompanion) -> tuple[dict, dict]:
    return (
        agent._chat_payload(list(_MESSAGES), None),
        agent._build_stream_payload(list(_MESSAGES), None),
    )


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv("R4_COMPANION_REASONING_EFFORT", raising=False)
    monkeypatch.setenv("R4_COMPANION_TRANSIENT_RETRIES", "1")


def test_unset_sends_no_key_on_either_path() -> None:
    agent = _agent()
    assert agent.reasoning_effort is None
    for payload in _payloads(agent):
        assert "reasoning_effort" not in payload


def test_empty_env_is_unset(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "  ")
    assert _agent().reasoning_effort is None


def test_env_sets_it_on_both_paths(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "high")
    for payload in _payloads(_agent()):
        assert payload["reasoning_effort"] == "high"


def test_constructor_wins_over_env(monkeypatch) -> None:
    monkeypatch.setenv("R4_COMPANION_REASONING_EFFORT", "high")
    agent = _agent(reasoning_effort="max")
    assert agent.reasoning_effort == "max"
    assert _payloads(agent)[0]["reasoning_effort"] == "max"


def test_subagent_inherits_it(monkeypatch) -> None:
    parent = _agent(reasoning_effort="low")
    seen: dict = {}

    def fake_send(self, task, **_kw):
        seen["effort"] = self.reasoning_effort
        return "ok"

    monkeypatch.setattr(ResearchCompanion, "send", fake_send)
    parent.spawn_subagent("child task")
    assert seen == {"effort": "low"}


class _RefusingClient:
    """Refuses any request carrying ``reasoning_effort`` with an HTTP 400."""

    def __init__(self) -> None:
        self._config = SimpleNamespace(model="kimi-k3.1-pro@rccs")
        self.sent: list[dict[str, Any]] = []

    def _request(self, payload: dict[str, Any], **_kw: Any) -> ChatResponse:
        self.sent.append(payload)
        if "reasoning_effort" in payload:
            raise APIError("Bad request", status_code=400, response_body=_REFUSAL)
        return ChatResponse.from_api_response({"choices": [{"message": {"content": "ok"}}]})


def _notices(agent: ResearchCompanion) -> list[str]:
    seen: list[str] = []
    agent.on_event(lambda event: seen.append(event.message))
    return seen


def test_a_400_naming_it_drops_it_and_retries_once() -> None:
    client = _RefusingClient()
    agent = _agent(client, reasoning_effort="max")
    notices = _notices(agent)
    reply = agent._request_with_transient_retry(agent._chat_payload(list(_MESSAGES), None))
    assert reply.content == "ok"
    assert ["reasoning_effort" in sent for sent in client.sent] == [True, False]
    assert "reasoning_effort" not in agent._chat_payload(list(_MESSAGES), None)
    assert sum("reasoning effort" in n for n in notices) == 1


def test_another_400_is_not_retried() -> None:
    class _Other(_RefusingClient):
        def _request(self, payload, **_kw):
            self.sent.append(payload)
            raise APIError("Bad request", status_code=400, response_body="bad messages")

    client = _Other()
    agent = _agent(client, reasoning_effort="max")
    with pytest.raises(APIError):
        agent._request_with_transient_retry(agent._chat_payload(list(_MESSAGES), None))
    assert len(client.sent) == 1
    assert agent._chat_payload(list(_MESSAGES), None)["reasoning_effort"] == "max"


def test_a_streamed_400_naming_it_falls_back_to_a_blocking_round_without_it() -> None:
    agent = _agent(reasoning_effort="high")

    def refused_stream():
        raise APIError("Bad request", status_code=400, response_body=_REFUSAL)
        yield ""  # pragma: no cover - a generator that fails on first read

    assert agent._drain_round_stream(refused_stream(), [], [], []) is False
    for payload in _payloads(agent):
        assert "reasoning_effort" not in payload


def test_a_streamed_400_without_effort_still_raises() -> None:
    agent = _agent()

    def refused_stream():
        raise APIError("Bad request", status_code=400, response_body=_REFUSAL)
        yield ""  # pragma: no cover

    with pytest.raises(APIError):
        agent._drain_round_stream(refused_stream(), [], [], [])


def test_a_subagent_on_the_same_model_keeps_the_refusal() -> None:
    parent = _agent(reasoning_effort="high")
    parent._reasoning_effort_refused = True
    child = parent._new_subagent(parent.model)
    assert child.reasoning_effort == "high"
    assert "reasoning_effort" not in child._chat_payload(list(_MESSAGES), None)


def test_a_refusal_does_not_reach_the_fast_role(monkeypatch) -> None:
    monkeypatch.setattr("r4.companion.agent._fast_role_model", lambda _client: "svc-fast")
    parent = _agent(reasoning_effort="high")
    parent._reasoning_effort_refused = True
    assert parent._new_subagent().sent_reasoning_effort() == "high"
