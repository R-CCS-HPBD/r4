"""`r4 mcp register` registers a server together with the tools it serves.

Defect 5 of defect-wave-2026-10-08: the documented bring-your-own-server recipe
registered servers with an empty tool list, and nothing ever discovered them,
so the agent saw a server it could not call. ``register_server`` promised
"tools … will be discovered" and did not. Discovery runs here, in the client
that registers, rather than in UMRS: server-side discovery would make UMRS dial
a caller-supplied URL (an SSRF review the defect deferred).
"""

from __future__ import annotations

import gzip
import json
from argparse import Namespace
from contextlib import contextmanager
from types import SimpleNamespace

import httpx
import pytest

from r4 import mcp as mcp_mod

_TOOLS = [{"name": "fetch", "description": "Fetch a URL"}, "not-a-tool"]


def _respond(payload, status=200):
    @contextmanager
    def stream(method, url, headers=None, timeout=None):
        stream.calls.append((url, headers))
        yield httpx.Response(status, json=payload, request=httpx.Request(method, url))

    stream.calls = []
    return stream


class _ChunkedResponse:
    def __init__(self, chunks, content_length=None):
        self.status_code = 200
        self.headers = {}
        if content_length is not None:
            self.headers["content-length"] = str(content_length)
        self._chunks = chunks
        self.chunks_read = 0

    def iter_bytes(self):
        for chunk in self._chunks:
            self.chunks_read += 1
            yield chunk

    def raise_for_status(self):
        return None

    def json(self):
        raise AssertionError("discovery must not fall back to unbounded response.json()")


def _stream_one(response, calls):
    @contextmanager
    def stream(method, url, headers=None, timeout=None):
        calls.append((method, url, headers, timeout))
        yield response

    return stream


def _client():
    posted = {}

    def post(url, json_body=None, timeout=None):
        posted.update(url=url, body=json_body)
        return {"server_id": "srv-1"}

    parent = SimpleNamespace(
        http=SimpleNamespace(post=post), config=SimpleNamespace(gateway_url="http://gw")
    )
    client = mcp_mod.MCPClient.__new__(mcp_mod.MCPClient)
    client._parent = parent
    return client, posted


def test_discover_tools_reads_the_bridge_listing(monkeypatch):
    stream = _respond({"tools": _TOOLS})
    monkeypatch.setattr(mcp_mod.httpx, "stream", stream)
    assert mcp_mod.discover_tools("http://localhost:8765/") == [_TOOLS[0]]
    assert stream.calls[0][0] == "http://localhost:8765/tools"


def test_discover_tools_sends_the_credential_the_proxy_will_send(monkeypatch):
    stream = _respond([_TOOLS[0]])
    monkeypatch.setattr(mcp_mod.httpx, "stream", stream)
    mcp_mod.discover_tools("http://h", {"token": "s3cret"})
    mcp_mod.discover_tools("http://h", {"token": "s3cret", "header": "X-Api-Key"})
    assert stream.calls[0][1] == {"Authorization": "Bearer s3cret"}
    assert stream.calls[1][1] == {"X-Api-Key": "s3cret"}


@pytest.mark.parametrize(
    "stream",
    [
        _respond({"detail": "nope"}, status=404),
        _respond("not a listing"),
    ],
)
def test_a_server_that_lists_nothing_is_empty_not_an_error(monkeypatch, stream):
    monkeypatch.setattr(mcp_mod.httpx, "stream", stream)
    assert mcp_mod.discover_tools("http://h") == []


def test_unreachable_or_non_http_server_is_empty(monkeypatch):
    def refuse(*_a, **_k):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(mcp_mod.httpx, "stream", refuse)
    assert mcp_mod.discover_tools("http://h") == []
    assert mcp_mod.discover_tools("stdio://npx fetch") == []


