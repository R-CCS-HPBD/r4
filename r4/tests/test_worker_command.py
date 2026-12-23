"""``r4 worker run`` (ADR-120 D-1, D-2, D-3): one headless turn in a worktree,
a measured record, no path to history.

The agent is a stub (``worker_fakes.FakeSession``): no model, no network.
The worktree, the diff and the file list are real git on a scratch repository.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from pathlib import Path

import pytest
from git_hermetic import run_git
from worker_fakes import FakeSession, Harness, commit_file, head, make_repo, worker_cli

from r4 import workers
from r4 import worktrees as wt


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_repo(tmp_path / "repo")
    monkeypatch.chdir(root)
    return root


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch):
    made = Harness().install(monkeypatch)
    yield made
    made.release()


@pytest.fixture
def task(tmp_path: Path) -> str:
    path = tmp_path / "task.md"
    path.write_text("Add new.txt and change a.txt.\n")
    return str(path)


def _edit(session: FakeSession, _prompt: str) -> str:
    """A turn that changes one file and adds one, in the directory it is in."""
    Path("a.txt").write_text("one\ntwo\n")
    Path("new.txt").write_text("fresh\n")
    session.tool("file_edit")
    session.tool("file_write")
    return "I changed a.txt and added new.txt. I ran nothing."


def _record(repo: Path, task_id: str) -> Path:
    return repo / ".r4" / "workers" / task_id


def _report(repo: Path, task_id: str) -> dict:
    return json.loads((_record(repo, task_id) / "report.json").read_text())


def test_run_makes_the_worktree_and_branch_from_the_base_and_never_commits(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _edit
    base = head(repo)

    assert worker_cli("run", "--task-file", task, "--id", "t1", "--json") == 0

    report = _report(repo, "t1")
    tree = repo / ".r4" / "worktrees" / "w-t1"
    assert report["worktree"] == {
        "path": str(tree),
        "branch": "r4/w-t1",
        "base_commit": base,
        "managed": True,
        "removed": False,
    }
    assert run_git(tree, "symbolic-ref", "--short", "HEAD").stdout.strip() == "r4/w-t1"
    # Nothing was committed: the branch still points at the base.
    assert (head(tree), report["commits_ahead"]) == (base, 0)


def test_run_never_writes_the_callers_checkout(repo: Path, harness: Harness, task: str) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    assert (repo / "a.txt").read_text() == "one\n"
    assert not (repo / "new.txt").exists()
    assert run_git(repo, "status", "--porcelain").stdout == ""
    assert Path.cwd() == repo


def test_the_change_in_the_report_is_measured_from_git(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    report = _report(repo, "t1")
    patch = (_record(repo, "t1") / "patch.diff").read_text()
    assert (report["status"], report["exit_code"]) == ("completed", 0)
    assert report["modified_files"] == ["a.txt", "new.txt"]
    assert report["diff_stat"] == {"files": 2, "insertions": 2, "deletions": 0}
    assert "+two" in patch
    assert "+fresh" in patch
    assert report["patch_sha256"] == hashlib.sha256(patch.encode()).hexdigest()


def test_the_activity_in_the_report_is_measured_from_the_session(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    report = _report(repo, "t1")
    counted = {key: report[key] for key in ("tool_calls", "tool_errors", "tool_blocked")}
    assert counted == {"tool_calls": 2, "tool_errors": 0, "tool_blocked": 0}
    assert report["usage"] == {
        "llm_calls": 3,
        "prompt_tokens": 100,
        "completion_tokens": 20,
        "total_tokens": 120,
        "estimated_calls": 1,
    }
    assert (report["model"], report["source"]) == ("stub-model", "local")
    assert report["session_id"] == "s-worker-0001"
    assert (report["sandbox"]["mode"], report["issues"]) == ("on", [])
    assert "r4 -p: tool file_edit" in (_record(repo, "t1") / "activity.log").read_text()


def test_the_models_own_words_are_kept_apart_and_never_clear_the_review(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    report = _report(repo, "t1")
    said = "I changed a.txt and added new.txt. I ran nothing."
    assert report["claimed"] == {"summary": said, "handoff": None}
    assert report["requires_review"] is True
    assert (_record(repo, "t1") / "answer.txt").read_text() == report["claimed"]["summary"]


def test_the_record_holds_the_same_files_whatever_the_turn_did(
    repo: Path, harness: Harness, task: str
) -> None:
    worker_cli("run", "--task-file", task, "--id", "quiet")

    assert sorted(path.name for path in _record(repo, "quiet").iterdir()) == [
        "activity.log",
        "answer.txt",
        "conversation.json",
        "patch.diff",
        "report.json",
        "task.json",
        "task.md",
        "turn-ended",
    ]


def test_the_turn_is_the_headless_session_turn_tagged_as_a_worker(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    session = harness.session
    assert harness.saved == [session]
    assert session.name == "worker:t1"
    assert session.metadata["worker"] == {"schema_version": 1, "task_id": "t1"}
    assert session.prompts[0].startswith("Add new.txt and change a.txt.")
    assert session.prompts[0].endswith(workers.RULES)
    # Autopilot for the turn, and the worker's sandbox choice handed to it.
    assert harness.launch == ["on"]
    assert session.rebinds == [str(repo / ".r4" / "worktrees" / "w-t1"), str(repo)]


def test_the_task_record_holds_the_inputs(repo: Path, harness: Harness, task: str) -> None:
    worker_cli(
        *("run", "--task-file", task, "--id", "t1", "--model", "m-1"),
        *("--validate", "true", "--sandbox", "off", "--timeout", "30"),
    )

    record = _record(repo, "t1")
    stored = json.loads((record / "task.json").read_text())
    asked = ("schema_version", "task_id", "model", "source", "validate", "sandbox")
    assert {key: stored[key] for key in asked} == {
        "schema_version": 1,
        "task_id": "t1",
        "model": "m-1",
        "source": None,
        "validate": "true",
        "sandbox": "off",
    }
    assert (stored["timeout_sec"], stored["base"]) == (30, "head")
    assert stored["worktree"] == {"path": None, "managed": True}
    assert stored["pid"] == os.getpid()
    assert (record / "task.md").read_text() == "Add new.txt and change a.txt.\n"
    # The record is beside the worktrees, and git does not see it.
    assert run_git(repo, "status", "--porcelain").stdout == ""


def test_base_takes_a_commit_ish(repo: Path, harness: Harness, task: str) -> None:
    first = head(repo)
    commit_file(repo, "later.txt", "later\n")

    assert worker_cli("run", "--task-file", task, "--id", "old", "--base", "HEAD~1") == 0
    assert worker_cli("run", "--task-file", task, "--id", "sha", "--base", first) == 0

    harness.script = _edit
    assert worker_cli("run", "--task-file", task, "--id", "kept", "--base", first) == 0
    report = _report(repo, "kept")
    assert report["worktree"]["base_commit"] == first
    assert not (Path(report["worktree"]["path"]) / "later.txt").exists()
    assert _report(repo, "old")["worktree"]["base_commit"] == first


def test_the_default_base_is_the_callers_state_uncommitted_work_included(
    repo: Path, harness: Harness, task: str
) -> None:
    (repo / "a.txt").write_text("one\nmine\n")
    harness.script = lambda session, prompt: Path("new.txt").write_text("x\n") and "done"

    worker_cli("run", "--task-file", task, "--id", "t1")

    report = _report(repo, "t1")
    tree = Path(report["worktree"]["path"])
    assert (tree / "a.txt").read_text() == "one\nmine\n"
    # The caller's own edit is the base, not part of the worker's change.
    assert report["modified_files"] == ["new.txt"]
    assert report["worktree"]["base_commit"] != head(repo)


def test_worktrees_create_accepts_a_commit_ish_and_names_a_bad_one(repo: Path) -> None:
    first = head(repo)
    commit_file(repo, "later.txt", "later\n")

    made, _warning = wt.create(repo, "at-first", base=first)

    assert made.base == first
    with pytest.raises(wt.WorkspaceError) as refused:
        wt.create(repo, "nowhere", base="no-such-ref")
    assert refused.value.code == "no_commit"
    with pytest.raises(wt.WorkspaceError):
        wt.resolve_commit(repo, "--all")


def test_the_worker_deny_rules_refuse_history_verbs_by_name(
    repo: Path, harness: Harness, task: str
) -> None:
    def probe(session: FakeSession, _prompt: str) -> str:
        check = session.permissions.check
        session.seen = {
            "commit": check("shell_exec", {"command": "git commit -m done"}),
            "chained": check("shell_exec", {"command": "ls && git push origin HEAD"}),
            "options": check("shell_exec", {"command": "git -C . commit -m done"}),
            "leave": check("worktree_exit", {}),
            "status": check("shell_exec", {"command": "git status"}),
            "write": check("file_write", {"path": "notes.txt", "content": "x"}),
        }
        return "probed"

    harness.script = probe

    worker_cli("run", "--task-file", task, "--id", "t1")

    assert harness.session.seen == {
        "commit": False,
        "chained": False,
        "options": False,
        "leave": False,
        "status": True,
        "write": True,
    }
    rules = [rule for rule in harness.session.permissions.ruleset.rules if rule.source == "worker"]
    verbs = (*workers.DENIED_GIT_VERBS, *workers.GUARDED_GIT_VERBS)
    assert len(rules) == len(verbs) + len(workers.DENIED_TOOLS)


def test_a_commit_the_rules_missed_is_measured(repo: Path, harness: Harness, task: str) -> None:
    def commits(_session: FakeSession, _prompt: str) -> str:
        Path("new.txt").write_text("fresh\n")
        run_git(Path.cwd(), "add", "new.txt")
        run_git(Path.cwd(), "commit", "-q", "-m", "worker commit")
        return "done, nothing committed"

    harness.script = commits

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 0

    report = _report(repo, "t1")
    assert report["commits_ahead"] == 1
    assert "worker_committed" in report["issues"]
    assert report["modified_files"] == ["new.txt"]


def test_a_changed_file_that_is_not_utf8_is_still_measured(
    repo: Path, harness: Harness, task: str
) -> None:
    def latin(_session: FakeSession, _prompt: str) -> str:
        Path("latin.txt").write_bytes(b"caf\xe9\n")
        return "done"

    harness.script = latin

    worker_cli("run", "--task-file", task, "--id", "t1")

    report = _report(repo, "t1")
    patch = (_record(repo, "t1") / "patch.diff").read_text(encoding="utf-8")
    assert report["modified_files"] == ["latin.txt"]
    assert report["issues"] == []
    assert "+caf" in patch
    assert report["patch_sha256"] == hashlib.sha256(patch.encode()).hexdigest()


def test_a_turn_that_changes_nothing_says_so_and_its_worktree_is_removed(
    repo: Path, harness: Harness, task: str
) -> None:
    assert worker_cli("run", "--task-file", task, "--id", "t1") == 0

    report = _report(repo, "t1")
    assert report["issues"] == ["no_files_modified"]
    assert report["worktree"]["removed"] is True
    assert not Path(report["worktree"]["path"]).exists()
    assert report["claimed"]["summary"] == "nothing done"


def _fails(session: FakeSession, _prompt: str) -> str:
    Path("half.txt").write_text("partial\n")
    session.tool("shell_exec", "boom\n[exit code: 2]")
    raise RuntimeError("the endpoint went away")


def test_a_failed_turn_is_status_error_and_exit_1(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _fails

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true", "--json")

    printed = json.loads(capsys.readouterr().out)
    assert code == 1
    assert printed == _report(repo, "t1")
    assert (printed["status"], printed["exit_code"]) == ("error", 1)
    assert "turn_error" in printed["issues"]
    assert "the endpoint went away" in (_record(repo, "t1") / "answer.txt").read_text()


def test_a_failed_turn_is_still_measured_and_its_checks_are_not_run(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _fails

    worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true")

    report = _report(repo, "t1")
    assert report["tool_errors"] == 1
    assert report["modified_files"] == ["half.txt"]
    ran = {check["name"]: check["ran"] for check in report["validation"]}
    assert ran == {"task": False}


def test_a_turn_that_ran_out_of_tool_rounds_is_exhausted_not_completed(
    repo: Path, harness: Harness, task: str
) -> None:
    """2026-12-21: such a turn reported ``completed`` and, with no file
    changed, the line took the task for a false premise."""
    from r4.companion.agent import ROUND_CHECKPOINT_PREFIX

    harness.script = lambda _session, _prompt: f"{ROUND_CHECKPOINT_PREFIX}75 tool rounds"

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true")

    report = _report(repo, "t1")
    assert (code, report["status"], report["exit_code"]) == (1, "exhausted", 1)
    assert "rounds_exhausted" in report["issues"]
    assert {check["name"]: check["ran"] for check in report["validation"]} == {"task": False}


def test_a_checkpoint_the_model_wrote_itself_is_exhausted_too(
    repo: Path, harness: Harness, task: str
) -> None:
    """2026-12-22: only the fallback digest carries the prefix; the usual
    checkpoint is the model's own text and was reported ``completed``."""

    def stopped(session: FakeSession, _prompt: str) -> str:
        session.agent.stopped_by_guard = True
        return "Found two files; next: read them."

    harness.script = stopped

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true")

    assert (code, _report(repo, "t1")["status"]) == (1, "exhausted")


