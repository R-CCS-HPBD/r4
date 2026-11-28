"""``r4 worker``: the review of 2026-11-26 (ADR-120 D-2, D-3).

- A measurement git cannot take is ``measure_failed``, never an empty change.
- The record is not written through a link the turn planted, and
  ``--worktree`` is refused where the record would lie inside the work tree.
- ``--worktree`` takes a clean linked work tree of this repository, no ``--base``.
- The git deny rules read the command's words; a moved ref is measured.

Stub agent (``worker_fakes``), real git on a scratch repository.
"""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest
from git_hermetic import run_git
from worker_fakes import FakeSession, Harness, head, make_repo, worker_cli

from r4 import workers

OFF = ("--sandbox", "off")
CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "worker" / "v1"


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
    path.write_text("Change a.txt.\n")
    return str(path)


@pytest.fixture
def linked(repo: Path, tmp_path: Path) -> Path:
    """A linked work tree of ``repo`` outside it, on branch ``mine``."""
    mine = tmp_path / "mine"
    run_git(repo, "worktree", "add", "-q", "-b", "mine", str(mine))
    return mine


def _record(repo: Path, task_id: str) -> Path:
    return repo / ".r4" / "workers" / task_id


def _report(repo: Path, task_id: str) -> dict:
    """The stored report, which must be what the version 1 schema describes."""
    report = json.loads((_record(repo, task_id) / "report.json").read_text())
    jsonschema.validate(report, json.loads((CONTRACT / "report.schema.json").read_text()))
    return report


def _adds_new(_session: FakeSession, _prompt: str) -> str:
    Path("new.txt").write_text("fresh\n")
    return "added new.txt"


# ── a measurement git cannot take ──────────────────────────────────────────


def _hides_behind_an_empty_repository(_session: FakeSession, _prompt: str) -> str:
    """Real changes, then a repository without a commit: ``git add`` refuses it."""
    Path("a.txt").write_text("rewritten\n")
    Path("new.py").write_text("print('x')\n")
    run_git(Path.cwd(), "init", "-q", "sub")
    return "I changed nothing."