def test_discover_tools_refuses_an_oversized_response(monkeypatch):
    limit = mcp_mod.MCP_DISCOVERY_MAX_BYTES
    body = json.dumps({"tools": [_TOOLS[0]], "padding": "x" * limit}).encode()
    chunks = [body[:limit], body[limit : limit + 1], body[limit + 1 :]]
    response = _ChunkedResponse(chunks)
    calls = []
    monkeypatch.setattr(mcp_mod.httpx, "stream", _stream_one(response, calls))
    monkeypatch.setattr(mcp_mod.httpx, "get", lambda *args, **kwargs: response)

    assert mcp_mod.discover_tools("http://h") == []
    assert calls[0][0] == "GET"
    assert response.chunks_read == 2  # The third chunk is never buffered.


def test_discover_tools_rejects_oversized_content_length_before_reading(monkeypatch):
    response = _ChunkedResponse(
        [b'{"tools": [{"name": "partial"}]}'],
        content_length=mcp_mod.MCP_DISCOVERY_MAX_BYTES + 1,
    )
    monkeypatch.setattr(mcp_mod.httpx, "stream", _stream_one(response, []))
    client, posted = _client()

    client.register_server(name="h", url="http://h")

    assert response.chunks_read == 0
    assert posted["body"]["tools"] == []


def test_discover_tools_rejects_a_truncated_declared_body(monkeypatch):
    body = json.dumps({"tools": [_TOOLS[0]]}).encode()
    response = _ChunkedResponse([body], content_length=len(body) + 1)
    monkeypatch.setattr(mcp_mod.httpx, "stream", _stream_one(response, []))

    assert mcp_mod.discover_tools("http://h") == []


def test_discover_tools_accepts_a_compressed_valid_response(monkeypatch):
    body = gzip.compress(json.dumps({"tools": [_TOOLS[0]]}).encode())
    response = httpx.Response(
        200,
        stream=httpx.ByteStream(body),
        headers={"Content-Encoding": "gzip", "Content-Length": str(len(body))},
        request=httpx.Request("GET", "http://h/tools"),
    )
    monkeypatch.setattr(mcp_mod.httpx, "stream", _stream_one(response, []))

    assert mcp_mod.discover_tools("http://h") == [_TOOLS[0]]

    eager = httpx.Response(
        200,
        content=body,
        headers={"Content-Encoding": "gzip", "Content-Length": str(len(body))},
        request=httpx.Request("GET", "http://h/tools"),
    )
    monkeypatch.setattr(mcp_mod.httpx, "stream", _stream_one(eager, []))
    assert mcp_mod.discover_tools("http://h") == [_TOOLS[0]]


def test_register_without_tools_discovers_them(monkeypatch):
    monkeypatch.setattr(mcp_mod.httpx, "stream", _respond({"tools": _TOOLS}))
    client, posted = _client()
    client.register_server(name="fetch", url="http://localhost:8765")
    assert posted["body"]["tools"] == [_TOOLS[0]]


def test_explicit_tools_are_not_rediscovered(monkeypatch):
    """Hatchling registers the tools it already read from the runtime."""
    stream = _respond({"tools": _TOOLS})
    monkeypatch.setattr(mcp_mod.httpx, "stream", stream)
    client, posted = _client()
    client.register_server(name="h", url="http://h", tools=[])
    assert stream.calls == [] and posted["body"]["tools"] == []


def test_cli_reports_the_tool_count_and_warns_at_zero(monkeypatch, capsys):
    from r4._cli.mcp import _cmd_mcp_register

    calls = {}
    client = SimpleNamespace(
        mcp=SimpleNamespace(register_server=lambda **kw: calls.update(kw) or {"server_id": "srv-1"})
    )
    args = Namespace(
        name="fetch",
        url="http://localhost:8765",
        description="",
        auth_type="bearer",
        auth_token="t",
        as_json=False,
    )
    monkeypatch.setattr(mcp_mod.httpx, "stream", _respond({"tools": [_TOOLS[0]]}))
    _cmd_mcp_register(args, client)
    out = capsys.readouterr().out
    assert calls["tools"] == [_TOOLS[0]] and "Tools: 1 (fetch)" in out

    monkeypatch.setattr(mcp_mod.httpx, "stream", _respond({"tools": []}))
    _cmd_mcp_register(args, client)
    out = capsys.readouterr().out
    assert "Tools: 0" in out and "cannot call it" in out
