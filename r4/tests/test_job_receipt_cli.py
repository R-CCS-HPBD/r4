"""Regression coverage for the durable job receipt CLI surface."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from unittest.mock import MagicMock

from r4._cli.job import JobCommand, cmd_job


def _parse_job_args(*argv: str):
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["job", *argv])


def test_job_receipt_json_uses_existing_client(monkeypatch, capsys) -> None:
    receipt = {
        "job_id": "job-123",
        "status": "completed",
        "artifacts": [{"id": "artifact-1", "uri": "s3://bucket/result"}],
    }
    client = MagicMock()
    client.jobs.receipt.return_value = receipt
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("receipt", "job-123", "--json")
    assert cmd_job(args) is None

    client.jobs.receipt.assert_called_once_with("job-123")
    assert json.loads(capsys.readouterr().out) == receipt


def test_job_receipt_text_does_not_require_receipt_fields(monkeypatch, capsys) -> None:
    client = MagicMock()
    client.jobs.receipt.return_value = {"server_field": "server value"}
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("receipt", "job-123")
    assert cmd_job(args) is None

    client.jobs.receipt.assert_called_once_with("job-123")
    output = capsys.readouterr().out
    assert "Receipt for job: job-123" in output
    assert "server_field: server value" in output
