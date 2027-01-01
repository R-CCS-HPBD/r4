"""Regression coverage for durable job execution manifest reads."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from unittest.mock import MagicMock

import httpx
import pytest

from r4._cli.job import JobCommand, cmd_job
from r4._http import raise_for_status
from r4.errors import APIError
from r4.jobs import JobClient


def _parse_job_args(*argv: str):
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["job", *argv])


def _https_client(response: dict) -> MagicMock:
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client._api_prefix = "/gw"
    client.http.request.return_value = response
    client.jobs = JobClient(client)
    return client


def _assert_https_get(client: MagicMock, path: str) -> None:
    client.http.request.assert_called_once_with(
        "GET",
        f"https://gateway.example{path}",
        json_body=None,
        params=None,
        cancel_check=None,
        register_abort=None,
    )


def test_job_manifest_reads_latest_attempt_over_https(monkeypatch, capsys) -> None:
    response = {
        "job_id": "job-123",
        "manifest": {
            "pipeline_name": "example",
            "provenance": {"source": "scheduler", "attempt": 2},
            "model_pins": [{"model": "model-a", "revision": "abc123"}],
            "server_extension": {"retained": True},
        },
        "server_field": "retained at the envelope",
    }
    client = _https_client(response)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("manifest", "job-123", "--json")
    assert cmd_job(args) is None

    _assert_https_get(client, "/gw/jobs/job-123/manifest")
    assert json.loads(capsys.readouterr().out) == response


def test_job_manifest_all_attempts_uses_history_route(monkeypatch, capsys) -> None:
    response = {
        "job_id": "job-123",
        "manifests": [
            {
                "attempt_id": "attempt-1",
                "manifest": {"model_pins": [], "provenance": {"attempt": 1}},
            },
            {
                "attempt_id": "attempt-2",
                "manifest": {
                    "model_pins": [{"model": "model-a"}],
                    "future": "field",
                },
            },
        ],
        "count": 2,
    }
    client = _https_client(response)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("manifest", "job-123", "--all-attempts", "--json")
    assert cmd_job(args) is None

    _assert_https_get(client, "/gw/jobs/job-123/manifests")
    assert json.loads(capsys.readouterr().out) == response


@pytest.mark.parametrize(
    ("all_attempts", "route"),
    [(False, "manifest"), (True, "manifests")],
    ids=["latest", "history"],
)
def test_job_manifest_url_escapes_job_id(all_attempts: bool, route: str) -> None:
    client = _https_client({"job_id": "job/a ?#%", "manifest": {}})

    JobClient(client).manifest("job/a ?#%", all_attempts=all_attempts)

    _assert_https_get(client, f"/gw/jobs/job%2Fa%20%3F%23%25/{route}")


def test_job_manifest_missing_error_uses_existing_client_error_path() -> None:
    client = _https_client({})

    def missing_manifest(*_args, **_kwargs):
        response = httpx.Response(
            404,
            json={"detail": "No execution manifest recorded for job job-123"},
            headers={"x-platform-error-code": "jobs.manifest_missing"},
        )
        raise_for_status(response)

    client.http.request.side_effect = missing_manifest

    with pytest.raises(APIError) as caught:
        JobClient(client).manifest("job-123")

    assert caught.value.details["code"] == "jobs.manifest_missing"
    assert caught.value.status_code == 404
    assert "No execution manifest recorded" in str(caught.value)


def test_job_manifest_text_preserves_server_fields(monkeypatch, capsys) -> None:
    client = _https_client(
        {
            "job_id": "job-123",
            "manifest": {"provenance": {"source": "scheduler"}},
            "server_field": "server value",
        }
    )
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("manifest", "job-123")
    assert cmd_job(args) is None

    output = capsys.readouterr().out
    assert "Manifest for job: job-123" in output
    assert "server_field: server value" in output
    assert "provenance" in output
