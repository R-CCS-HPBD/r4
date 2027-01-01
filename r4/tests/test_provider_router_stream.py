"""Regression tests for SmartRouter streaming fallback boundaries."""

from __future__ import annotations

from typing import Any, Dict, Iterator, List, Optional

import pytest

from r4.providers import (
    ModelCapabilities,
    Provider,
    ProviderHealth,
    ProviderRegistry,
    ProviderStatus,
)
from r4.providers.router import RoutingStrategy, SmartRouter


class _RecordingRegistry(ProviderRegistry):
    """In-memory registry that also exposes latency/error recording calls."""

    def __init__(self) -> None:
        super().__init__()
        self.successes: List[tuple[str, float]] = []
        self.errors: List[tuple[str, str]] = []

    def record_success(self, name: str, latency_ms: float) -> None:
        self.successes.append((name, latency_ms))
        super().record_success(name, latency_ms)

    def record_error(self, name: str, error: str) -> None:
        self.errors.append((name, error))
        super().record_error(name, error)


class _FakeProvider(Provider):
    """Provider with a scripted stream and no external dependencies."""

    def __init__(
        self,
        name: str,
        *,
        is_local: bool,
        chunks: tuple[str, ...] = (),
        error: Optional[Exception] = None,
    ) -> None:
        self._name = name
        self._is_local = is_local
        self._chunks = chunks
        self._error = error
        self.stream_calls: List[Dict[str, Any]] = []

    @property
    def name(self) -> str:
        return self._name

    @property
    def is_local(self) -> bool:
        return self._is_local

    def health(self) -> ProviderHealth:
        return ProviderHealth(status=ProviderStatus.HEALTHY, latency_ms=1.0)

    def chat(
        self,
        messages: List[Dict[str, Any]],
        *,
        model: Optional[str] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        return {"provider": self.name}

    def stream(
        self,
        messages: List[Dict[str, Any]],
        *,
        model: Optional[str] = None,
        **kwargs: Any,
    ) -> Iterator[str]:
        self.stream_calls.append({"messages": messages, "model": model, "kwargs": kwargs})
        for chunk in self._chunks:
            yield chunk
        if self._error is not None:
            raise self._error

    def cost_per_1k(self, model: Optional[str] = None) -> float:
        return 0.0

    def model_capabilities(self, model: Optional[str] = None) -> ModelCapabilities:
        return ModelCapabilities()


def _router_for(
    local: _FakeProvider, remote: _FakeProvider
) -> tuple[SmartRouter, _RecordingRegistry]:
    registry = _RecordingRegistry()
    registry.register(remote)
    registry.register(local)
    router = SmartRouter(registry, strategy=RoutingStrategy.LOCAL_FIRST)
    return router, registry


def _assert_post_output_failure_is_terminal(
    messages: List[Dict[str, Any]], call_kwargs: Dict[str, Any]
) -> None:
    # A failure after output is terminal: no fallback may replay the stream.
    local = _FakeProvider(
        "local",
        is_local=True,
        chunks=("local-1",),
        error=RuntimeError("post-output failure"),
    )
    remote = _FakeProvider("remote", is_local=False, chunks=("remote-1",))
    router, registry = _router_for(local, remote)

    stream = router.stream(
        messages, model="test-model", strategy=RoutingStrategy.LOCAL_FIRST, **call_kwargs
    )
    assert next(stream) == "local-1"
    with pytest.raises(RuntimeError, match="post-output failure"):
        next(stream)

    assert remote.stream_calls == []
    assert [name for name, _ in registry.successes] == ["local"]
    assert registry.errors == [("local", "post-output failure")]


def _assert_pre_output_failure_falls_back(
    messages: List[Dict[str, Any]], call_kwargs: Dict[str, Any]
) -> None:
    # A pre-output failure falls through, preserving arguments and chunk order.
    local = _FakeProvider("local", is_local=True, error=RuntimeError("pre-output failure"))
    remote = _FakeProvider("remote", is_local=False, chunks=("remote-1", "remote-2", "remote-3"))
    router, registry = _router_for(local, remote)

    chunks = list(
        router.stream(
            messages,
            model="test-model",
            strategy=RoutingStrategy.LOCAL_FIRST,
            **call_kwargs,
        )
    )

    assert chunks == ["remote-1", "remote-2", "remote-3"]
    expected_call = {"messages": messages, "model": "test-model", "kwargs": call_kwargs}
    assert local.stream_calls == [expected_call]
    assert remote.stream_calls == [expected_call]
    assert [name for name, _ in registry.successes] == ["remote"]
    assert registry.errors == [("local", "pre-output failure")]
    assert registry.stats_for("remote").total_requests == 1


def test_stream_fallback_boundaries_and_first_chunk_latency() -> None:
    messages = [{"role": "user", "content": "hello"}]
    call_kwargs = {"temperature": 0.25, "max_tokens": 17, "request_tag": "kept"}

    _assert_post_output_failure_is_terminal(messages, call_kwargs)
    _assert_pre_output_failure_falls_back(messages, call_kwargs)
