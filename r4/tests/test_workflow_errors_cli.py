"""Native workflow error reads through the thin-client CLI (D-37/C2)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as workflow_cli
from r4.errors import APIError
from r4.workflows import WorkflowClient


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", *argv])


def _error_payload() -> dict:
    return {
        "status": "ok",
        "execution": {
            "execution_id": "exec-123",
            "workflow_name": "cell-segmentation",
            "status": "failed",
            "error": "workflow stopped",
            "steps": [
                {"name": "prepare", "status": "succeeded"},
                {
                    "name": "detect",
                    "status": "failed",
                    "error": "model input missing",
                },
            ],
        },
        "error_logs": [
            {
                "timestamp": "2026-12-25T01:02:03Z",
                "level": "ERROR",
                "source": "workflow",
                "message": "workflow stopped",
            },
            {
                "timestamp": "2026-12-25T01:02:04Z",
                "level": "ERROR",
                "source": "step:detect",
                "message": "model input missing",
            },
        ],
        "count": 2,
    }


def _workflow_client(payload: dict) -> tuple[WorkflowClient, MagicMock]:
    http = MagicMock()
    http.get.return_value = payload
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )
    return WorkflowClient(parent), http


def test_workflow_errors_reads_native_route(monkeypatch, capsys):
    workflows, http = _workflow_client(_error_payload())
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", lambda: SimpleNamespace(workflows=workflows))

    result = workflow_cli.WorkflowCommand().handle(_parse("errors", "exec-123", "--tail", "20"))

    assert result == 0
    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/exec-123/errors",
        params={"tail": 20},
        timeout=17,
    )
    output = capsys.readouterr().out
    for expected in (
        "exec-123",
        "cell-segmentation",
        "failed",
        "detect",
        "model input missing",
        "workflow stopped",
        "step:detect",
        "2026-12-25T01:02:04Z",
    ):
        assert expected in output


def test_workflow_errors_json_preserves_server_reply(capsys):
    workflows = MagicMock()
    payload = _error_payload()
    workflows.get_errors.return_value = payload

    result = workflow_cli._cmd_errors(
        workflows, Namespace(execution_id="exec-123", tail=20, as_json=True)
    )

    assert result == 0
    output = json.loads(capsys.readouterr().out)
    assert output == payload
    assert output["execution"]["execution_id"] == "exec-123"
    workflows.get_errors.assert_called_once_with("exec-123", tail=20)


@pytest.mark.parametrize("status_code", [404, 403, 500])
def test_workflow_errors_uses_existing_cli_error_handling(monkeypatch, capsys, status_code):
    error = APIError(
        f"HTTP {status_code}: workflow error read failed",
        status_code=status_code,
        error_code="workflow.read_failed",
    )
    workflows = MagicMock()
    workflows.get_errors.side_effect = error
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", lambda: SimpleNamespace(workflows=workflows))

    with pytest.raises(APIError) as exc_info:
        workflow_cli.WorkflowCommand().handle(_parse("errors", "exec-123"))

    assert exc_info.value is error
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == ""
    workflows.get_errors.assert_called_once_with("exec-123", tail=50)


def test_workflow_errors_client_preserves_typed_transport_errors():
    workflows, http = _workflow_client(_error_payload())
    error = APIError("HTTP 403: forbidden", status_code=403)
    http.get.side_effect = error

    with pytest.raises(APIError) as exc_info:
        workflows.get_errors("exec-123", tail=20)

    assert exc_info.value is error
