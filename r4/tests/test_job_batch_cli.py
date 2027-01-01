"""Batch lineage survives durable-job parsing and the job describe CLI."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from unittest.mock import MagicMock

from r4._cli.job import JobCommand, _print_job_description, cmd_job
from r4.jobs import Job


def _parse_job_args(*argv: str):
    parser = ArgumentParser()
    JobCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["job", *argv])


def _batch_payload() -> dict:
    return {
        "job_id": "job-child",
        "project_id": "project-1",
        "user_id": "user-1",
        "job_type": "knowledge_embed",
        "spec": {"chunk": 1},
        "status": "completed",
        "priority": 0,
        "desired_max_attempts": 3,
        "restart_policy": "on_crash",
        "created_at": "2026-12-18T12:00:00Z",
        "updated_at": "2026-12-18T12:01:00Z",
        "parent_job_id": "job-parent",
        "fan_out_child_job_ids": ["job-child-1", "job-child-2"],
        "attempts": [],
    }


def test_job_describe_json_preserves_batch_relationships(monkeypatch, capsys) -> None:
    payload = _batch_payload()
    job = Job.from_dict(payload)

    assert job.parent_job_id == "job-parent"
    assert job.fan_out_child_job_ids == ["job-child-1", "job-child-2"]

    client = MagicMock()
    client.jobs.get.return_value = job
    monkeypatch.setattr("r4.client.Client", lambda: client)

    args = _parse_job_args("describe", "job-child", "--json")
    assert cmd_job(args) is None

    client.jobs.get.assert_called_once_with("job-child")
    output = json.loads(capsys.readouterr().out)
    assert output["parent_job_id"] == payload["parent_job_id"]
    assert output["fan_out_child_job_ids"] == payload["fan_out_child_job_ids"]


def test_job_describe_human_output_shows_lineage_only_when_present(capsys) -> None:
    _print_job_description(Job.from_dict(_batch_payload()))
    lineage_output = capsys.readouterr().out

    assert "Parent Job:     job-parent" in lineage_output
    assert "Fan-out Children: job-child-1, job-child-2" in lineage_output

    plain_job = Job.from_dict({"job_id": "job-plain"})
    assert plain_job.parent_job_id is None
    assert plain_job.fan_out_child_job_ids == []

    _print_job_description(plain_job)
    plain_output = capsys.readouterr().out
    assert "Job: job-plain" in plain_output
    assert "Parent Job:" not in plain_output
    assert "Fan-out Children:" not in plain_output
