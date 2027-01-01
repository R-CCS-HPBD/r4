"""Durable submission of rendered sweep manifests."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

from r4._cli import sweep as sweep_module
from r4._cli.sweep import (
    SweepCommand,
    _commit_approved_script_plan,
    _sweep_idempotency_key,
)
from r4.sweep_templates import SweepTemplate, render_plan, write_bundle


def _command() -> tuple[SweepCommand, ArgumentParser]:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    return command, parser


def _rendered_manifest(out_dir: Path) -> tuple[Path, list[dict]]:
    template = SweepTemplate(
        name="demo",
        params={"model": {"required": True}},
        script="#!/bin/bash\necho {{model}}",
    )
    plan = render_plan(template, [{"model": "m1"}, {"model": "m2"}])
    manifest_path = write_bundle(plan, out_dir)["manifest"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return manifest_path, manifest["jobs"]


class _FakeJobs:
    def __init__(
        self,
        *,
        reject_second: bool = False,
        interrupt_after: int | None = None,
        events=(),
    ):
        self.calls = []
        self.idempotency_keys = []
        self._by_key = {}
        self._reject_second = reject_second
        self._interrupt_after = interrupt_after
        self._events = list(events)
        self.event_calls = []

    def create(self, *, job_type, spec, project_id=None, idempotency_key=None):
        self.calls.append({"job_type": job_type, "spec": spec, "project_id": project_id})
        self.idempotency_keys.append(idempotency_key)
        if self._interrupt_after is not None and len(self.calls) > self._interrupt_after:
            raise KeyboardInterrupt("interrupted")
        if self._reject_second and len(self.calls) == 2:
            raise RuntimeError("submission rejected")
        if idempotency_key not in self._by_key:
            self._by_key[idempotency_key] = SimpleNamespace(
                job_id=f"job-{len(self._by_key) + 1:012d}"
            )
        return self._by_key[idempotency_key]

    def events(self, *, after, limit):
        self.event_calls.append((after, limit))
        events = [event for event in self._events if event["id"] > after]
        cursor = max((event["id"] for event in events), default=after)
        return {"events": events[:limit], "cursor": cursor}


def _terminal_event(job_id, status, event_id):
    return {
        "id": event_id,
        "kind": f"job.{status}",
        "detail": {"job_id": job_id, "status": status},
    }


def _submit(command, parser, manifest_path: Path, *extra_args: str) -> int:
    args = parser.parse_args(
        [
            "sweep",
            "submit",
            str(manifest_path),
            "--script-root",
            "/shared/sweeps/demo/jobs",
            *extra_args,
            "--json",
        ]
    )
    return command.handle(args)


def _assert_rerun_reuses_jobs(jobs, first, second, entry_count):
    first_ids = [entry["job_id"] for entry in first]
    assert [entry["job_id"] for entry in second] == first_ids
    first_keys = jobs.idempotency_keys[:entry_count]
    assert all(key and len(key) <= 64 for key in first_keys)
    assert len(set(first_keys)) == entry_count
    assert (len(jobs.calls), jobs.idempotency_keys) == (entry_count, first_keys)
    return first_ids, first_keys


def _assert_changed_digest_resubmits(jobs, changed, first_ids, first_keys, entry_count):
    changed_keys = jobs.idempotency_keys[entry_count:]
    assert changed[0]["job_id"] != first_ids[0]
    assert changed[1]["job_id"] == first_ids[1]
    assert changed_keys[0] != first_keys[0]
    assert len(changed_keys) == 1
    assert jobs.calls[entry_count]["spec"] == jobs.calls[0]["spec"]


def test_submit_creates_one_hpc_job_per_manifest_entry(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs()
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    assert _submit(command, parser, manifest_path) == 0

    assert jobs.calls == [
        {
            "job_type": "hpc_script",
            "spec": {
                "script_path": str(PurePosixPath("/shared/sweeps/demo/jobs") / entry["script"])
            },
            "project_id": None,
        }
        for entry in entries
    ]
    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "manifest": str(manifest_path),
        "job_count": len(entries),
        "jobs": [
            {
                **entry,
                "name": entry["job_name"],
                "script_path": str(PurePosixPath("/shared/sweeps/demo/jobs") / entry["script"]),
                "job_id": f"job-{index:012d}",
            }
            for index, entry in enumerate(entries, start=1)
        ],
    }


def test_submit_passes_project_to_every_durable_job(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs()
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    assert _submit(command, parser, manifest_path, "--project", "proj-research") == 0

    assert jobs.calls == [
        {
            "job_type": "hpc_script",
            "spec": {
                "script_path": str(PurePosixPath("/shared/sweeps/demo/jobs") / entry["script"])
            },
            "project_id": "proj-research",
        }
        for entry in entries
    ]
    assert jobs.idempotency_keys == [
        _sweep_idempotency_key(call["spec"]["script_path"], entry["sha256"])
        for call, entry in zip(jobs.calls, entries, strict=True)
    ]
    results = json.loads(capsys.readouterr().out)["jobs"]
    assert all("idempotency_key" not in result for result in results)


def test_submit_reports_rejection_without_fabricating_a_job_id(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs(reject_second=True)
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    assert _submit(command, parser, manifest_path) == 1

    assert len(jobs.calls) == len(entries)
    results = json.loads(capsys.readouterr().out)["jobs"]
    assert results[0]["job_id"] == "job-000000000001"
    assert "job_id" not in results[1]
    assert results[1]["error"] == "submission rejected"


def _assert_verification_refusal(command, parser, manifest_path, monkeypatch, capsys, failure_code):
    jobs = _FakeJobs()
    client_calls = []

    def make_client():
        client_calls.append(True)
        return SimpleNamespace(jobs=jobs)

    monkeypatch.setattr("r4._cli.sweep.Client", make_client)
    before = manifest_path.read_bytes()

    assert _submit(command, parser, manifest_path) == 1

    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is False
    assert any(failure["code"] == failure_code for failure in payload["failures"])
    assert client_calls == []
    assert jobs.calls == []
    assert manifest_path.read_bytes() == before


def test_submit_refuses_modified_script_before_creating_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.write_text("deliberately changed without a new digest\n", encoding="utf-8")
    command, parser = _command()

    _assert_verification_refusal(
        command, parser, manifest_path, monkeypatch, capsys, "digest_mismatch"
    )


def test_submit_refuses_missing_script_before_creating_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    (manifest_path.parent / "jobs" / entries[0]["script"]).unlink()
    command, parser = _command()

    _assert_verification_refusal(
        command, parser, manifest_path, monkeypatch, capsys, "missing_script"
    )


def test_submit_refuses_non_regular_script_before_creating_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.unlink()
    script.mkdir()
    command, parser = _command()

    _assert_verification_refusal(command, parser, manifest_path, monkeypatch, capsys, "not_a_file")


def test_submit_refuses_escaping_script_before_creating_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["jobs"][0]["script"] = "../outside.sbatch"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    command, parser = _command()

    _assert_verification_refusal(
        command, parser, manifest_path, monkeypatch, capsys, "invalid_script_path"
    )


def test_submit_rerun_reuses_existing_durable_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs()
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    submissions = []
    for _ in range(2):
        assert _submit(command, parser, manifest_path) == 0
        submissions.append(json.loads(capsys.readouterr().out)["jobs"])
    first, second = submissions

    first_ids, first_keys = _assert_rerun_reuses_jobs(jobs, first, second, len(entries))

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.write_text("deliberately changed with a new digest\n", encoding="utf-8")
    manifest["jobs"][0]["sha256"] = hashlib.sha256(script.read_bytes()).hexdigest()
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    assert _submit(command, parser, manifest_path) == 0
    changed = json.loads(capsys.readouterr().out)["jobs"]

    _assert_changed_digest_resubmits(jobs, changed, first_ids, first_keys, len(entries))


def _assert_interruption_checkpoint(manifest_path, entries, jobs):
    checkpoint = json.loads(manifest_path.read_text(encoding="utf-8"))
    first = checkpoint["jobs"][0]
    assert first["job_id"] == "job-000000000001"
    assert first["idempotency_key"] == jobs.idempotency_keys[0]
    assert "job_id" not in checkpoint["jobs"][1]
    assert "idempotency_key" not in checkpoint["jobs"][1]
    assert first["sha256"] == entries[0]["sha256"]
    return first


def _assert_retry_after_interruption(jobs, results, first):
    assert len(jobs.calls) == 3
    assert jobs.idempotency_keys[1] != jobs.idempotency_keys[0]
    assert jobs.idempotency_keys[2] == jobs.idempotency_keys[1]
    _assert_retry_results(results, first)


def _assert_retry_results(results, first):
    assert results[0]["job_id"] == first["job_id"]
    assert results[1]["job_id"] == "job-000000000002"
    assert all("idempotency_key" not in result for result in results)
    assert all("error" not in result for result in results)


def test_submit_persists_each_success_before_an_interruption(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs(interrupt_after=1)
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    with pytest.raises(KeyboardInterrupt, match="interrupted"):
        _submit(command, parser, manifest_path)

    first = _assert_interruption_checkpoint(manifest_path, entries, jobs)

    jobs._interrupt_after = None
    assert _submit(command, parser, manifest_path) == 0
    results = json.loads(capsys.readouterr().out)["jobs"]

    _assert_retry_after_interruption(jobs, results, first)


def _assert_wait_terminal_results(jobs, results, first):
    assert jobs.idempotency_keys.count(first["idempotency_key"]) == 1
    assert jobs.idempotency_keys[1] == jobs.idempotency_keys[2]
    assert jobs.event_calls == [(0, 50), (0, 50)]
    assert [result["status"] for result in results] == ["succeeded", "failed"]
    assert results[0]["event"]["detail"]["job_id"] == first["job_id"]
    assert results[1]["event"]["detail"]["job_id"] == "job-000000000002"
    assert "terminal status failed" in results[1]["error"]


def _assert_wait_timeout_results(jobs, results, recorded):
    assert len(jobs.calls) == 2
    assert [result["status"] for result in results] == ["timeout", "timeout"]
    assert all("job was not changed" in result["error"] for result in results)
    assert [entry["job_id"] for entry in recorded] == [result["job_id"] for result in results]


def test_sweep_submit_wait_reports_terminal_results(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs = _FakeJobs(
        interrupt_after=1,
        events=[
            _terminal_event("job-000000000001", "succeeded", 1),
            _terminal_event("job-000000000002", "failed", 2),
        ],
    )
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    with pytest.raises(KeyboardInterrupt, match="interrupted"):
        _submit(command, parser, manifest_path)
    first = _assert_interruption_checkpoint(manifest_path, entries, jobs)
    capsys.readouterr()

    jobs._interrupt_after = None
    assert _submit(command, parser, manifest_path, "--wait", "--timeout", "0") == 1
    results = json.loads(capsys.readouterr().out)["jobs"]

    _assert_wait_terminal_results(jobs, results, first)
    recorded = json.loads(manifest_path.read_text(encoding="utf-8"))["jobs"]
    assert [entry["job_id"] for entry in recorded] == [
        "job-000000000001",
        "job-000000000002",
    ]


def test_sweep_submit_wait_timeout_preserves_job_id(tmp_path, monkeypatch, capsys):
    manifest_path, _ = _rendered_manifest(tmp_path)
    jobs = _FakeJobs()
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    assert _submit(command, parser, manifest_path) == 0
    capsys.readouterr()
    assert _submit(command, parser, manifest_path, "--wait", "--timeout", "0") == 1
    results = json.loads(capsys.readouterr().out)["jobs"]

    recorded = json.loads(manifest_path.read_text(encoding="utf-8"))["jobs"]
    _assert_wait_timeout_results(jobs, results, recorded)


def test_sweep_submit_wait_preserves_submission_failures(tmp_path, monkeypatch, capsys):
    manifest_path, _ = _rendered_manifest(tmp_path)
    jobs = _FakeJobs(
        reject_second=True,
        events=[_terminal_event("job-000000000001", "succeeded", 1)],
    )
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()

    assert _submit(command, parser, manifest_path, "--wait", "--timeout", "0") == 1
    results = json.loads(capsys.readouterr().out)["jobs"]

    assert results[0]["status"] == "succeeded"
    assert results[1]["error"] == "submission rejected"
    assert "job_id" not in results[1]
    assert jobs.event_calls == [(0, 50)]


def test_sweep_submit_wait_prints_terminal_failure(tmp_path, monkeypatch, capsys):
    manifest_path, _ = _rendered_manifest(tmp_path)
    jobs = _FakeJobs(
        events=[
            _terminal_event("job-000000000001", "failed", 1),
            _terminal_event("job-000000000002", "succeeded", 2),
        ]
    )
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    command, parser = _command()
    args = parser.parse_args(
        [
            "sweep",
            "submit",
            str(manifest_path),
            "--script-root",
            "/shared/sweeps/demo/jobs",
            "--wait",
            "--timeout",
            "0",
        ]
    )

    assert command.handle(args) == 1
    captured = capsys.readouterr()
    assert "job-000000000001" in captured.err
    assert "terminal status failed" in captured.err
    assert "job-000000000002" in captured.out


def _plan_commit_manifest(tmp_path):
    manifest_path, entries = _rendered_manifest(tmp_path)
    entries[0].update(sbatch_args=["--cpus-per-task=2"], max_attempts=3)
    entries[1].update(sbatch_args=["--mem=1G"], max_attempts=2)
    manifest_path.write_text(json.dumps({"jobs": entries}), encoding="utf-8")
    return manifest_path, entries


def _signed_plan(script_path, index):
    return {
        "signed": {"job_type": "hpc_script", "spec": {"script_path": script_path}},
        "digest": f"signed-digest-{index}",
    }


def _assert_plan_commit_calls(jobs, approval, results, plans):
    script_paths = [result["script_path"] for result in results]
    assert jobs.plan.call_args_list == [
        call(script_paths[0], sbatch_args=["--cpus-per-task=2"], max_attempts=3),
        call(script_paths[1], sbatch_args=["--mem=1G"], max_attempts=2),
    ]
    assert jobs.commit.call_args_list == [
        call(signed=plan["signed"], digest=plan["digest"], auto=False) for plan in plans
    ]
    assert [item.args[1] for item in approval.call_args_list] == [True, True]
    jobs.create.assert_not_called()


def _assert_plan_commit_success(manifest_path, jobs, approval, results, plans):
    assert [result["job_id"] for result in results] == ["job-plan-1", "job-plan-2"]
    assert all("error" not in result for result in results)
    _assert_plan_commit_calls(jobs, approval, results, plans)
    saved = json.loads(manifest_path.read_text(encoding="utf-8"))["jobs"]
    assert [entry["job_id"] for entry in saved] == ["job-plan-1", "job-plan-2"]


def _assert_plan_commit_rerun(manifest_path, jobs, command, parser, capsys):
    assert _submit(command, parser, manifest_path, "--plan-commit", "--yes") == 0
    rerun = json.loads(capsys.readouterr().out)["jobs"]
    assert [result["job_id"] for result in rerun] == ["job-plan-1", "job-plan-2"]
    assert jobs.plan.call_count == 2
    assert jobs.commit.call_count == 2
    jobs.create.assert_not_called()


def _assert_plan_commit_failure(manifest_path, jobs, results, failure):
    assert all("error" in result for result in results)
    assert all("job_id" not in result for result in results)
    saved = json.loads(manifest_path.read_text(encoding="utf-8"))["jobs"]
    assert all("job_id" not in entry for entry in saved)
    jobs.create.assert_not_called()
    if failure != "commit":
        jobs.commit.assert_not_called()


def test_plan_commit_submits_signed_script_plans(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _plan_commit_manifest(tmp_path)
    script_paths = [
        str(PurePosixPath("/shared/sweeps/demo/jobs") / entry["script"]) for entry in entries
    ]
    plans = [_signed_plan(path, index) for index, path in enumerate(script_paths)]
    jobs = SimpleNamespace(
        plan=Mock(side_effect=plans),
        commit=Mock(side_effect=[{"job_id": "job-plan-1"}, {"job_id": "job-plan-2"}]),
        create=Mock(),
    )
    approval = Mock(return_value=True)
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    monkeypatch.setattr("r4._cli._plan_confirm.plan_approved", approval)
    command, parser = _command()

    assert _submit(command, parser, manifest_path, "--plan-commit", "--dry-run") == 0
    assert json.loads(capsys.readouterr().out)["dry_run"] is True
    jobs.plan.assert_not_called()
    jobs.commit.assert_not_called()

    checkpoints = []
    write_manifest = sweep_module._write_updated_manifest

    def record_checkpoint(path, manifest):
        write_manifest(path, manifest)
        checkpoints.append([entry.get("job_id") for entry in manifest["jobs"]])

    monkeypatch.setattr(sweep_module, "_write_updated_manifest", record_checkpoint)
    assert _submit(command, parser, manifest_path, "--plan-commit", "--yes") == 0

    captured = capsys.readouterr()
    results = json.loads(captured.out)["jobs"]
    assert captured.err == ""
    _assert_plan_commit_success(manifest_path, jobs, approval, results, plans)
    assert checkpoints == [["job-plan-1", None], ["job-plan-1", "job-plan-2"]]

    _assert_plan_commit_rerun(manifest_path, jobs, command, parser, capsys)


@pytest.mark.parametrize("failure", ["planning", "malformed", "declined", "commit"])
def test_plan_commit_failures_have_no_job_id(tmp_path, monkeypatch, capsys, failure):
    manifest_path, entries = _rendered_manifest(tmp_path)
    path = str(PurePosixPath("/shared/sweeps/demo/jobs") / entries[0]["script"])
    plan = {"signed": {"job_type": "hpc_script", "spec": {"script_path": path}}, "digest": "d"}
    jobs = SimpleNamespace(plan=Mock(return_value=plan), commit=Mock(), create=Mock())
    if failure == "planning":
        jobs.plan.side_effect = RuntimeError("planning failed")
    elif failure == "malformed":
        jobs.plan.return_value = {"signed": None, "digest": "d"}
    elif failure == "commit":
        jobs.commit.side_effect = RuntimeError("commit failed")
    approval = Mock(return_value=failure != "declined")
    monkeypatch.setattr("r4._cli.sweep.Client", lambda: SimpleNamespace(jobs=jobs))
    monkeypatch.setattr("r4._cli._plan_confirm.plan_approved", approval)
    command, parser = _command()
    extra_args = () if failure == "declined" else ("--yes",)

    assert _submit(command, parser, manifest_path, "--plan-commit", *extra_args) == 1

    results = json.loads(capsys.readouterr().out)["jobs"]
    _assert_plan_commit_failure(manifest_path, jobs, results, failure)


def test_plan_commit_rejects_project(tmp_path, monkeypatch, capsys):
    manifest_path, _ = _rendered_manifest(tmp_path)
    jobs = SimpleNamespace(plan=Mock(), commit=Mock(), create=Mock())
    client = Mock(return_value=SimpleNamespace(jobs=jobs))
    monkeypatch.setattr("r4._cli.sweep.Client", client)
    command, parser = _command()

    with pytest.raises(SystemExit) as exc_info:
        _submit(command, parser, manifest_path, "--plan-commit", "--project", "project-1")

    assert exc_info.value.code == 1
    assert "--project cannot be combined with --plan-commit" in capsys.readouterr().err
    client.assert_not_called()
    jobs.plan.assert_not_called()
    jobs.commit.assert_not_called()
    jobs.create.assert_not_called()


def test_approved_script_plan_helper_commits_exact_plan(monkeypatch):
    signed = {
        "job_type": "hpc_script",
        "spec": {"script_path": "/shared/sweeps/demo.sbatch"},
        "origin_actor": "agent",
        "expires_at": "2027-01-01T00:00:00Z",
    }
    digest = "abc123signed-digest"
    plan = {"signed": signed, "digest": digest}
    jobs = SimpleNamespace(commit=Mock(return_value={"job_id": "job-approved"}))
    events = []
    real_script_plan_lines = sweep_module.script_plan_lines

    def show_plan(value):
        events.append("display")
        assert value is signed
        return real_script_plan_lines(value)

    def approve(lines, yes, question, stdin, stderr):
        events.append("approval")
        assert lines[0] == "Plan abc123signed:"
        assert "  job_type: hpc_script" in lines
        assert '  spec: {"script_path": "/shared/sweeps/demo.sbatch"}' in lines
        assert (yes, question) == (True, "Start this job?")
        return True

    monkeypatch.setattr("r4._cli.sweep.script_plan_lines", show_plan)
    monkeypatch.setattr("r4._cli._plan_confirm.plan_approved", approve)

    assert _commit_approved_script_plan(jobs, plan, yes=True) == "job-approved"
    assert events == ["display", "approval"]
    jobs.commit.assert_called_once_with(
        signed=signed,
        digest=digest,
        auto=False,
        approval={"digest": digest, "expires_at": signed["expires_at"]},
    )
    assert jobs.commit.call_args.kwargs["signed"] is signed

    for reply in ({}, {"job_id": ""}, {"job_id": "   "}):
        jobs.commit.return_value = reply
        with pytest.raises(ValueError, match="returned no durable job id"):
            _commit_approved_script_plan(jobs, plan, yes=True)


def test_approved_script_plan_helper_rejects_unapproved_or_malformed_plans(monkeypatch):
    signed = {"job_type": "hpc_script", "spec": {"script_path": "/shared/demo.sbatch"}}
    jobs = SimpleNamespace(commit=Mock())
    approval = Mock(return_value=False)
    monkeypatch.setattr("r4._cli._plan_confirm.plan_approved", approval)

    with pytest.raises(ValueError, match="not approved"):
        _commit_approved_script_plan(jobs, {"signed": signed, "digest": "digest"}, yes=False)
    jobs.commit.assert_not_called()

    malformed_plans = (
        "not a plan",
        {"signed": "not an object", "digest": "digest"},
        {"signed": {**signed, "workflow_name": "demo"}, "digest": "digest"},
        {"signed": signed},
    )
    for plan in malformed_plans:
        with pytest.raises(ValueError, match="script plan|signed plan"):
            _commit_approved_script_plan(jobs, plan, yes=True)

    assert approval.call_count == 1
    jobs.commit.assert_not_called()
