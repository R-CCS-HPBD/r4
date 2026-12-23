"""C-6b (D-37): public streaming APIs use the workstation lease relay."""

from __future__ import annotations

import json
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

import r4.client as client_module
from r4._http import HTTPCore
from r4.chat_types import ChatMessage
from r4.client import Client
from r4.project import ProjectConfig
from r4.source import Source, get_source_store

GW = "https://univ.example"
PUBLIC_URL = "https://api.public.example"
PROVIDER_KEY = "provider-key-not-for-the-wire"
MODEL = "gpt-x@pub"
CONTENT_CHUNKS = [
    {"choices": [{"index": 0, "delta": {"content": "relay "}, "finish_reason": None}]},
    {"choices": [{"index": 0, "delta": {"content": "content"}, "finish_reason": "stop"}]},
]
RAW_CHUNKS = [
    {"choices": [{"index": 0, "delta": {"content": "relay "}, "finish_reason": None}]},
    {"choices": [{"index": 0, "delta": {"content": "content"}, "finish_reason": "stop"}]},
    {
        "choices": [],
        "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
    },
]
AFTER_DONE = {"choices": [{"delta": {"content": "after-done"}}]}


def _sse_lines(chunks: list[dict], done_at: int) -> list[str]:
    lines = [f"data: {json.dumps(chunk)}" for chunk in chunks]
    lines.insert(done_at, "data: [DONE]")
    return lines


CONTENT_LINES = _sse_lines([*CONTENT_CHUNKS, AFTER_DONE], done_at=len(CONTENT_CHUNKS))
RAW_LINES = _sse_lines([*RAW_CHUNKS, AFTER_DONE], done_at=len(RAW_CHUNKS))


@pytest.fixture(autouse=True)
def _isolate_diagnostics():
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()
    yield
    client_module._DIRECT_CALL_DIAGNOSTICS.clear()


class _Projects:
    def __init__(self, project: ProjectConfig):
        self.project = project

    def get_current(self):
        return self.project.project_id

    def get(self, project_id):
        return self.project if project_id == self.project.project_id else None


class _Response:
    def __init__(self, lines: list[str]):
        self.lines = lines

    def iter_lines(self):
        return iter(self.lines)


class _Wire(HTTPCore):
    """Answer lease/control requests and parse SSE through the real HTTP core."""

    def __init__(self, *, sealed: list[str], data_class: str = "non_sensitive"):
        super().__init__(SimpleNamespace(api_key="jwt", gateway_url=GW))
        self.sealed = sealed
        self.data_class = data_class
        self.sent: list[tuple[str, str, dict]] = []
        self.minted = 0
        self._responses = [CONTENT_LINES, RAW_LINES]

    def _record(self, method: str, url: str, kwargs: dict) -> None:
        self.sent.append((method, url, dict(kwargs)))

    def get(self, url, **kwargs):
        self._record("GET", url, kwargs)
        if url.endswith("/user-sources/sealed"):
            return [{"name": name} for name in self.sealed]
        return {"status": "ok", "project": {"data_class": self.data_class}}

    def post(self, url, json_body=None, **kwargs):
        self._record("POST", url, {**kwargs, "json_body": json_body})
        if url == f"{GW}/gw/infer/leases":
            return self._mint(json_body)
        raise AssertionError(f"unexpected blocking request: {url}")

    def _mint(self, body: dict) -> dict:
        self.minted += 1
        assert body["sources"] == ["pub"] and body["default_source"] == "pub"
        sid = f"ws-{self.minted}"
        return {
            "lease_id": f"lease-{self.minted}",
            "token": f"lease-token-{self.minted}",
            "session_id": sid,
            "relay_path": f"/gw/infer/{sid}",
            "project": body["project"],
            "source_ids": ["src-1"],
        }

    def delete(self, url, **kwargs):
        self._record("DELETE", url, kwargs)
        return {}

    @contextmanager
    def stream(self, method, url, **kwargs):
        self._record(method, url, kwargs)
        if not url.endswith("/v1/chat/completions") or not self._responses:
            raise AssertionError(f"unexpected streaming request: {url}")
        yield _Response(self._responses.pop(0))

    def chat_calls(self) -> list[tuple[str, str, dict]]:
        return [call for call in self.sent if call[1].endswith("/v1/chat/completions")]

    def lease_posts(self) -> int:
        return sum(
            1 for method, url, _ in self.sent if method == "POST" and url.endswith("/infer/leases")
        )


def _register_sources() -> None:
    store = get_source_store()
    store.add(Source(name="univ", kind="platform", url=GW, public_via_proxy=True))
    store.add(Source(name="pub", kind="public", url=PUBLIC_URL, api_key=PROVIDER_KEY))


def _client(monkeypatch, wire: _Wire) -> Client:
    project = ProjectConfig(project_id="p1", gateway_url=GW)
    monkeypatch.setattr("r4.project.get_project_manager", lambda: _Projects(project))
    config = SimpleNamespace(
        model=MODEL,
        gateway_url=GW,
        api_key="jwt",
        endpoint_url=None,
        endpoint_provider=None,
        model_routes={},
    )
    client = Client(config=config)
    client._is_umrs_direct = False
    client._http_core = wire
    client._platform_http_core = wire
    client._provider_registry = SimpleNamespace(get=lambda name: None)
    return client


def _assert_relay_request(method: str, url: str, kwargs: dict) -> None:
    assert method == "POST"
    assert url == f"{GW}/gw/infer/ws-1/v1/chat/completions"
    assert kwargs["headers"] == {"Authorization": "Bearer lease-token-1"}
    assert kwargs["provider_request"] is True
    assert kwargs["json_body"]["model"] == "gpt-x"
    assert kwargs["json_body"]["messages"] == [{"role": "user", "content": "hello"}]
    assert kwargs["json_body"]["stream"] is True


def _assert_relay_requests(wire: _Wire) -> None:
    calls = wire.chat_calls()
    assert len(calls) == 2
    for method, url, kwargs in calls:
        _assert_relay_request(method, url, kwargs)
    assert calls[1][2]["json_body"]["stream_options"] == {"include_usage": True}


def _assert_no_provider_key(wire: _Wire) -> None:
    assert not [url for _, url, _ in wire.sent if url.startswith(PUBLIC_URL)]
    assert PROVIDER_KEY not in repr(wire.sent)


def test_public_streaming_and_raw_sse_use_the_lease_relay(monkeypatch) -> None:
    _register_sources()
    wire = _Wire(sealed=["pub"])
    client = _client(monkeypatch, wire)

    content = list(client.chat_stream("hello", model=MODEL))
    raw = list(client.stream_chat_chunks([ChatMessage.user("hello")], model=MODEL))

    assert content == ["relay ", "content"]
    assert raw == RAW_CHUNKS
    assert raw[-1]["usage"] == {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5}

    _assert_relay_requests(wire)
    assert wire.lease_posts() == 1
    _assert_no_provider_key(wire)
    client.close()
