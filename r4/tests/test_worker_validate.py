"""``r4 worker validate | report | list`` and the record contract (ADR-120 D-2, D-4).

Stub agent, real git, real ``bash -c`` for the checks (sandbox off: the
sandboxed spawn is covered by a context double that refuses).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest
from worker_fakes import FakeSession, Harness, commit_file, make_repo, worker_cli

from r4 import workers

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "worker" / "v1"
OFF = ("--sandbox", "off")


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_repo(tmp_path / "repo")
    monkeypatch.chdir(root)
    return root


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch):
    made = Harness().install(monkeypatch)
    made.script = _adds_new
    yield made
    made.release()


@pytest.fixture
def task(tmp_path: Path) -> str:
    path = tmp_path / "task.md"
    path.write_text("Add new.txt.\n")
    return str(path)


def _adds_new(session: FakeSession, _prompt: str) -> str:
    Path("new.txt").write_text("fresh\n")
    session.tool("file_write")
    return "added new.txt; the tests pass"


def _record(repo: Path, task_id: str) -> Path:
    return repo / ".r4" / "workers" / task_id


def _report(repo: Path, task_id: str) -> dict:
    return json.loads((_record(repo, task_id) / "report.json").read_text())


def _gate(repo: Path, command: str, **extra: object) -> str:
    text = json.dumps({"schema_version": 1, "gate": {"command": command, **extra}})
    return commit_file(repo, ".r4/worker.json", text, force=True)


def _schema(name: str) -> dict:
    return json.loads((CONTRACT / f"{name}.schema.json").read_text())


# ── run validates ──────────────────────────────────────────────────────────


def test_run_runs_the_validate_command_in_the_worktree(
    repo: Path, harness: Harness, task: str
) -> None:
    code = worker_cli("run", "--task-file", task, "--id", "t1", *OFF, "--validate", "cat new.txt")

    (check,) = _report(repo, "t1")["validation"]
    assert code == 0
    assert (check["name"], check["command"]) == ("task", "cat new.txt")
    assert (check["ran"], check["passed"], check["exit_code"]) == (True, True, 0)
    assert check["log"] == "validate-task.log" and check["refused"] == ""
    assert (_record(repo, "t1") / "validate-task.log").read_text() == "fresh\n"


def test_a_failing_check_is_exit_3_whatever_the_model_claimed(
    repo: Path, harness: Harness, task: str
) -> None:
    code = worker_cli(
        "run", "--task-file", task, "--id", "t1", *OFF, "--validate", "echo no >&2; exit 7"
    )

    report = _report(repo, "t1")
    assert code == 3 and report["exit_code"] == 3 and report["status"] == "completed"
    assert report["validation"][0]["passed"] is False
    assert report["validation"][0]["exit_code"] == 7
    assert "validation_failed" in report["issues"]
    assert report["claimed"]["summary"].endswith("the tests pass")
    assert (_record(repo, "t1") / "validate-task.log").read_text() == "no\n"


def test_no_validate_lists_the_checks_as_not_run(repo: Path, harness: Harness, task: str) -> None:
    code = worker_cli(
        "run", "--task-file", task, "--id", "t1", *OFF, "--validate", "false", "--no-validate"
    )

    report = _report(repo, "t1")
    assert code == 0 and "validation_failed" not in report["issues"]
    assert [(v["ran"], v["passed"], v["exit_code"]) for v in report["validation"]] == [
        (False, False, None)
    ]


def test_a_check_that_runs_out_of_time_fails_with_124(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workers, "TASK_VALIDATE_TIMEOUT_SEC", 0.3)

    code = worker_cli("run", "--task-file", task, "--id", "t1", *OFF, "--validate", "sleep 30")

    (check,) = _report(repo, "t1")["validation"]
    assert code == 3
    assert (check["ran"], check["passed"], check["exit_code"]) == (True, False, 124)


# ── the gate ───────────────────────────────────────────────────────────────


def test_the_gate_of_the_base_commit_runs_on_the_modified_files(
    repo: Path, harness: Harness, task: str
) -> None:
    _gate(repo, "echo checked {files}")

    code = worker_cli("run", "--task-file", task, "--id", "t1", *OFF, "--validate", "true")

    names = [v["name"] for v in _report(repo, "t1")["validation"]]
    assert code == 0 and names == ["task", "gate"]
    assert (_record(repo, "t1") / "validate-gate.log").read_text() == "checked new.txt\n"


def test_a_worker_cannot_edit_its_own_gate(repo: Path, harness: Harness, task: str) -> None:
    _gate(repo, "echo the base gate; exit 1")

    def loosens(_session: FakeSession, _prompt: str) -> str:
        Path(".r4/worker.json").write_text('{"schema_version": 1, "gate": {"command": "true"}}')
        return "the gate passes now"

    harness.script = loosens

    code = worker_cli("run", "--task-file", task, "--id", "t1", *OFF)

    report = _report(repo, "t1")
    assert code == 3 and report["modified_files"] == [".r4/worker.json"]
    assert report["validation"][0]["passed"] is False
    assert (_record(repo, "t1") / "validate-gate.log").read_text() == "the base gate\n"


def test_the_gate_file_is_a_path_the_agent_must_ask_for() -> None:
    from r4.companion.permission_rules import dangerous_path_reason

    arguments = {"path": ".r4/worker.json", "content": "{}"}
    assert dangerous_path_reason("file_write", arguments)


def test_file_names_reach_the_gate_shell_quoted(repo: Path, harness: Harness, task: str) -> None:
    _gate(repo, "printf '%s\\n' {files}")

    def odd_name(_session: FakeSession, _prompt: str) -> str:
        Path("a b; echo owned.txt").write_text("x\n")
        return "done"

    harness.script = odd_name

    worker_cli("run", "--task-file", task, "--id", "t1", *OFF)

    assert (_record(repo, "t1") / "validate-gate.log").read_text() == "a b; echo owned.txt\n"


def test_a_gate_file_this_r4_cannot_read_is_refused_not_skipped(
    repo: Path, harness: Harness, task: str
) -> None:
    commit_file(repo, ".r4/worker.json", '{"schema_version": 2, "gate": {}}', force=True)

    code = worker_cli("run", "--task-file", task, "--id", "t1", *OFF)

    (check,) = _report(repo, "t1")["validation"]
    assert code == 3
    assert check["ran"] is False and "version 1 gate file" in check["refused"]


def test_the_gate_timeout_comes_from_the_file(repo: Path) -> None:
    base = _gate(repo, "true", timeout_sec=5)

    check = workers.gate_check(repo, base, [])

    assert check is not None and check.timeout_sec == 5
    assert workers.gate_check(repo, _gate(repo, "true"), []).timeout_sec == 1800


def test_the_checks_go_through_the_sandbox_and_a_refusal_fails_closed(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4.companion.sandbox import SandboxError

    asked: list[tuple[str, str]] = []

    class Refusing:
        def wrap(self, args, *, shell, cwd, env):  # noqa: ANN001, ANN202
            asked.append((" ".join(args), cwd))
            raise SandboxError("sandbox.unavailable", "no backend here")

        def close(self) -> None:
            asked.append(("close", ""))

    modes: list[str] = []
    monkeypatch.setattr(
        workers, "validation_sandbox", lambda mode, path: modes.append(mode) or Refusing()
    )

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "touch ran.txt")

    report = _report(repo, "t1")
    tree = report["worktree"]["path"]
    (check,) = report["validation"]
    assert code == 3 and modes == ["on"]
    assert asked == [("bash -c touch ran.txt", tree), ("close", "")]
    assert check["ran"] is False and check["refused"] == "sandbox.unavailable: no backend here"
    assert not (Path(tree) / "ran.txt").exists()


def test_the_validation_sandbox_has_the_worktree_as_its_only_write_root(repo: Path) -> None:
    context = workers.validation_sandbox("on", repo)
    try:
        assert context.status()["mode"] == "on"
        assert str(repo) in context.status()["write_roots"]
    finally:
        context.close()
    off = workers.validation_sandbox("off", repo)
    spec = off.wrap(["bash", "-c", "true"], shell=False, cwd=str(repo), env={})
    off.close()
    assert spec.sandboxed is False


# ── r4 worker validate ─────────────────────────────────────────────────────


def test_validate_runs_the_checks_again_and_replaces_them_in_the_report(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    worker_cli(
        *("run", "--task-file", task, "--id", "t1", *OFF),
        *("--validate", "test -f fixed.txt", "--no-validate"),
    )
    before = _report(repo, "t1")

    assert worker_cli("validate", "t1") == 3
    assert "validation_failed" in _report(repo, "t1")["issues"]

    (Path(before["worktree"]["path"]) / "fixed.txt").write_text("by the reviewer\n")
    capsys.readouterr()
    assert worker_cli("validate", "t1", "--json") == 0

    after = _report(repo, "t1")
    assert json.loads(capsys.readouterr().out) == after
    # The worktree no longer holds the measured patch, and the report says so.
    assert (after["validation"][0]["passed"], after["issues"]) == (
        True,
        ["sandbox_off", "patch_changed"],
    )
    kept = ("modified_files", "patch_sha256", "status", "exit_code", "claimed", "seconds")
    assert [after[key] for key in kept] == [before[key] for key in kept]


def test_validate_exit_2_unknown_id_nothing_to_run_and_worktree_gone(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    assert worker_cli("validate", "nope") == 2
    assert "no worker task nope" in capsys.readouterr().err

    worker_cli("run", "--task-file", task, "--id", "bare", *OFF)
    assert worker_cli("validate", "bare") == 2
    assert "nothing to run" in capsys.readouterr().err

    harness.script = lambda session, prompt: "changed nothing"
    worker_cli("run", "--task-file", task, "--id", "gone", *OFF, "--validate", "true")
    assert worker_cli("validate", "gone") == 2
    assert "worktree_gone" in capsys.readouterr().err


# ── r4 worker report ───────────────────────────────────────────────────────


def test_report_prints_the_stored_report_and_notices_a_changed_patch(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    worker_cli("run", "--task-file", task, "--id", "t1")
    stored = (_record(repo, "t1") / "report.json").read_text()
    capsys.readouterr()

    assert worker_cli("report", "t1", "--json") == 0
    assert json.loads(capsys.readouterr().out) == json.loads(stored)

    (Path(json.loads(stored)["worktree"]["path"]) / "new.txt").write_text("edited later\n")
    assert worker_cli("report", "t1", "--json") == 0

    assert json.loads(capsys.readouterr().out)["issues"] == ["patch_changed"]
    # Reading never rewrites the record.
    assert (_record(repo, "t1") / "report.json").read_text() == stored


def test_report_derives_running_and_interrupted_from_the_pid(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    for task_id, pid in (("live", os.getpid()), ("dead", ended.pid)):
        document = {"schema_version": 1, "task_id": task_id, "pid": pid, "created_at": task_id}
        workers.create_record(repo, document, "task text")

    assert worker_cli("report", "live", "--json") == 0
    live = json.loads(capsys.readouterr().out)
    assert worker_cli("report", "dead") == 0

    assert (live["status"], live["requires_review"]) == ("running", True)
    assert "worker dead: interrupted (no report yet)" in capsys.readouterr().out
    assert not (_record(repo, "live") / "report.json").exists()


def test_an_unknown_id_or_schema_version_is_refused_by_name(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    worker_cli("run", "--task-file", task, "--id", "t1")
    path = _record(repo, "t1") / "report.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), "schema_version": 2}))

    assert worker_cli("report", "t1") == 2
    assert "schema_version 2" in capsys.readouterr().err
    assert worker_cli("report", "missing") == 2
    assert "(unknown)" in capsys.readouterr().err
    assert worker_cli("report", "../t1") == 2


# ── r4 worker list ─────────────────────────────────────────────────────────


def _two_tasks(harness: Harness, task: str) -> None:
    worker_cli("run", "--task-file", task, "--id", "one")
    harness.script = lambda session, prompt: "changed nothing"
    worker_cli("run", "--task-file", task, "--id", "two", *OFF)


def test_list_json_has_a_row_per_task(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    _two_tasks(harness, task)
    capsys.readouterr()

    assert worker_cli("list", "--json") == 0

    listed = json.loads(capsys.readouterr().out)
    by_id = {row["task_id"]: row for row in listed["tasks"]}
    assert listed["schema_version"] == 1
    assert {name: row["state"] for name, row in by_id.items()} == {
        "one": "completed",
        "two": "completed",
    }
    assert (by_id["one"]["modified_files"], by_id["one"]["model"]) == (1, "stub-model")
    assert by_id["two"]["issues"] == ["no_files_modified", "sandbox_off"]


def test_list_prints_a_line_per_task(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    assert worker_cli("list") == 0
    assert "no worker tasks" in capsys.readouterr().out

    _two_tasks(harness, task)
    capsys.readouterr()
    assert worker_cli("list") == 0

    text = capsys.readouterr().out
    assert "one  completed  stub-model  1 file(s)  issues: -" in text
    assert "two  completed  stub-model  0 file(s)  issues: no_files_modified,sandbox_off" in text


def test_list_keeps_going_past_a_record_it_cannot_read(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    worker_cli("run", "--task-file", task, "--id", "good")
    workers.create_record(repo, {"schema_version": 9, "task_id": "future"}, "x")
    capsys.readouterr()

    assert worker_cli("list", "--json") == 0

    states = {row["task_id"]: row["state"] for row in json.loads(capsys.readouterr().out)["tasks"]}
    assert states == {"good": "completed", "future": "unreadable"}


# ── the contract ───────────────────────────────────────────────────────────


def test_what_run_writes_matches_the_versioned_schemas(
    repo: Path, harness: Harness, task: str
) -> None:
    _gate(repo, "true")
    worker_cli("run", "--task-file", task, "--id", "t1", *OFF, "--validate", "true")
    record = _record(repo, "t1")
    stored_task = json.loads((record / "task.json").read_text())
    report = _report(repo, "t1")

    jsonschema.validate(stored_task, _schema("task"))
    jsonschema.validate(report, _schema("report"))
    assert stored_task["schema_version"] == report["schema_version"] == workers.SCHEMA_VERSION == 1
    gate = json.loads((Path(report["worktree"]["path"]) / ".r4" / "worker.json").read_text())
    jsonschema.validate(gate, _schema("gate"))


def test_the_schemas_name_every_issue_code_and_status() -> None:
    properties = _schema("report")["properties"]
    codes = workers.issues_for(
        {
            "status": "error",
            "commits_ahead": 1,
            "validation": [{"ran": True, "passed": False}],
            "sandbox": {"mode": "off"},
        },
        patch_changed=True,
    ) + workers.issues_for(
        {"status": "timeout", "measure_error": "git failed", "refs_changed": ["refs/heads/x"]}
    )
    codes += workers.issues_for({"status": "exhausted"})
    codes += workers.issues_for({"status": "stopped"})
    for why in ("time", "handoff"):
        codes += workers.issues_for({"status": "exhausted", "unfinished": why})

    assert set(properties["issues"]["items"]["enum"]) == set(codes)
    assert tuple(properties["status"]["enum"]) == workers.STATUSES


def test_a_failed_turn_report_also_matches_the_schema(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def cannot_open(*_args: object, **_kwargs: object) -> None:
        raise ValueError("unknown skill: none")

    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", cannot_open)

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 1

    report = _report(repo, "t1")
    jsonschema.validate(report, _schema("report"))
    assert report["session_id"] is None and report["worktree"]["path"] == ""
    assert report["issues"] == ["turn_error", "no_files_modified"]


# ── the dev script ─────────────────────────────────────────────────────────


def test_the_dev_script_is_a_shim_over_the_command(tmp_path: Path) -> None:
    script = Path(__file__).resolve().parents[2] / "scripts" / "dev" / "r4-worker.sh"
    stub = tmp_path / "r4"
    stub.write_text('#!/usr/bin/env bash\nprintf "%s\\n" "$@"\n')
    stub.chmod(0o755)

    done = subprocess.run(
        ["bash", str(script), "t1", "task.md", "--model", "m-1", "--validate", "pytest -q"],
        env={**os.environ, "R4_BIN": str(stub)},
        capture_output=True,
        text=True,
        check=False,
    )

    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == [
        "worker",
        "run",
        "--id",
        "t1",
        "--task-file",
        "task.md",
        "--model",
        "m-1",
        "--validate",
        "pytest -q",
    ]
    assert subprocess.run(["bash", str(script)], capture_output=True, check=False).returncode == 2


# ── the entry point ────────────────────────────────────────────────────────


def test_the_command_is_reachable_from_the_r4_entry_point(repo: Path) -> None:
    source = str(Path(__file__).resolve().parents[1] / "src")
    done = subprocess.run(
        [sys.executable, "-m", "r4.cli", "worker", "list", "--json"],
        cwd=repo,
        env={**os.environ, "PYTHONPATH": source},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )

    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == {"schema_version": 1, "tasks": []}
