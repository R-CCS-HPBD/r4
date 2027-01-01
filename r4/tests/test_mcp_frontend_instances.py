"""Front-end MCP instance listing, stopping, and call-error regressions (SH-M2)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from r4._cli import mcp as mcp_cli
from r4.errors import APIError
from r4.mcp import MCPClient

INSTANCES = [
    {
        "instance_id": "job-1",
        "server_id": "srv-1",
        "server": "frontend-tools",
        "state": "running",
        "attempt": 1,
        "started_at": "2026-12-25T00:00:00Z",
        "last_check": "2026-12-25T00:01:00Z",
    },
    {
        "instance_id": "job-2",
        "server_id": "srv-2",
        "server": "other-tools",
        "state": "starting",
        "attempt": 2,
        "started_at": "2026-12-25T00:02:00Z",
        "last_check": "2026-12-25T00:03:00Z",
    },
]


class _FakeHTTP:
    def __init__(self, *, get_payload=None, delete_payload=None, post_payload=None):
        self.get_payload = get_payload
        self.delete_payload = delete_payload
        self.post_payload = post_payload
        self.calls = []

    def get(self, url, timeout=None):
        self.calls.append(("GET", url, timeout))
        return self.get_payload

    def delete(self, url, timeout=None):
        self.calls.append(("DELETE", url, timeout))
        return self.delete_payload

    def post(self, url, timeout=None):
        self.calls.append(("POST", url, timeout))
        if isinstance(self.post_payload, Exception):
            raise self.post_payload
        return self.post_payload


def _mcp_client(http):
    parent = SimpleNamespace(
        http=http,
        config=SimpleNamespace(gateway_url="http://gw", direct_umrs=False),
    )
    return MCPClient(parent)


def _hatch_args(*argv):
    parser = ArgumentParser()
    mcp_cli.MCPCommand().register(parser.add_subparsers())
    return parser.parse_args(["mcp", "hatch", *argv])


def _frontend_client(*, instances=None, stop_result=None, stop_error=None):
    stop = Mock(return_value=stop_result)
    if stop_error is not None:
        stop.side_effect = stop_error
    return SimpleNamespace(
        mcp=SimpleNamespace(
            list_instances=Mock(return_value=list(instances or [])),
            stop_instance=stop,
        )
    )


def _run_hatch(args, client, monkeypatch):
    monkeypatch.setattr("r4.client.Client", lambda: client)
    mcp_cli.cmd_mcp_hatch(args)


def test_list_instances_gets_the_gateway_route_and_returns_bare_list():
    http = _FakeHTTP(get_payload=INSTANCES)

    result = _mcp_client(http).list_instances()

    assert result == INSTANCES
    assert http.calls == [("GET", "http://gw/gw/mcp/instances", 30)]


def test_stop_instance_percent_encodes_the_id_and_returns_the_response():
    response = {"status": "stopped", "instance_id": "job 1/x"}
    http = _FakeHTTP(delete_payload=response)

    result = _mcp_client(http).stop_instance("job 1/x")

    assert result == response
    assert http.calls == [("DELETE", "http://gw/gw/mcp/instances/job%201%2Fx", 30)]


def test_hatch_list_frontend_prints_instances_without_building_a_bridge(monkeypatch, capsys):
    client = _frontend_client(instances=INSTANCES)
    bridge = Mock()
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", bridge)

    _run_hatch(_hatch_args("list", "--placement", "frontend"), client, monkeypatch)

    client.mcp.list_instances.assert_called_once_with()
    bridge.assert_not_called()
    output = capsys.readouterr().out
    for instance in INSTANCES:
        assert instance["instance_id"] in output
        assert instance["server"] in output
        assert instance["state"] in output


def test_hatch_list_frontend_json_prints_the_bare_list(monkeypatch, capsys):
    client = _frontend_client(instances=INSTANCES)
    bridge = Mock()
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", bridge)

    _run_hatch(_hatch_args("list", "--placement", "frontend", "--json"), client, monkeypatch)

    assert json.loads(capsys.readouterr().out) == INSTANCES
    client.mcp.list_instances.assert_called_once_with()
    bridge.assert_not_called()


def test_hatch_list_frontend_empty_list_is_actionable(monkeypatch, capsys):
    client = _frontend_client()
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", Mock())

    _run_hatch(_hatch_args("list", "--placement", "frontend"), client, monkeypatch)

    output = capsys.readouterr().out
    assert len(output.splitlines()) == 1
    assert "no front-end instance is running" in output.lower()


def test_hatch_list_without_placement_keeps_using_the_local_bridge(monkeypatch, capsys):
    client = SimpleNamespace()
    bridge = Mock()
    bridge.list_packages = Mock(return_value=[])
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", Mock(return_value=bridge))

    _run_hatch(_hatch_args("list"), client, monkeypatch)

    mcp_cli._hatch_bridge.assert_called_once_with(client)
    bridge.list_packages.assert_called_once_with(include_available=False)
    assert "No installed Hatch! packages." in capsys.readouterr().out


def test_hatch_stop_frontend_stops_and_prints_the_answer(monkeypatch, capsys):
    client = _frontend_client(stop_result={"status": "stopped", "instance_id": "job-1"})

    _run_hatch(_hatch_args("stop", "job-1", "--placement", "frontend"), client, monkeypatch)

    client.mcp.stop_instance.assert_called_once_with("job-1")
    output = capsys.readouterr().out
    assert "job-1" in output
    assert "stopped" in output.lower()


def test_hatch_stop_requires_frontend_placement_and_sends_nothing(monkeypatch, capsys):
    client = _frontend_client()

    with pytest.raises(SystemExit) as exc_info:
        _run_hatch(_hatch_args("stop", "job-1"), client, monkeypatch)

    assert exc_info.value.code != 0
    client.mcp.stop_instance.assert_not_called()
    error = capsys.readouterr().err
    assert "--placement frontend" in error
    assert "disconnect" in error


def test_hatch_stop_surfaces_the_server_404_and_exits_nonzero(monkeypatch, capsys):
    message = "mcp.not_found: no such front-end instance"
    client = _frontend_client(
        stop_error=APIError(message, status_code=404, error_code="mcp.not_found")
    )

    with pytest.raises(SystemExit) as exc_info:
        _run_hatch(_hatch_args("stop", "job-1", "--placement", "frontend"), client, monkeypatch)

    assert exc_info.value.code != 0
    assert message in capsys.readouterr().err


def test_hatch_restart_posts_to_the_instance_restart_route():
    receipt = {
        "instance_id": "job/1",
        "status": "restarting",
    }
    http = _FakeHTTP(post_payload=receipt)
    client = _mcp_client(http)

    assert client.restart_instance("job/1") == receipt
    assert http.calls == [("POST", "http://gw/gw/mcp/instances/job%2F1/restart", 30)]

    not_found = APIError("Instance not found: job-2", status_code=404, error_code="mcp.not_found")
    http = _FakeHTTP(post_payload=not_found)
    with pytest.raises(APIError) as error:
        _mcp_client(http).restart_instance("job-2")
    assert error.value is not_found
    assert http.calls == [("POST", "http://gw/gw/mcp/instances/job-2/restart", 30)]
    assert not any(call[0] == "DELETE" for call in http.calls)


def test_hatch_restart_prints_the_public_receipt(monkeypatch, capsys):
    receipt = {
        "instance_id": "job/1",
        "server": "frontend-tools",
        "state": "restarting",
        "attempt": 3,
    }
    client = SimpleNamespace(mcp=SimpleNamespace(restart_instance=Mock(return_value=receipt)))

    _run_hatch(_hatch_args("restart", "job/1", "--placement", "frontend"), client, monkeypatch)

    output = capsys.readouterr().out
    assert "job/1" in output
    assert "frontend-tools" in output
    assert "restarting" in output
    assert "3" in output


def test_hatch_restart_fills_sparse_receipt_from_public_instance_metadata(monkeypatch, capsys):
    client = SimpleNamespace(
        mcp=SimpleNamespace(
            restart_instance=Mock(return_value={"status": "restarting", "instance_id": "job-1"}),
            list_instances=Mock(return_value=[INSTANCES[0]]),
        )
    )

    _run_hatch(_hatch_args("restart", "job-1", "--placement", "frontend"), client, monkeypatch)

    output = capsys.readouterr().out
    assert "job-1" in output
    assert "frontend-tools" in output
    assert "restarting" in output
    assert "Attempt: 1" in output


def test_hatch_restart_json_does_not_echo_private_receipt_fields(monkeypatch, capsys):
    client = SimpleNamespace(
        mcp=SimpleNamespace(
            restart_instance=Mock(
                return_value={
                    "instance_id": "job-1",
                    "server": "frontend-tools",
                    "state": "restarting",
                    "attempt": 3,
                    "backend_ref": "container-secret",
                    "auth_config": {"token": "secret"},
                }
            )
        )
    )

    _run_hatch(
        _hatch_args("restart", "job-1", "--placement", "frontend", "--json"),
        client,
        monkeypatch,
    )

    assert json.loads(capsys.readouterr().out) == {
        "instance_id": "job-1",
        "server": "frontend-tools",
        "state": "restarting",
        "attempt": 3,
    }


def test_hatch_restart_requires_frontend_placement(monkeypatch, capsys):
    client = SimpleNamespace(mcp=SimpleNamespace(restart_instance=Mock()))
    with pytest.raises(SystemExit):
        _run_hatch(_hatch_args("restart", "job-1"), client, monkeypatch)
    client.mcp.restart_instance.assert_not_called()
    assert "--placement frontend" in capsys.readouterr().err


def test_hatch_restart_rejects_an_empty_instance_id_during_parsing():
    parser = ArgumentParser()
    mcp_cli.MCPCommand().register(parser.add_subparsers())

    with pytest.raises(SystemExit) as error:
        parser.parse_args(["mcp", "hatch", "restart", "", "--placement", "frontend"])
    assert error.value.code == 2


def test_hatch_restart_preserves_typed_refusal(monkeypatch, capsys):
    message = "Instance is already restarting; wait for the active attempt."
    client = SimpleNamespace(
        mcp=SimpleNamespace(
            restart_instance=Mock(
                side_effect=APIError(message, status_code=409, error_code="mcp.restart_refused")
            )
        )
    )
    with pytest.raises(SystemExit):
        _run_hatch(_hatch_args("restart", "job-1", "--placement", "frontend"), client, monkeypatch)
    assert message in capsys.readouterr().err


def test_restart_instance_preserves_http_typed_refusal_without_retry():
    refusal = APIError(
        "Instance is already restarting; wait for the active attempt.",
        status_code=409,
        error_code="mcp.restart_refused",
    )
    http = _FakeHTTP(post_payload=refusal)

    with pytest.raises(APIError) as caught:
        _mcp_client(http).restart_instance("job/1")

    assert caught.value is refusal
    assert caught.value.details["code"] == "mcp.restart_refused"
    assert http.calls == [("POST", "http://gw/gw/mcp/instances/job%2F1/restart", 30)]


def test_unknown_hatch_command_names_stop(monkeypatch, capsys):
    with pytest.raises(SystemExit):
        _run_hatch(Namespace(hatch_command="not-a-verb"), SimpleNamespace(), monkeypatch)

    assert "stop" in capsys.readouterr().err


@pytest.mark.parametrize("method_name", ["invoke", "call_tool"])
def test_instance_not_running_message_reaches_the_tool_caller_unchanged(method_name):
    message = (
        "No running front-end instance for server 'frontend-tools'. "
        "Start one with `r4 mcp hatch start frontend-tools --placement frontend`."
    )
    http = SimpleNamespace(
        post=Mock(
            side_effect=APIError(
                message,
                status_code=409,
                error_code="mcp.instance_not_running",
            )
        )
    )

    client = _mcp_client(http)
    if method_name == "invoke":
        result = client.invoke("search", arguments={}, server="frontend-tools")
    else:
        result = client.call_tool("frontend-tools", "search", {})

    assert result.success is False
    assert result.error is not None
    assert message in result.error
