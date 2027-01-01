"""ADR-129 D-5: ``reasoning_effort`` reaches the model or is dropped with a reason.

Plain HTTP posts it verbatim; the OpenAI-compatible and LiteLLM provider routes
now forward it (and ``top_p``) as keyword arguments; Ollama, Bedrock and the
Bedrock HTTP adapter do not honour it, so it is dropped there with one warning
naming the route.
"""

from __future__ import annotations

import logging
from types import SimpleNamespace
from typing import Any

import pytest

from r4.client import Client
from r4.config import Config
from r4.providers.bedrock import BedrockProvider
from r4.providers.litellm import LiteLLMProvider
from r4.providers.ollama import OllamaProvider
from r4.providers.openai_compat import OpenAICompatibleProvider

_OK = {"choices": [{"message": {"content": "ok"}}]}
_PAYLOAD = {
    "model": "provider-model",
    "messages": [{"role": "user", "content": "hi"}],
    "temperature": 0.4,
    "top_p": 0.9,
    "reasoning_effort": "high",
}


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    registry = tmp_path / "r4" / "sources.json"
    registry.parent.mkdir(parents=True, exist_ok=True)
    registry.write_text('{"sources": []}', encoding="utf-8")


def _recording(base: type) -> Any:
    """A provider of class ``base`` that records the keyword arguments it gets."""

    class Recording(base):  # type: ignore[misc, valid-type]
        def chat(self, messages, **kwargs):
            self.calls.append(kwargs)
            return _OK

        def stream(self, messages, **kwargs):
            self.calls.append(kwargs)
            yield "ok"

    provider = Recording.__new__(Recording)
    provider.calls = []
    return provider


def _client(provider: Any = None, **config: Any) -> Client:
    client = Client(config=Config(model="provider-model", **config))
    client._provider_for_route = lambda _route: provider  # type: ignore[method-assign]
    return client


def test_which_routes_honour_it() -> None:
    bare = BedrockProvider.__new__(BedrockProvider)
    assert _client(None).honours_reasoning_effort("m") is True  # HTTP posts it verbatim
    for kind in (OpenAICompatibleProvider, LiteLLMProvider):
        assert _client(kind.__new__(kind)).honours_reasoning_effort("m") is True
    assert _client(OllamaProvider.__new__(OllamaProvider)).honours_reasoning_effort("m") is False
    assert _client(bare).honours_reasoning_effort("m") is False
    assert _client(object()).honours_reasoning_effort("m") is False


def test_a_display_asks_without_a_gate_a_probe_or_a_lease(monkeypatch) -> None:
    """Every snapshot of the console asks: only a named source can answer no."""
    ollama = _client(OllamaProvider.__new__(OllamaProvider), model_routes={"m": "platform"})
    for name in ("_resolve_gated_route", "_refuse_public_route_for_sensitive_project"):
        monkeypatch.setattr(ollama, name, lambda *_a: pytest.fail("asked the gate"))
    monkeypatch.setattr("r4.model_routing.discover_public_source", lambda *_a: pytest.fail("probe"))
    monkeypatch.setattr(ollama, "_lease_relay_project", lambda _route: None)
    assert ollama.drops_reasoning_effort("m") is True
    assert ollama.drops_reasoning_effort("bare") is False  # only a probe could tell
    monkeypatch.setattr(ollama, "_lease_relay_project", lambda _route: "p")
    assert ollama.drops_reasoning_effort("m") is False  # the relay is plain HTTP
    assert _client(None, model_routes={"m": "platform"}).drops_reasoning_effort("m") is False


def test_the_bedrock_http_adapter_does_not_honour_it() -> None:
    client = _client(None, endpoint_provider="bedrock")
    assert client._route_honours_effort(SimpleNamespace(kind="public", source_name=None)) is False
    # A source-bound route bypasses the adapter (``_http_for_route``).
    assert client._route_honours_effort(SimpleNamespace(kind="public", source_name="s")) is True
    assert client._route_honours_effort(SimpleNamespace(kind="platform", source_name=None))


@pytest.mark.parametrize("kind", [OpenAICompatibleProvider, LiteLLMProvider])
def test_provider_routes_forward_it_and_top_p(kind) -> None:
    provider = _recording(kind)
    client = _client(provider)
    client._request(dict(_PAYLOAD))
    list(client._stream_request(dict(_PAYLOAD)))
    for kwargs in provider.calls:
        assert kwargs["reasoning_effort"] == "high"
        assert kwargs["top_p"] == 0.9


def test_provider_routes_send_nothing_when_unset() -> None:
    provider = _recording(OpenAICompatibleProvider)
    client = _client(provider)
    bare = {k: v for k, v in _PAYLOAD.items() if k not in ("top_p", "reasoning_effort")}
    client._request(dict(bare))
    list(client._stream_request(dict(bare)))
    for kwargs in provider.calls:
        assert "reasoning_effort" not in kwargs and "top_p" not in kwargs


def test_a_route_that_does_not_honour_it_drops_it_with_one_warning(caplog) -> None:
    provider = _recording(OllamaProvider)
    client = _client(provider)
    with caplog.at_level(logging.WARNING, logger="r4.client"):
        client._request(dict(_PAYLOAD))
        list(client._stream_request(dict(_PAYLOAD)))
    for kwargs in provider.calls:
        assert "reasoning_effort" not in kwargs
        assert kwargs["top_p"] == 0.9
    warnings = [r for r in caplog.records if "reasoning_effort" in r.getMessage()]
    assert len(warnings) == 1


def test_plain_http_posts_it_verbatim() -> None:
    client = _client(None)
    sent: list[dict[str, Any]] = []

    def post(_url, *, json_body, **_kw):
        sent.append(json_body)
        return _OK

    client.http.post = post  # type: ignore[method-assign]
    client._request(dict(_PAYLOAD))
    assert sent[0]["reasoning_effort"] == "high"
