"""Bounded workflow execution-history reads through the R4 CLI (D-37/C2)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as workflow_cli
from r4.errors import APIError


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", *argv])


def _run(monkeypatch: pytest.MonkeyPatch, workflows: MagicMock, *argv: str) -> int:
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    monkeypatch.setattr("r4.client.Client", lambda: SimpleNamespace(workflows=workflows))
    return workflow_cli.WorkflowCommand().handle(_parse(*argv))


def _page() -> dict:
    return {
        "status": "ok",
        "count": 2,
        "executions": [
            {
                "execution_id": "exec-123",
                "workflow_name": "cell-segmentation",
                "status": "running",
                "submitted_at": 100.0,
                "started_at": 101.5,
            },
            {
                "execution_id": "exec-122",
                "workflow_name": "alignment",
                "status": "succeeded",
                "submitted_at": 90.0,
                "started_at": 91.0,
                "finished_at": 95.0,
            },
        ],
        "next_cursor": "next-page",
    }


def test_executions_forwards_queries_and_prints_execution_rows(monkeypatch, capsys):
    workflows = MagicMock()
    workflows.list_executions.return_value = _page()

    result = _run(
        monkeypatch,
        workflows,
        "executions",
        "--status",
        "failed",
        "--limit",
        "25",
        "--cursor",
        "opaque.+/=",
        "--fields",
        "execution_id,workflow_name,status,started_at",
    )

    assert result == 0
    workflows.list_executions.assert_called_once_with(
        {
            "limit": 25,
            "status": "failed",
            "cursor": "opaque.+/=",
            "fields": "execution_id,workflow_name,status,started_at",
        }
    )
    output = capsys.readouterr().out
    for value in (
        "exec-123",
        "cell-segmentation",
        "running",
        "submitted_at: 100.0",
        "started_at: 101.5",
        "exec-122",
        "alignment",
        "succeeded",
        "finished_at: 95.0",
        "next_cursor: next-page",
    ):
        assert value in output


def test_executions_json_preserves_rows_and_next_cursor(monkeypatch, capsys):
    workflows = MagicMock()
    page = _page()
    page["executions"][0]["server_only"] = {"retained": True}
    workflows.list_executions.return_value = page

    result = _run(monkeypatch, workflows, "executions", "--cursor", "cursor-1", "--json")

    assert result == 0
    assert json.loads(capsys.readouterr().out) == page
    workflows.list_executions.assert_called_once_with({"limit": 50, "cursor": "cursor-1"})


def test_executions_empty_page_is_a_successful_read(monkeypatch, capsys):
    workflows = MagicMock()
    workflows.list_executions.return_value = {
        "status": "ok",
        "count": 0,
        "executions": [],
        "next_cursor": None,
    }

    result = _run(monkeypatch, workflows, "executions")

    assert result == 0
    workflows.list_executions.assert_called_once_with({"limit": 50})
    captured = capsys.readouterr()
    assert captured.out == "No executions found.\n"
    assert captured.err == ""


def test_executions_summary_is_not_rendered_as_an_empty_page(monkeypatch, capsys):
    workflows = MagicMock()
    workflows.list_executions.return_value = {
        "status": "ok",
        "count": 0,
        "executions": [],
        "next_cursor": None,
        "summary": {
            "total": 3,
            "by_status": {"failed": 1, "succeeded": 2},
            "by_type": {"alignment": 3},
            "oldest": "2026-01-01T00:00:00Z",
            "newest": "2026-01-02T00:00:00Z",
        },
    }

    result = _run(monkeypatch, workflows, "executions", "--summary")

    assert result == 0
    workflows.list_executions.assert_called_once_with({"limit": 50, "summary": True})
    output = capsys.readouterr().out
    assert "total: 3" in output
    assert "by_status.failed: 1" in output
    assert "by_type.alignment: 3" in output
    assert "No executions found." not in output


@pytest.mark.parametrize("limit", ["0", "501"], ids=["below-minimum", "above-maximum"])
def test_executions_rejects_limits_outside_the_route_bounds(limit):
    with pytest.raises(SystemExit):
        _parse("executions", "--limit", limit)


def test_executions_preserves_typed_transport_errors(monkeypatch, capsys):
    workflows = MagicMock()
    error = APIError("HTTP 403: forbidden", status_code=403)
    workflows.list_executions.side_effect = error

    with pytest.raises(APIError) as exc_info:
        _run(monkeypatch, workflows, "executions")

    assert exc_info.value is error
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == ""
    workflows.list_executions.assert_called_once_with({"limit": 50})
