"""ADR-131 S-6: ``source_tree`` and ``source_import`` over the platform server."""

from __future__ import annotations

import json

import httpx
import pytest

from r4_mcp.servers.platform import PlatformServer

SOURCE = "src-0123456789abcdef"
NO_WORKER = "server lane not available: no transfer worker answers on this server"


def _server(answer: httpx.Response) -> tuple[PlatformServer, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return answer

    server = PlatformServer(
        gateway_url="http://gateway-test:8000",
        api_key="test-key",
        http_transport=httpx.MockTransport(handler),
    )
    return server, seen


async def _call(server: PlatformServer, name: str, **arguments: object) -> dict:
    return await server.handle_call_tool({"name": name, "arguments": arguments})


@pytest.mark.asyncio
async def test_tree_lists_sources_then_one_folder():
    server, seen = _server(httpx.Response(200, json={"entries": []}))
    assert not (await _call(server, "source_tree"))["isError"]
    await _call(server, "source_tree", source_id=SOURCE, path="cam a/day&1")
    assert [request.url.path for request in seen] == [
        "/gw/sources",
        f"/gw/sources/{SOURCE}/tree",
    ]
    assert seen[1].url.params["path"] == "cam a/day&1"
    assert seen[1].extensions["timeout"]["read"] > 45  # the server's own wait


@pytest.mark.asyncio
async def test_import_posts_the_paths_and_returns_the_parent_job():
    server, seen = _server(httpx.Response(202, json={"job_id": "job-1", "files": 1}))
    result = await _call(
        server, "source_import", source_id=SOURCE, paths=["a.mp4"], bucket="my-bucket"
    )
    assert json.loads(result["content"][0]["text"])["job_id"] == "job-1"
    (request,) = seen
    assert (request.method, request.url.path) == ("POST", f"/gw/sources/{SOURCE}/import")
    assert json.loads(request.content) == {
        "paths": ["a.mp4"],
        "bucket": "my-bucket",
        "prefix": "",
    }


@pytest.mark.asyncio
async def test_an_import_that_times_out_says_it_may_be_queued():
    waits: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        waits.append(request.extensions["timeout"]["read"])
        raise httpx.ReadTimeout("", request=request)

    server = PlatformServer(http_transport=httpx.MockTransport(handler))
    result = await _call(
        server, "source_import", source_id=SOURCE, paths=["a.mp4"], bucket="my-bucket"
    )
    text = result["content"][0]["text"]
    assert result["isError"] and "may already be queued" in text and "job_list" in text
    assert len(waits) == 1 and 90 < waits[0] < 120  # the edge gives up at 120 s


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("tool", "arguments"),
    [("source_tree", {}), ("source_import", {"paths": ["a"], "bucket": "my-bucket"})],
)
async def test_a_refusal_shows_the_servers_message(tool: str, arguments: dict):
    server, _seen = _server(httpx.Response(503, json={"message": NO_WORKER}))
    result = await _call(server, tool, source_id=SOURCE, **arguments)
    assert result["isError"] and NO_WORKER in result["content"][0]["text"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("tool", "arguments"),
    [("source_tree", {}), ("source_import", {"paths": ["a"], "bucket": "my-bucket"})],
)
async def test_an_id_that_is_a_path_reaches_no_route(tool: str, arguments: dict):
    server, seen = _server(httpx.Response(200, json={}))
    result = await _call(server, tool, source_id="../jobs/job-1/cancel", **arguments)
    assert result["isError"] and seen == []


def test_import_is_declared_a_write_and_takes_no_credential():
    tools = {tool.name: tool.to_mcp_format() for tool in PlatformServer().tools}
    assert "risk: elevated" in tools["source_import"]["description"]
    schema = tools["source_import"]["inputSchema"]["properties"]
    assert schema["paths"]["items"] == {"type": "string"}
    names = set(schema) | set(tools["source_tree"]["inputSchema"]["properties"])
    assert not names & {"credential", "password", "token", "username"}
