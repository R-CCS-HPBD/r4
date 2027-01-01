"""Regression coverage for the durable job event read CLI surface."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from unittest.mock import MagicMock

import pytest

from r4._cli.job import JobCommand, cmd_job


def _parse_job_args(*argv: str):
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["job", *argv])


def test_job_events_reads_server_event_envelope(monkeypatch, capsys) -> None:
    page = {
        "events": [
            {
                "id": 8,
                "kind": "job.failed",
                "title": "analysis failed",
                "detail": {"job_id": "job-8", "exit_reason": "nonzero_exit"},
                "created_at": "2026-04-28T12:00:00Z",
            }
        ],
        "cursor": 8,
    }
    client = MagicMock()
    client.jobs.events.return_value = page
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("events", "--after", "7", "--limit", "2", "--json")
    assert cmd_job(args) is None

    client.jobs.events.assert_called_once_with(after=7, limit=2)
    assert json.loads(capsys.readouterr().out) == page


def test_job_events_text_renders_events_and_resume_cursor(monkeypatch, capsys) -> None:
    page = {
        "events": [
            {
                "id": 9,
                "kind": "job.succeeded",
                "title": "analysis completed",
                "detail": {"job_id": "job-9"},
            }
        ],
        "cursor": 9,
    }
    client = MagicMock()
    client.jobs.events.return_value = page
    monkeypatch.setattr("r4.client.Client", lambda: client)

    assert cmd_job(_parse_job_args("events")) is None

    client.jobs.events.assert_called_once_with(after=0, limit=50)
    output = capsys.readouterr().out
    assert "9  job.succeeded  analysis completed" in output
    assert '"job_id": "job-9"' in output
    assert "cursor: 9" in output


@pytest.mark.parametrize(
    ("option", "value", "message"),
    [
        ("--after", "-1", "cursor must be a non-negative integer"),
        ("--after", "invalid", "cursor must be a non-negative integer"),
        ("--limit", "0", "limit must be an integer from 1 to 100"),
        ("--limit", "101", "limit must be an integer from 1 to 100"),
        ("--limit", "invalid", "limit must be an integer from 1 to 100"),
    ],
)
def test_job_events_rejects_invalid_page_arguments_without_a_client(
    monkeypatch, capsys, option, value, message
) -> None:
    client = MagicMock()
    monkeypatch.setattr("r4.client.Client", client)

    with pytest.raises(SystemExit) as caught:
        _parse_job_args("events", option, value)

    assert caught.value.code == 2
    client.assert_not_called()
    assert message in capsys.readouterr().err
