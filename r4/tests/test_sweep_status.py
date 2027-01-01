"""Read-only durable status reporting for rendered sweep manifests."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from pathlib import Path
from types import SimpleNamespace

import pytest

from r4._cli.sweep import SweepCommand


def _command() -> tuple[SweepCommand, ArgumentParser]:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    return command, parser


def _manifest(path: Path) -> Path:
    manifest_path = path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "jobs": [
                    {
                        "job_name": "completed",
                        "job_id": "job-completed",
                        "idempotency_key": "key-completed",
                    },
                    {
                        "job_name": "running",
                        "job_id": "job-running",
                        "idempotency_key": "key-running",
                    },
                    {
                        "job_name": "failed",
                        "job_id": "job-failed",
                        "idempotency_key": "key-failed",
                    },
                    {"job_name": "not-submitted"},
                ]
            }
        ),
        encoding="utf-8",
    )
    return manifest_path


class _ReadOnlyJobs:
    def __init__(self, states: dict[str, str]):
        self.states = states
        self.fetched: list[str] = []

    def get(self, job_id: str):
        self.fetched.append(job_id)
        return SimpleNamespace(job_id=job_id, status=self.states[job_id])

    def __getattr__(self, name: str):
        raise AssertionError(f"sweep status must not mutate or wait for jobs: {name}")


class _Client:
    def __init__(self, jobs: _ReadOnlyJobs):
        self.jobs = jobs


def test_sweep_status_aggregates_durable_job_states(tmp_path, monkeypatch, capsys):
    manifest_path = _manifest(tmp_path)
    before = manifest_path.read_bytes()
    jobs = _ReadOnlyJobs(
        {"job-completed": "completed", "job-running": "running", "job-failed": "failed"}
    )
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: _Client(jobs))

    def fail_manifest_write(*args, **kwargs):
        raise AssertionError("sweep status must not write the manifest")

    monkeypatch.setattr("r4._cli.sweep._write_updated_manifest", fail_manifest_write)
    command, parser = _command()

    args = parser.parse_args(["sweep", "status", str(manifest_path), "--json"])
    assert command.handle(args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["manifest"] == str(manifest_path)
    assert payload["job_count"] == 4
    assert payload["counts"] == {
        "completed": 1,
        "failed": 1,
        "running": 1,
        "unsubmitted": 1,
    }
    assert [job["status"] for job in payload["jobs"]] == [
        "completed",
        "running",
        "failed",
        "unsubmitted",
    ]
    assert jobs.fetched == ["job-completed", "job-running", "job-failed"]
    assert manifest_path.read_bytes() == before


def test_sweep_status_human_output_names_manifest_and_counts(tmp_path, monkeypatch, capsys):
    manifest_path = _manifest(tmp_path)
    jobs = _ReadOnlyJobs(
        {"job-completed": "completed", "job-running": "running", "job-failed": "failed"}
    )
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: _Client(jobs))
    command, parser = _command()

    args = parser.parse_args(["sweep", "status", str(manifest_path)])
    assert command.handle(args) == 0

    output = capsys.readouterr().out
    assert str(manifest_path) in output
    assert "completed=1" in output
    assert "failed=1" in output
    assert "running=1" in output
    assert "unsubmitted=1" in output


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_sweep_status_reports_gateway_errors_without_traceback(
    tmp_path, monkeypatch, capsys, as_json
):
    manifest_path = _manifest(tmp_path)

    class FailingJobs:
        def get(self, job_id):
            raise RuntimeError("gateway unavailable")

    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=FailingJobs()))
    command, parser = _command()
    argv = ["sweep", "status", str(manifest_path)]
    if as_json:
        argv.append("--json")

    assert command.handle(parser.parse_args(argv)) == 1

    captured = capsys.readouterr()
    assert "Traceback" not in captured.err
    if as_json:
        error = json.loads(captured.out)["error"]
        assert error["code"] == "sweep.status_read_failed"
        assert "gateway unavailable" in error["message"]
    else:
        assert "sweep.status_read_failed" in captured.err
        assert "gateway unavailable" in captured.err
