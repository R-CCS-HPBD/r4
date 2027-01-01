"""Regression coverage for waiting on durable job terminal events."""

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


def _terminal_event(job_id: str, status: str, *, event_id: int = 8) -> dict:
    return {
        "id": event_id,
        "kind": f"job.{status}",
        "title": f"analysis {status}",
        "detail": {"job_id": job_id, "status": status},
        "created_at": "2026-04-28T12:00:00Z",
    }


def _assert_no_status_polling_or_mutation(client: MagicMock) -> None:
    client.jobs.get.assert_not_called()
    client.jobs.status.assert_not_called()
    client.jobs.cancel.assert_not_called()
    client.jobs.retry.assert_not_called()


def test_job_wait_returns_terminal_event_without_status_polling(monkeypatch, capsys) -> None:
    event = _terminal_event("job-8", "succeeded")
    event["detail"]["status"] = "completed"
    client = MagicMock()
    client.jobs.events.return_value = {"events": [event], "cursor": 8}
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("wait", "job-8", "--json")

    assert cmd_job(args) == 0
    client.jobs.events.assert_called_once_with(after=0, limit=50)
    result = json.loads(capsys.readouterr().out)
    assert result == {"job_id": "job-8", "status": "completed", "cursor": 8, "event": event}
    _assert_no_status_polling_or_mutation(client)


def test_job_wait_ignores_nonterminal_events_for_the_job(monkeypatch, capsys) -> None:
    running = _terminal_event("job-12", "running", event_id=4)
    running["kind"] = "job.started"
    finished = _terminal_event("job-12", "succeeded", event_id=5)
    client = MagicMock()
    client.jobs.events.side_effect = [
        {"events": [running], "cursor": 4},
        {"events": [finished], "cursor": 5},
    ]
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4._cli.job.time.sleep", lambda _seconds: None)

    args = _parse_job_args("wait", "job-12", "--json")

    assert cmd_job(args) == 0
    assert json.loads(capsys.readouterr().out)["cursor"] == 5
    assert client.jobs.events.call_args_list[1].kwargs["after"] == 4
    _assert_no_status_polling_or_mutation(client)


def test_job_wait_bounded_timeout_returns_json_without_mutation(monkeypatch, capsys) -> None:
    client = MagicMock()
    client.jobs.events.return_value = {"events": [], "cursor": 12}
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("wait", "job-9", "--timeout", "0", "--json")

    assert cmd_job(args) == 124
    client.jobs.events.assert_called_once_with(after=0, limit=50)
    result = json.loads(capsys.readouterr().out)
    assert result == {"job_id": "job-9", "status": "timeout", "cursor": 12, "event": None}
    _assert_no_status_polling_or_mutation(client)


@pytest.mark.parametrize("status", ["failed", "cancelled", "timeout"])
def test_job_wait_preserves_non_success_terminal_status(monkeypatch, capsys, status) -> None:
    event = _terminal_event("job-10", status)
    client = MagicMock()
    client.jobs.events.return_value = {"events": [event], "cursor": 10}
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("wait", "job-10", "--json")

    assert cmd_job(args) == 1
    result = json.loads(capsys.readouterr().out)
    assert result["status"] == status
    assert result["event"] == event
    _assert_no_status_polling_or_mutation(client)


def test_job_wait_interruption_leaves_server_job_unchanged(monkeypatch, capsys) -> None:
    client = MagicMock()
    client.jobs.events.side_effect = KeyboardInterrupt
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("wait", "job-11")

    assert cmd_job(args) == 130
    assert "job job-11 was not changed" in capsys.readouterr().err
    _assert_no_status_polling_or_mutation(client)
