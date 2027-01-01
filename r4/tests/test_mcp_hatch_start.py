"""Regression tests for starting registered front-end MCP instances (D-21)."""

from __future__ import annotations

from argparse import ArgumentParser
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from umrs.api.jobs import JobCreateRequest
from umrs.jobs.mcp_server import validate_mcp_server_spec
from umrs.jobs.models import JobType

from r4._cli import mcp as mcp_cli
from r4.errors import APIError


def _hatch_args(*argv: str):
    parser = ArgumentParser()
    mcp_cli.MCPCommand().register(parser.add_subparsers())
    return parser.parse_args(["mcp", "hatch", *argv])


def _client(*, create_side_effect=None):
    client = SimpleNamespace(
        config=SimpleNamespace(project_id="project-1"),
        jobs=Mock(),
    )
    client.jobs.create.return_value = SimpleNamespace(job_id="job-123")
    client.jobs.create.side_effect = create_side_effect
    return client


def _run_start(monkeypatch, client, *argv: str):
    monkeypatch.setattr("r4.client.Client", lambda: client)
    mcp_cli.cmd_mcp_hatch(_hatch_args("start", *argv))


def test_start_submits_the_real_umrs_mcp_server_job_and_prints_id(monkeypatch, capsys):
    client = _client()

    _run_start(monkeypatch, client, "frontend-tools", "--placement", "frontend")

    kwargs = client.jobs.create.call_args.kwargs
    request = JobCreateRequest(
        project_id=kwargs["project_id"],
        user_id="cli-user",
        job_type=kwargs["job_type"],
        spec=kwargs["spec"],
        max_attempts=kwargs["max_attempts"],
        restart_policy=kwargs["restart_policy"],
    )
    assert request.job_type == JobType.MCP_SERVER.value
    assert validate_mcp_server_spec(request.spec.model_dump()) == {
        "server_id": "",
        "server_name": "frontend-tools",
        "project_id": "project-1",
    }
    assert request.max_attempts == 1
    assert request.restart_policy == "never"
    assert "job-123" in capsys.readouterr().out


def test_start_executor_refusal_prints_code_and_message(monkeypatch, capsys):
    message = "no MCP executor is configured on this site"
    client = _client(
        create_side_effect=APIError(
            message,
            status_code=503,
            error_code="mcp.executor_unavailable",
        )
    )

    with pytest.raises(SystemExit) as exc_info:
        _run_start(monkeypatch, client, "frontend-tools", "--placement", "frontend")

    assert exc_info.value.code != 0
    error = capsys.readouterr().err
    assert "mcp.executor_unavailable" in error
    assert message in error


def test_start_rejects_non_frontend_placement_before_a_request(monkeypatch, capsys):
    client = _client()

    with pytest.raises(SystemExit) as exc_info:
        _run_start(monkeypatch, client, "frontend-tools", "--placement", "local")

    assert exc_info.value.code != 0
    client.jobs.create.assert_not_called()
    assert "frontend" in capsys.readouterr().err


def test_start_help_documents_the_frontend_verb(capsys):
    parser = ArgumentParser()
    mcp_cli.MCPCommand().register(parser.add_subparsers())

    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["mcp", "hatch", "start", "--help"])

    assert exc_info.value.code == 0
    help_text = capsys.readouterr().out
    assert "Start a front-end MCP instance" in help_text
    assert "--placement" in help_text
    assert "frontend" in help_text
