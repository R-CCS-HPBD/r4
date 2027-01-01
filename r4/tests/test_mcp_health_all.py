"""Aggregate and single-server behaviour for ``r4 mcp health``."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

from r4._cli.mcp import MCPCommand, _cmd_mcp_health
from r4.errors import APIError, R4Error


def _client(servers, probe_results):
    return SimpleNamespace(
        mcp=SimpleNamespace(
            list_servers=Mock(return_value=servers),
            check_server_health=Mock(side_effect=probe_results),
        )
    )


def test_health_parser_accepts_a_missing_server_id():
    parser = ArgumentParser()
    MCPCommand().register(parser.add_subparsers())

    args = parser.parse_args(["mcp", "health"])

    assert args.server_id is None


@pytest.mark.parametrize("server_id", [None, "srv-a"])
def test_health_parser_accepts_json(server_id):
    parser = ArgumentParser()
    MCPCommand().register(parser.add_subparsers())
    argv = ["mcp", "health", "--json"]
    if server_id is not None:
        argv.append(server_id)

    args = parser.parse_args(argv)

    assert args.server_id == server_id
    assert args.as_json is True


def test_health_without_id_probes_every_canonical_server_id(capsys):
    client = _client(
        [
            {"server_id": "srv-a", "id": "legacy-a", "name": "alpha"},
            {"server_id": "srv-b", "id": "legacy-b", "name": "beta"},
        ],
        [
            {"server": "alpha", "healthy": True, "status": "healthy"},
            {"server": "beta", "healthy": False, "status": "unreachable (probe)"},
        ],
    )

    _cmd_mcp_health(Namespace(server_id=None), client)

    client.mcp.list_servers.assert_called_once_with()
    assert client.mcp.check_server_health.call_args_list == [call("srv-a"), call("srv-b")]
    output = capsys.readouterr().out
    assert "Server: alpha (srv-a)" in output
    assert "Server: beta (srv-b)" in output
    assert "✅ Server health: healthy" in output
    assert "❌ Server health: unhealthy" in output
    assert output.rstrip().endswith("Summary: 1/2 healthy")


def test_health_without_id_reports_an_empty_registry(capsys):
    client = _client([], [])

    _cmd_mcp_health(Namespace(server_id=None), client)

    client.mcp.list_servers.assert_called_once_with()
    client.mcp.check_server_health.assert_not_called()
    assert capsys.readouterr().out == "No MCP servers registered.\n"


def test_health_without_id_continues_after_a_probe_failure(capsys):
    client = _client(
        [
            {"server_id": "srv-a", "name": "alpha"},
            {"server_id": "srv-b", "name": "beta"},
            {"server_id": "srv-c", "name": "gamma"},
        ],
        [
            {"server": "alpha", "healthy": True, "status": "healthy"},
            R4Error("gateway unavailable"),
            {"server": "gamma", "healthy": True, "status": "healthy"},
        ],
    )

    _cmd_mcp_health(Namespace(server_id=None), client)

    assert client.mcp.check_server_health.call_args_list == [
        call("srv-a"),
        call("srv-b"),
        call("srv-c"),
    ]
    output = capsys.readouterr().out
    assert "Server: beta (srv-b)" in output
    assert "health check failed: gateway unavailable" in output
    assert "Server: gamma (srv-c)" in output
    assert output.rstrip().endswith("Summary: 2/3 healthy")


def test_health_all_json_emits_machine_readable_summary(capsys):
    healthy_result = {"server": "alpha", "healthy": True, "status": "healthy"}
    client = _client(
        [
            {"server_id": "srv-a", "name": "alpha"},
            {"server_id": "srv-b", "name": "beta"},
        ],
        [healthy_result, R4Error("gateway unavailable")],
    )

    _cmd_mcp_health(Namespace(server_id=None, as_json=True), client)

    assert client.mcp.check_server_health.call_args_list == [call("srv-a"), call("srv-b")]
    assert json.loads(capsys.readouterr().out) == {
        "servers": [
            healthy_result,
            {"healthy": False, "status": "health check failed: gateway unavailable"},
        ],
        "healthy": 1,
        "total": 2,
    }


def test_health_without_id_does_not_swallow_registry_listing_failures():
    client = _client([], [])
    client.mcp.list_servers.side_effect = R4Error("registry unavailable")

    with pytest.raises(R4Error, match="registry unavailable"):
        _cmd_mcp_health(Namespace(server_id=None), client)

    client.mcp.check_server_health.assert_not_called()


def test_health_with_id_retains_remote_output_and_skips_registry_listing(capsys):
    client = _client(
        [],
        [{"server": "alpha", "healthy": True, "status": "healthy"}],
    )

    _cmd_mcp_health(Namespace(server_id="srv-a"), client)

    client.mcp.list_servers.assert_not_called()
    client.mcp.check_server_health.assert_called_once_with("srv-a")
    assert capsys.readouterr().out == "✅ Server health: healthy\n   Status: healthy\n"


def test_health_with_id_json_emits_result_without_status_lines(capsys):
    result = {
        "server": "alpha",
        "server_id": "srv-a",
        "url": "https://example.invalid/health",
        "healthy": True,
        "status": "healthy",
        "checked_at": "2026-12-29T00:00:00+00:00",
    }
    client = _client([], [result])

    _cmd_mcp_health(Namespace(server_id="srv-a", as_json=True), client)

    client.mcp.list_servers.assert_not_called()
    client.mcp.check_server_health.assert_called_once_with("srv-a")
    assert json.loads(capsys.readouterr().out) == result


def test_health_with_id_retains_the_local_404_fallback(monkeypatch, capsys):
    client = _client(
        [{"id": "local-a", "name": "alpha", "url": "https://example.invalid/health"}],
        [APIError("not found", status_code=404)],
    )
    opened = []

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

    def urlopen(request, timeout):
        opened.append((request.full_url, request.get_method(), timeout))
        return Response()

    monkeypatch.setattr("urllib.request.urlopen", urlopen)

    _cmd_mcp_health(Namespace(server_id="local-a"), client)

    client.mcp.list_servers.assert_called_once_with()
    client.mcp.check_server_health.assert_called_once_with("local-a")
    assert opened == [("https://example.invalid/health", "HEAD", 5)]
    output = capsys.readouterr().out
    assert output.startswith(
        "✅ Server health: healthy\n"
        "   Status: healthy\n"
        "   URL:    https://example.invalid/health\n"
        "   Checked: "
    )
