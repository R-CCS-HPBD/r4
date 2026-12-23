"""Bridge-only /bucket list and create use the session's gateway client."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, call

import pytest

import r4.files
from r4.companion.ui.bridge_server import CompanionBridgeServer


def _bridge():
    config = SimpleNamespace(profile="active", gateway_url="http://gateway.example")
    session = SimpleNamespace(
        client=SimpleNamespace(config=config),
        send=MagicMock(),
    )
    bridge = CompanionBridgeServer.__new__(CompanionBridgeServer)
    bridge._session = session
    bridge._store = MagicMock()
    bridge.snapshot = MagicMock(return_value={"messages": []})
    return bridge, session, config


def test_bucket_list_and_create_dispatch_through_bridge(monkeypatch):
    bridge, session, config = _bridge()
    files = MagicMock()
    files.list_buckets.return_value = [
        {
            "bucket": "alice.demo.images",
            "kind": "personal",
            "output_bucket": "alice.demo.images-output",
        }
    ]
    files.create_bucket.return_value = {
        "bucket": "alice.demo.seismic",
        "output_bucket": "alice.demo.seismic-output",
    }
    constructor = MagicMock(return_value=files)
    monkeypatch.setattr(r4.files, "FilesClient", constructor)
    monkeypatch.setattr(
        "r4.companion.ui.bridge_server.dispatch_shared_command",
        MagicMock(return_value=False),
    )

    listed = bridge.dispatch_slash_command({"command": "/bucket list"})
    created = bridge.dispatch_slash_command({"command": "/bucket create demo seismic"})

    assert (listed["handled"], created["handled"]) == (True, True)
    assert listed["follow_up_messages"] == created["follow_up_messages"] == []
    assert json.loads(listed["output"][0]["text"]) == files.list_buckets.return_value
    assert json.loads(created["output"][0]["text"]) == files.create_bucket.return_value
    assert constructor.call_args_list == [call(config=config), call(config=config)]
    files.list_buckets.assert_called_once_with()
    files.create_bucket.assert_called_once_with("demo", "seismic")
    session.send.assert_not_called()


@pytest.mark.parametrize(
    "command",
    [
        "/bucket create",
        "/bucket create demo",
        "/bucket create demo seismic extra",
        "/bucket list extra",
        "/bucket status alice.demo.seismic",
        "/bucket ready alice.demo.seismic",
        "/bucket delete alice.demo.seismic",
        "/bucket access alice.demo.seismic",
    ],
)
def test_bucket_rejects_malformed_and_unexposed_verbs(monkeypatch, command):
    bridge, session, _config = _bridge()
    constructor = MagicMock()
    monkeypatch.setattr(r4.files, "FilesClient", constructor)

    result = bridge.dispatch_slash_command({"command": command})

    assert result["handled"] is True
    assert result["follow_up_messages"] == []
    assert [line["kind"] for line in result["output"]] == ["error"]
    assert "Usage: /bucket list | /bucket create PROJECT ALIAS" in result["output"][0]["text"]
    constructor.assert_not_called()
    session.send.assert_not_called()


@pytest.mark.parametrize(
    ("command", "method", "action"),
    [
        ("/bucket list", "list_buckets", "List"),
        ("/bucket create demo seismic", "create_bucket", "Create"),
    ],
)
def test_bucket_gateway_failures_become_error_lines(monkeypatch, command, method, action):
    bridge, session, config = _bridge()
    files = MagicMock()
    getattr(files, method).side_effect = RuntimeError("gateway unavailable")
    constructor = MagicMock(return_value=files)
    monkeypatch.setattr(r4.files, "FilesClient", constructor)

    result = bridge.dispatch_slash_command({"command": command})

    assert result["handled"] is True
    assert result["follow_up_messages"] == []
    assert result["output"] == [
        {"kind": "error", "text": f"✗ {action} failed: gateway unavailable"}
    ]
    constructor.assert_called_once_with(config=config)
    session.send.assert_not_called()
