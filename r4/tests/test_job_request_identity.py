"""Data-ready request identity in durable job JSON and human views (ADR-128)."""

from __future__ import annotations

from unittest.mock import MagicMock

from r4._cli.job import _job_list_item, _print_job_description, _print_job_list
from r4.jobs import JobClient


def _list_jobs(payload: dict) -> list:
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client.config.project_id = "project"
    client._api_prefix = "/gw"
    client.http.request.return_value = payload
    client.router.execute.side_effect = lambda _operation, http_fn, **_kwargs: http_fn()
    return JobClient(client).list()


def test_job_list_item_includes_request_identity():
    jobs = _list_jobs(
        {
            "jobs": [
                {
                    "job_id": "job-data-ready",
                    "job_type": "knowledge_embed",
                    "status": "completed",
                    "attempts": [],
                    "created_at": "2026-12-18T12:00:00Z",
                    "request_id": "ready-request-123",
                }
            ]
        }
    )

    assert jobs[0].request_id == "ready-request-123"
    assert _job_list_item(jobs[0]) == {
        "job_id": "job-data-ready",
        "request_id": "ready-request-123",
        "job_type": "knowledge_embed",
        "status": "completed",
        "attempts": 0,
        "max_attempts": 3,
        "created_at": "2026-12-18T12:00:00+00:00",
    }


def test_job_list_item_request_identity_is_optional():
    jobs = _list_jobs({"jobs": [{"job_id": "job-legacy"}]})

    assert jobs[0].request_id is None
    assert _job_list_item(jobs[0]) == {
        "job_id": "job-legacy",
        "request_id": None,
        "job_type": "",
        "status": "",
        "attempts": 0,
        "max_attempts": 3,
        "created_at": None,
    }


def test_job_list_human_output_includes_request_identity(capsys):
    jobs = _list_jobs(
        {
            "jobs": [
                {
                    "job_id": "job-data-ready",
                    "created_at": "2026-12-18T12:00:00Z",
                    "request_id": "ready-request-123",
                },
                {
                    "job_id": "job-legacy",
                    "created_at": "2026-12-18T12:00:00Z",
                },
            ]
        }
    )

    _print_job_list(jobs)

    lines = capsys.readouterr().out.splitlines()
    ready_line = next(line for line in lines if line.startswith("job-data-ready"))
    legacy_line = next(line for line in lines if line.startswith("job-legacy"))
    assert "REQUEST ID" in lines[0]
    assert ready_line.rstrip().endswith("ready-request-123")
    assert legacy_line.rstrip().endswith("N/A")


def test_job_detail_human_output_includes_request_identity(capsys):
    jobs = _list_jobs(
        {
            "jobs": [
                {"job_id": "job-data-ready", "request_id": "ready-request-123"},
                {"job_id": "job-legacy"},
            ]
        }
    )

    for job in jobs:
        _print_job_description(job)

    output = capsys.readouterr().out
    assert "Request ID:     ready-request-123" in output
    assert "Request ID:     N/A" in output