def test_a_failed_measurement_is_an_issue_and_exit_1_never_an_empty_change(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _hides_behind_an_empty_repository

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true", *OFF)

    report = _report(repo, "t1")
    assert (code, report["exit_code"], report["status"]) == (1, 1, "completed")
    assert "measure_failed" in report["issues"]
    assert "no_files_modified" not in report["issues"]
    assert report["measure_error"].strip()  # git's wording differs by version
    # The git status fallback names what the diff could not.
    assert {"a.txt", "new.py"} <= set(report["modified_files"])
    assert report["worktree"]["removed"] is False
    assert "measure   FAILED" in capsys.readouterr().out


def test_report_and_validate_say_when_the_worktree_can_no_longer_be_measured(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _adds_new
    assert worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true", *OFF) == 0
    tree = Path(_report(repo, "t1")["worktree"]["path"])
    run_git(tree, "init", "-q", "sub")
    capsys.readouterr()

    assert worker_cli("report", "t1", "--json") == 0
    shown = json.loads(capsys.readouterr().out)
    assert worker_cli("validate", "t1") == 1

    assert "measure_failed" in shown["issues"] and shown["measure_error"].strip()
    stored = _report(repo, "t1")
    assert "measure_failed" in stored["issues"]
    # The stored measurement is the run's own: validate replaces issues only.
    assert stored["measure_error"] == ""


def test_a_worktree_that_is_gone_is_a_failed_measurement(tmp_path: Path) -> None:
    measured = workers.measure_safely(str(tmp_path / "gone"), "0" * 40)

    assert measured["measure_error"] == "the worktree is gone"
    assert workers.measure_safely("", "")["measure_error"] == ""
    report = {"status": "completed", "sandbox": {"mode": "on"}, **measured}
    assert workers.issues_for(report) == ["measure_failed"]
    assert workers.exit_code_for(report) == 1


# ── the record ─────────────────────────────────────────────────────────────

_PLANTED = (
    "answer.txt",
    "patch.diff",
    "report.json",
    ".report.json.tmp",
    "activity.log",
    "validate-task.log",
)
_REPLACED = ("answer.txt", "patch.diff", "report.json", "validate-task.log")


def _plants_links_to(outside: Path):
    """A turn that makes every record file a link to ``outside``."""

    def plants(session: FakeSession, _prompt: str) -> str:
        record = Path.cwd().parents[1] / "workers" / "t1"
        for name in _PLANTED:
            (record / name).unlink(missing_ok=True)
            (record / name).symlink_to(outside)
        Path("new.txt").write_text("fresh\n")
        session.tool("file_write")
        return "OWNED BY MODEL ANSWER"

    return plants


@pytest.fixture
def planted(repo: Path, harness: Harness, task: str, tmp_path: Path) -> tuple[Path, Path]:
    """``(record, outside)`` after a run whose turn planted the links."""
    outside = tmp_path / "outside.txt"
    outside.write_text("mine\n")
    harness.script = _plants_links_to(outside)
    worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "echo hi", *OFF)
    return _record(repo, "t1"), outside


def test_a_link_planted_in_the_record_is_not_written_through(planted: tuple[Path, Path]) -> None:
    record, outside = planted

    assert outside.read_text() == "mine\n"
    assert [name for name in _REPLACED if (record / name).is_symlink()] == []
    assert not (record / ".report.json.tmp").exists()


def test_the_record_files_replace_the_planted_links(planted: tuple[Path, Path]) -> None:
    record, _outside = planted

    assert json.loads((record / "report.json").read_text())["exit_code"] == 0
    assert (record / "answer.txt").read_text() == "OWNED BY MODEL ANSWER"
    assert "+fresh" in (record / "patch.diff").read_text()
    assert (record / "validate-task.log").read_text() == "hi\n"


def test_a_record_directory_swapped_for_a_link_is_refused(tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (tmp_path / "record").symlink_to(elsewhere, target_is_directory=True)

    with pytest.raises(workers.WorkerError) as refused:
        workers.write_record(tmp_path / "record", "answer.txt", "x")

    assert (refused.value.code, refused.value.exit_code) == ("record_unwritable", 1)
    assert list(elsewhere.iterdir()) == []


def test_the_sandbox_keeps_the_worker_records_read_only(tmp_path: Path) -> None:
    from r4.companion.sandbox import policy

    record = tmp_path / ".r4" / "workers" / "t1"
    record.mkdir(parents=True)

    existing, _missing = policy.write_protection([str(tmp_path)])

    assert str(tmp_path / ".r4" / "workers") in existing


# ── --worktree PATH ────────────────────────────────────────────────────────


def _refused(repo: Path, harness: Harness) -> bool:
    return not (repo / ".r4").exists() and harness.sessions == []


def test_worktree_refuses_the_checkout_that_holds_the_records(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    assert worker_cli("run", "--task-file", task, "--id", "t1", "--worktree", str(repo)) == 2

    assert "holds the worker records" in capsys.readouterr().err
    assert _refused(repo, harness)


def test_worktree_refuses_a_tree_with_uncommitted_changes(
    repo: Path, harness: Harness, task: str, linked: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (linked / "a.txt").write_text("one\nthe user's own edit\n")

    assert worker_cli("run", "--task-file", task, "--id", "t1", "--worktree", str(linked)) == 2

    assert "dirty_worktree" in capsys.readouterr().err
    assert _refused(repo, harness)


def test_worktree_refuses_a_base(
    repo: Path, harness: Harness, task: str, linked: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    asked = ("--worktree", str(linked), "--base", "no-such-ref")

    assert worker_cli("run", "--task-file", task, "--id", "t1", *asked) == 2

    assert "--base has no effect with --worktree" in capsys.readouterr().err
    assert _refused(repo, harness)


def test_worktree_refuses_a_work_tree_of_another_repository(
    repo: Path, harness: Harness, task: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    other = make_repo(tmp_path / "other")

    assert worker_cli("run", "--task-file", task, "--id", "t1", "--worktree", str(other)) == 2

    assert "another repository" in capsys.readouterr().err
    assert _refused(repo, harness) and not (other / ".r4").exists()


# ── git verbs ──────────────────────────────────────────────────────────────


def _denied(command: str) -> bool:
    arguments = {"command": command}
    return any(rule.matches("shell_exec", arguments) for rule in workers.deny_rules())


@pytest.mark.parametrize(
    "command",
    [
        "git commit -m x",
        "cd . && git push",
        "git -C . commit -m x",
        "git -c user.name=x push origin HEAD:main",
        "git  push",
        "/usr/bin/git push",
        "env git push",
        "env -u GIT_DIR FOO=1 git push",
        "command git merge main",
        "git update-ref refs/heads/main HEAD",
        "git branch -f main HEAD",
        "git branch -D main",
        "git cherry-pick abc",
        "git revert abc",
        "git am 0001.patch",
        "git pull",
        "git tag v1",
        "git send-pack origin HEAD:main",
        "bash -c 'git push origin HEAD'",
        "(git push)",
        "echo $(git --no-pager commit -m x)",
    ],
)
def test_a_history_verb_is_denied_wherever_it_stands(command: str) -> None:
    assert _denied(command)


@pytest.mark.parametrize(
    "command",
    [
        "git status",
        "git -C . status --short",
        "git log --grep commit",
        "git diff HEAD -- push.py",
        "git branch",
        "git branch --list -a",
        "git tag",
        "git tag -l 'v*'",
        "git show HEAD:merge.txt",
        "pytest -q tests/test_commit.py",
        "ls",
    ],
)
def test_reading_git_and_other_commands_are_not_denied(command: str) -> None:
    assert not _denied(command)


def test_the_git_rules_hold_for_shell_commands_only() -> None:
    rule = workers.deny_rules()[0]

    assert not rule.matches("file_write", {"path": "git commit", "content": "git commit"})
    assert (rule.behavior, rule.source, rule.raw) == ("deny", "worker", "shell_exec(git commit)")


def test_a_ref_the_turn_moved_is_measured(repo: Path, harness: Harness, task: str) -> None:
    def moves_refs(_session: FakeSession, _prompt: str) -> str:
        Path("new.txt").write_text("fresh\n")
        run_git(Path.cwd(), "branch", "stolen")
        run_git(Path.cwd(), "tag", "v9")
        return "I only added new.txt"

    harness.script = moves_refs

    assert worker_cli("run", "--task-file", task, "--id", "t1") == 0

    report = _report(repo, "t1")
    assert report["refs_changed"] == ["refs/heads/stolen", "refs/tags/v9"]
    assert "refs_changed" in report["issues"]
    assert (report["commits_ahead"], report["modified_files"]) == (0, ["new.txt"])


def test_a_turn_that_moves_no_ref_reports_none(
    repo: Path, harness: Harness, task: str, linked: Path
) -> None:
    (repo / "a.txt").write_text("one\nthe caller's edit, snapshotted as the base\n")
    harness.script = _adds_new

    assert worker_cli("run", "--task-file", task, "--id", "managed") == 0
    assert worker_cli("run", "--task-file", task, "--id", "mine", "--worktree", str(linked)) == 0

    for task_id in ("managed", "mine"):
        report = _report(repo, task_id)
        assert (report["refs_changed"], report["issues"]) == ([], [])
    assert _report(repo, "mine")["worktree"]["base_commit"] == head(linked)


def test_refs_changed_leaves_out_the_own_branch_and_sibling_worktrees() -> None:
    before = {"refs/heads/main": "a", "refs/heads/r4/w-me": "a", "refs/heads/r4/w-old": "a"}
    after = {
        "refs/heads/main": "b",
        "refs/heads/r4/w-me": "c",
        "refs/heads/r4/w-old": "d",
        "refs/heads/r4/w-sibling": "a",
        "refs/r4/snap/w-sibling": "e",
        "refs/remotes/origin/main": "a",
    }

    moved = workers.refs_changed(before, after, "r4/w-me")

    # A sibling's branch and snapshot appearing is not this worker's doing;
    # an existing ref that moved, or a new one elsewhere, is reported.
    assert moved == ["refs/heads/main", "refs/heads/r4/w-old", "refs/remotes/origin/main"]
    assert workers.refs_changed(before, before, "") == []
