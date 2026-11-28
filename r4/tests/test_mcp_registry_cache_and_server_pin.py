"""MCPClient: registry changes drop the tool cache; invoke can name a server.

2026-11-23 hunt #28: ``list_tools`` cached the registry's tool list per
client, and ``register_server`` / ``unregister_server`` never cleared it, so
an agent that registered a server and then listed tools (as the register
tool tells it to) did not see the new tools, and an unregistered server's
tools stayed listed. Hunt #27: ``invoke`` sent only the bare tool name, so a
caller could not say which of several same-named tools to run.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4.mcp import MCPClient


@pytest.fixture(autouse=True)
def _scratch_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / ".config"))


class _Http:
    """The registry behind the gateway: tools follow registrations."""

    def __init__(self) -> None:
        self.servers: dict[str, list[str]] = {"calc": ["add"]}
        self.posts: list[tuple[str, dict[str, Any]]] = []

    def get(self, url: str, **_kw: Any) -> list[dict[str, Any]]:
        return [{"name": t, "server": s} for s, tools in self.servers.items() for t in tools]

    def post(self, url: str, json_body: dict[str, Any], **_kw: Any) -> dict[str, Any]:
        self.posts.append((url, json_body))
        if url.endswith("/servers"):
            self.servers[json_body["name"]] = [t["name"] for t in json_body["tools"]]
            return {"server_id": f"mcp-{json_body['name']}"}
        return {"content": [{"type": "text", "text": "ok"}], "server": json_body.get("server")}

    def delete(self, url: str, **_kw: Any) -> None:
        self.servers.pop(url.rsplit("/", 1)[-1], None)


def _client() -> tuple[MCPClient, _Http]:
    http = _Http()
    parent = SimpleNamespace(
        http=http, config=SimpleNamespace(gateway_url="http://gw.test"), _api_prefix="/gw"
    )
    return MCPClient(parent), http  # type: ignore[arg-type]


def _names(mcp: MCPClient) -> list[str]:
    return sorted(f"{t.server}.{t.name}" for t in mcp.list_tools())


def test_register_server_shows_the_new_tools_on_the_next_listing() -> None:
    mcp, _http = _client()
    assert _names(mcp) == ["calc.add"]
    mcp.register_server("calc2", "http://calc2.test", tools=[{"name": "mul"}])
    assert _names(mcp) == ["calc.add", "calc2.mul"]


def test_unregister_server_drops_its_tools_from_the_next_listing() -> None:
    mcp, _http = _client()
    assert _names(mcp) == ["calc.add"]
    mcp.unregister_server("calc")
    assert _names(mcp) == []


def test_invoke_sends_the_named_server() -> None:
    mcp, http = _client()
    result = mcp.invoke("add", _server="calc", a=1)
    assert result.success
    assert http.posts[-1][1] == {"tool": "add", "arguments": {"a": 1}, "server": "calc"}


def test_invoke_without_a_server_sends_none() -> None:
    mcp, http = _client()
    mcp.invoke("add", a=1)
    assert http.posts[-1][1] == {"tool": "add", "arguments": {"a": 1}}