def test_the_round_checkpoint_starts_with_the_prefix_the_worker_reads():
    from r4.companion.agent import ROUND_CHECKPOINT_PREFIX, ResearchCompanion

    digest = ResearchCompanion._round_exhausted_fallback(None, [], 75)  # type: ignore[arg-type]
    assert digest.startswith(f"{ROUND_CHECKPOINT_PREFIX}75 tool rounds")


def test_a_turn_past_its_timeout_is_cancelled_and_exits_124(
    repo: Path, harness: Harness, task: str
) -> None:
    def waits(session: FakeSession, _prompt: str) -> str:
        Path("slow.txt").write_text("started\n")
        deadline = time.monotonic() + 10
        while not session._turn_cancel.is_set() and time.monotonic() < deadline:
            time.sleep(0.01)
        return "stopped when asked"

    harness.script = waits

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--timeout", "0.2")

    report = _report(repo, "t1")
    assert code == 124 and report["status"] == "timeout" and report["exit_code"] == 124
    assert "timeout" in report["issues"]
    assert report["modified_files"] == ["slow.txt"]
    assert harness.hard_exits == []


def test_a_turn_that_ignores_the_cancel_is_given_up_on_at_the_hard_deadline(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    stuck = threading.Event()
    harness.script = lambda session, prompt: str(stuck.wait(20))
    monkeypatch.setattr(workers, "HARD_DEADLINE_SEC", 0.1)

    try:
        code = worker_cli("run", "--task-file", task, "--id", "t1", "--timeout", "0.2")
        report = _report(repo, "t1")
    finally:
        stuck.set()

    assert harness.hard_exits == [124]
    assert code == 124 and report["status"] == "timeout"
    # The worktree is left as it is for the reviewer.
    assert report["worktree"]["removed"] is False
    assert Path(report["worktree"]["path"]).is_dir()


def test_an_id_collision_is_refused_and_the_first_record_is_kept(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _edit
    assert worker_cli("run", "--task-file", task, "--id", "t1") == 0
    first = (_record(repo, "t1") / "report.json").read_text()
    sessions = len(harness.sessions)

    code = worker_cli("run", "--task-file", task, "--id", "t1")

    assert code == 2 and "exists" in capsys.readouterr().err
    assert (_record(repo, "t1") / "report.json").read_text() == first
    assert len(harness.sessions) == sessions
    with pytest.raises(workers.WorkerError) as refused:
        workers.create_record(repo, {"task_id": "t1"}, "again")
    assert refused.value.code == "exists"


@pytest.mark.parametrize(
    ("extra", "word"),
    [
        (("--id", "bad/id"), "task id"),
        (("--id", "t1", "--base", "no-such-ref"), "not a commit"),
        (("--id", "t1", "--timeout", "0"), "positive"),
        (("--id", "t1", "--worktree", "/"), "not a git work tree"),
    ],
)
def test_a_run_that_cannot_start_exits_2_and_writes_nothing(
    repo: Path,
    harness: Harness,
    task: str,
    capsys: pytest.CaptureFixture[str],
    extra: tuple[str, ...],
    word: str,
) -> None:
    assert worker_cli("run", "--task-file", task, *extra) == 2

    assert word in capsys.readouterr().err
    assert not (repo / ".r4").exists()
    assert harness.sessions == []


def test_a_missing_or_empty_task_file_exits_2(
    repo: Path, harness: Harness, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    empty = tmp_path / "empty.md"
    empty.write_text("  \n")

    assert worker_cli("run", "--task-file", str(tmp_path / "none.md"), "--id", "t1") == 2
    assert worker_cli("run", "--task-file", str(empty), "--id", "t1") == 2

    assert "bad_task_file" in capsys.readouterr().err
    assert not (repo / ".r4").exists()


def test_outside_a_git_repository_is_refused(
    harness: Harness, task: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bare = tmp_path / "plain"
    bare.mkdir()
    monkeypatch.chdir(bare)

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 2
    assert worker_cli("list") == 2


def test_the_sandbox_is_on_by_default_and_never_falls_back_to_off(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.sandbox_refusal = "bwrap is not installed"
    harness.script = _edit

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 2

    assert "sandbox.unavailable" in capsys.readouterr().err
    assert not (repo / ".r4").exists() and harness.sessions == []

    # Off is an explicit choice, and the report says so.
    assert worker_cli("run", "--task-file", task, "--id", "t1", "--sandbox", "off") == 0
    assert harness.launch == ["off"]
    assert _report(repo, "t1")["issues"] == ["sandbox_off"]


def test_worktree_path_works_in_an_existing_work_tree(
    repo: Path, harness: Harness, task: str, tmp_path: Path
) -> None:
    mine = tmp_path / "mine"
    run_git(repo, "worktree", "add", "-q", "-b", "mine", str(mine))
    harness.script = _edit

    assert worker_cli("run", "--task-file", task, "--id", "t1", "--worktree", str(mine)) == 0

    report = _report(repo, "t1")
    assert report["worktree"] == {
        "path": str(mine),
        "branch": "mine",
        "base_commit": head(repo),
        "managed": False,
        "removed": False,
    }
    assert report["modified_files"] == ["a.txt", "new.txt"]
    assert not (repo / ".r4" / "worktrees").exists()
    assert harness.session.rebinds == [str(mine)]
    assert Path.cwd() == repo


def test_a_leftover_worktree_of_the_same_name_is_refused(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    wt.create(repo, "w-t1")

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 2

    assert "worktree w-t1 exists" in capsys.readouterr().err
    assert not (repo / ".r4" / "workers").exists()


def test_run_prints_a_short_table_without_json(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _edit

    worker_cli("run", "--task-file", task, "--id", "t1")

    out = capsys.readouterr().out
    assert "worker t1: completed (exit 0)  model stub-model" in out
    assert "2 file(s), +2 -0, 0 commit(s) ahead" in out
    assert "review required" in out


def test_r4_p_still_prints_its_answer_through_the_shared_turn(
    harness: Harness, capsys: pytest.CaptureFixture[str]
) -> None:
    from types import SimpleNamespace

    from r4.companion import ui

    harness.script = lambda session, prompt: f"answer to {prompt}"

    ui.launch(client=SimpleNamespace(config=SimpleNamespace()), prompt="hello")

    assert capsys.readouterr().out.strip() == "answer to hello"
    # No worker hook and no sandbox override on the plain path.
    assert harness.launch == [None]
    assert "worker" not in harness.session.metadata


def test_before_send_runs_after_the_sandbox_and_before_the_prompt(harness: Harness) -> None:
    from types import SimpleNamespace

    from r4.companion import ui

    order: list[str] = []
    harness.script = lambda session, prompt: order.append("send") or "ok"

    answer, session = ui.run_headless_turn(
        SimpleNamespace(config=SimpleNamespace()),
        "p",
        session_id=None,
        model=None,
        skill=None,
        system=None,
        allow_all_tools=True,
        mode=None,
        sandbox="off",
        before_send=lambda s: order.append(f"hook:{harness.launch}"),
    )

    assert (answer, session) == ("ok", harness.session)
    assert order == ["hook:['off']", "send"]
    assert harness.saved == [session]
