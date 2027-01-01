"""Placement and trust metadata for MCP registration and display (D-21)."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from r4._cli.mcp import _cmd_mcp_info, _cmd_mcp_list, _cmd_mcp_register
from r4.cli import _build_parser
from r4.mcp import MCPClient


class _RecordingHTTP:
    def __init__(self):
        self.calls = []

    def post(self, url, json_body, timeout):
        self.calls.append((url, json_body, timeout))
        return {"server_id": "srv-1"}


def _mcp_client():
    http = _RecordingHTTP()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example.invalid"),
        http=http,
        _api_prefix="/gw",
    )
    return MCPClient(parent), http


def _list_args(as_json=False):
    return SimpleNamespace(servers=True, tools=False, server=None, as_json=as_json)


def _legacy_server():
    return {
        "server_id": "srv-1",
        "name": "demo",
        "url": "https://mcp.example.invalid",
        "status": "healthy",
        "description": "Demo server",
        "auth_type": "none",
        "tools": [],
    }


def test_register_help_offers_closed_placement_and_trust_choices(capsys):
    with pytest.raises(SystemExit) as raised:
        _build_parser().parse_args(["mcp", "register", "--help"])

    assert raised.value.code == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert "--placement {local,frontend,cluster:<name>,cpu:<host>,trusted:<host>}" in help_text
    assert "--trust-class {local-safe,front-end,trusted-host-only}" in help_text


@pytest.mark.parametrize(
    ("flag", "value"),
    [
        ("--placement", "remote"),
        ("--placement", "trusted"),
        ("--placement", "trusted:"),
        ("--trust-class", "general"),
        ("--trust-class", "unknown"),
    ],
)
def test_register_rejects_invalid_placement_and_trust_choices(flag, value, capsys):
    with pytest.raises(SystemExit) as raised:
        _build_parser().parse_args(
            ["mcp", "register", "demo", "--url", "https://mcp.example.invalid", flag, value]
        )

    assert raised.value.code == 2
    error = capsys.readouterr().err
    assert "invalid choice" in error or "placement must be" in error


@pytest.mark.parametrize(
    ("placement", "trust_class"),
    [
        ("local", "local-safe"),
        ("frontend", "front-end"),
        ("cluster:research", "local-safe"),
        ("cpu:worker-1", "local-safe"),
        ("trusted:instrument-1", "trusted-host-only"),
    ],
)
def test_register_server_sends_selected_metadata_and_preserves_request_fields(
    placement, trust_class
):
    client, http = _mcp_client()
    tools = [{"name": "echo", "description": "Echo input"}]

    client.register_server(
        name="demo",
        url="https://mcp.example.invalid",
        tools=tools,
        auth_type="none",
        auth_config={},
        description="Demo server",
        metadata={"team": "tests"},
        placement=placement,
        trust_class=trust_class,
    )

    assert http.calls == [
        (
            "https://gateway.example.invalid/gw/mcp/servers",
            {
                "name": "demo",
                "url": "https://mcp.example.invalid",
                "tools": tools,
                "auth_type": "none",
                "auth_config": {},
                "description": "Demo server",
                "metadata": {"team": "tests"},
                "placement": placement,
                "trust_class": trust_class,
            },
            30,
        )
    ]


@pytest.mark.parametrize(("placement", "trust_class"), [(None, None), ("", "")])
def test_register_server_omits_unset_or_empty_metadata(placement, trust_class):
    client, http = _mcp_client()

    client.register_server(
        "demo",
        "https://mcp.example.invalid",
        tools=[],
        placement=placement,
        trust_class=trust_class,
    )

    body = http.calls[0][1]
    assert body == {
        "name": "demo",
        "url": "https://mcp.example.invalid",
        "tools": [],
        "auth_type": "none",
        "auth_config": {},
        "description": "",
        "metadata": {},
    }
    assert "placement" not in body
    assert "trust_class" not in body


def test_register_cli_forwards_selected_metadata(monkeypatch):
    from r4 import mcp as mcp_module

    registrations = []
    monkeypatch.setattr(mcp_module, "discover_tools", lambda url, auth_config: [])
    client = SimpleNamespace(
        mcp=SimpleNamespace(
            register_server=lambda **kwargs: registrations.append(kwargs) or {"server_id": "srv-1"}
        )
    )
    args = _build_parser().parse_args(
        [
            "mcp",
            "register",
            "demo",
            "--url",
            "https://mcp.example.invalid",
            "--placement",
            "trusted:instrument-1",
            "--trust-class",
            "trusted-host-only",
        ]
    )

    _cmd_mcp_register(args, client)

    assert registrations == [
        {
            "name": "demo",
            "url": "https://mcp.example.invalid",
            "tools": [],
            "description": "",
            "auth_type": "none",
            "auth_config": {},
            "placement": "trusted:instrument-1",
            "trust_class": "trusted-host-only",
        }
    ]


def test_human_list_and_info_display_placement_and_trust_class(capsys):
    server = _legacy_server() | {
        "placement": "trusted:instrument-1",
        "trust_class": "trusted-host-only",
    }
    client = SimpleNamespace(
        mcp=SimpleNamespace(list_servers=lambda: [server], get_server_info=lambda server_id: server)
    )

    _cmd_mcp_list(_list_args(), client)
    list_output = capsys.readouterr().out
    assert "      Placement: trusted:instrument-1\n" in list_output
    assert "      Trust Class: trusted-host-only\n" in list_output

    _cmd_mcp_info(SimpleNamespace(server_id="srv-1", as_json=False), client)
    info_output = capsys.readouterr().out
    assert "  Placement: trusted:instrument-1\n" in info_output
    assert "  Trust Class: trusted-host-only\n" in info_output


def test_human_list_and_info_leave_legacy_rows_unchanged(capsys):
    server = _legacy_server()
    client = SimpleNamespace(
        mcp=SimpleNamespace(list_servers=lambda: [server], get_server_info=lambda server_id: server)
    )

    _cmd_mcp_list(_list_args(), client)
    assert capsys.readouterr().out == (
        "MCP Servers:\n"
        "----------------------------------------\n"
        "  ✅ demo\n"
        "      ID: srv-1\n"
        "      URL: https://mcp.example.invalid\n"
        "      Tools: 0\n"
    )

    _cmd_mcp_info(SimpleNamespace(server_id="srv-1", as_json=False), client)
    assert capsys.readouterr().out == (
        "MCP Server: demo\n"
        "==================================================\n"
        "  ID:          None\n"
        "  URL:         https://mcp.example.invalid\n"
        "  Status:      healthy\n"
        "  Description: Demo server\n"
        "  Auth Type:   none\n"
    )


def test_list_and_info_json_output_is_unchanged(capsys):
    server = _legacy_server() | {"placement": "frontend", "trust_class": "front-end"}
    client = SimpleNamespace(
        mcp=SimpleNamespace(list_servers=lambda: [server], get_server_info=lambda server_id: server)
    )

    _cmd_mcp_list(_list_args(as_json=True), client)
    assert json.loads(capsys.readouterr().out) == {"servers": [server]}

    _cmd_mcp_info(SimpleNamespace(server_id="srv-1", as_json=True), client)
    assert json.loads(capsys.readouterr().out) == server
