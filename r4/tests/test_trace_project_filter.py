"""Project filtering for the standalone audit trace command."""

from __future__ import annotations

import argparse
import json
from types import SimpleNamespace
from unittest.mock import Mock

from r4._cli.trace import TraceCommand


def test_trace_forwards_project_filter(monkeypatch, capsys) -> None:
    payload = {
        "events": [
            {
                "event": "tool.completed",
                "actor": "researcher",
                "project_id": "project-123",
                "request_id": "request-123",
                "outcome": "success",
                "ts": 1779232800.0,
            }
        ]
    }
    client = Mock()
    client._api_prefix = "/gw"
    client.get.return_value = payload
    client_factory = Mock(return_value=client)
    config = SimpleNamespace(project_id="configured-project")
    monkeypatch.setattr("r4.client.Client", client_factory)
    monkeypatch.setattr("r4.config.get_config", lambda: config)

    parser = argparse.ArgumentParser()
    command = TraceCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "trace",
            "request-123",
            "--project",
            "project-123",
            "--event",
            "tool.",
            "--actor",
            "researcher",
            "--json",
        ]
    )

    assert command.handle(args) == 0

    client_factory.assert_called_once_with(config=config)
    client.get.assert_called_once_with(
        "/gw/ops/audit/trace",
        params={
            "limit": 50,
            "request_id": "request-123",
            "event": "tool.",
            "actor": "researcher",
            "project_id": "project-123",
        },
    )
    assert json.loads(capsys.readouterr().out) == payload
