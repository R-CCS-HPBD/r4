"""The work-seat no-change watchdog, with a scripted worker boundary."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from tools.autodev import agents, carry, config, pipeline
from tools.autodev.github import GitHub
from tools.autodev.gitops import Git
from tools.autodev.shell import Result, Runner
from tools.autodev.tasks import Task

TASK_ID = "ad-7-1"
GIT_ENV = {
    "GIT_AUTHOR_NAME": "Autodev Test",
    "GIT_AUTHOR_EMAIL": "autodev@example.invalid",
    "GIT_COMMITTER_NAME": "Autodev Test",
    "GIT_COMMITTER_EMAIL": "autodev@example.invalid",
}


@pytest.fixture(autouse=True)
def git_environment(monkeypatch):
    for key, value in {
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_SYSTEM": "/dev/null",
        **GIT_ENV,
    }.items():
        monkeypatch.setenv(key, value)
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(key, raising=False)


def _git(runner: Runner, repo: Path, *args: str) -> str:
    done = runner.run(["git", *args], cwd=repo, timeout=20, env=GIT_ENV)
    assert done.ok, done.tail()
    return done.out.strip()


def _repository(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    runner = Runner()
    _git(runner, repo, "init", "-q", "-b", "main")
    (repo / "task.txt").write_text("before\n", encoding="utf-8")
    _git(runner, repo, "add", "task.txt")
    _git(runner, repo, "commit", "-q", "-m", "base")
    return repo


def _config(tmp_path: Path, grace: int) -> config.Config:
    return config.from_dict(
        {
            "checkout": str(tmp_path / "repo"),
            "state_dir": str(tmp_path / "state"),
            "queue": "owner/parent",
            "source": "test",
            "model": "fake",
            "trusted_authors": ["tester"],
            "repos": {"parent": {"slug": "owner/parent"}},
            "limits": {"no_change_grace_sec": grace, "worker_timeout_sec": 17},
            "cleanup": {"swap_watch_percent": 0},
        }
    )


def _report(status: str = "stopped", issues: list[str] | None = None) -> dict:
    return {
        "status": status,
        "issues": issues or [],
        "modified_files": [],
        "model": "fake",
        "seconds": 0,
        "tool_calls": 0,
        "usage": {},
        "diff_stat": {},
    }


class Worker(Runner):
    """Real git, but a worker that exits when its existing stop control arrives."""

    def __init__(
        self,
        report: dict,
        *,
        before: Callable[[Path], None] | None = None,
        after_stop: Callable[[Path], None] | None = None,
        wait_for_stop: bool = True,
        run_for: float = 0.0,
        stop_code: int = 0,
    ) -> None:
        self.real = Runner()
        self.report = report
        self.before = before
        self.after_stop = after_stop
        self.wait_for_stop = wait_for_stop
        self.run_for = run_for
        self.stop_code = stop_code
        self.stop_requested = threading.Event()
        self.stop_calls: list[tuple[list[str], Path]] = []
        self.run_kwargs: dict = {}
        self.worktree = Path()

    def run(self, argv, **kwargs):
        argv = list(argv)
        if argv[0] == "git":
            return self.real.run(argv, **kwargs)
        if argv[:3] == ["r4", "worker", "stop"]:
            return self._stop(argv, kwargs)
        assert argv[:3] == ["r4", "worker", "run"], argv
        return self._run(argv, kwargs)

    def _run(self, argv: list[str], kwargs: dict) -> Result:
        self.run_kwargs = kwargs
        self.worktree = Path(argv[argv.index("--worktree") + 1])
        if self.before:
            self.before(self.worktree)
        if self.wait_for_stop:
            assert self.stop_requested.wait(5), "the watchdog did not request stop"
        else:
            time.sleep(self.run_for)
        task_id = argv[argv.index("--id") + 1]
        record = kwargs["cwd"] / ".r4" / "workers" / task_id / "report.json"
        record.parent.mkdir(parents=True, exist_ok=True)
        record.write_text(json.dumps(self.report), encoding="utf-8")
        return Result(1 if self.report["status"] == "stopped" else 0)

    def _stop(self, argv: list[str], kwargs: dict) -> Result:
        self.stop_calls.append((argv, kwargs["cwd"]))
        if self.after_stop:
            self.after_stop(self.worktree)
        self.stop_requested.set()
        return Result(self.stop_code, "", "stop refused" if self.stop_code else "")


def _attempt(tmp_path: Path, runner: Worker, grace: int = 1) -> tuple[pipeline.Attempt, Git, str]:
    cfg = _config(tmp_path, grace)
    repo = tmp_path / "repo"
    git = Git(runner)
    base = git.rev(repo, "HEAD")
    worktree = tmp_path / "worktree"
    branch = "wave/autodev-7-a1-test"
    assert git.worktree_add(repo, worktree, branch, base)
    task = Task(7, "Change the task", "parent", "Change task.txt.", "", "tester", frozenset())
    job = pipeline.Job(task, cfg.repos["parent"], 1, branch)
    attempt = pipeline.Attempt(cfg, runner, git, GitHub(runner), agents.Seats(cfg, runner), job)
    attempt.worktree = worktree
    attempt.local_base = base
    return attempt, git, base


def _records_only(worktree: Path) -> None:
    record = worktree / ".r4" / "workers" / TASK_ID
    record.mkdir(parents=True)
    (record / "activity.log").write_text("still thinking\n", encoding="utf-8")
    (worktree / "autodev-review.json").write_text("{}\n", encoding="utf-8")


def test_unchanged_work_turn_is_stopped_and_returns_no_change(tmp_path):
    _repository(tmp_path)
    runner = Worker(_report(), before=_records_only)
    attempt, _, _ = _attempt(tmp_path, runner)

    outcome = attempt._work()

    assert (outcome.kind, outcome.code) == (pipeline.FAILED, "no_change")
    assert runner.stop_calls == [(["r4", "worker", "stop", TASK_ID, "--now"], attempt.repo_dir)]
    assert runner.run_kwargs["cwd"] == attempt.repo_dir
    assert runner.run_kwargs["timeout"] == 17 + agents._AFTER_TURN_SEC
    persisted = json.loads(
        (attempt.repo_dir / ".r4" / "workers" / TASK_ID / "report.json").read_text()
    )
    assert persisted["status"] == "stopped" and persisted["issues"] == []


@pytest.mark.parametrize("name", ["task.txt", "new.txt"])
def test_a_task_file_change_disarms_the_watchdog(tmp_path, name):
    _repository(tmp_path)

    def change(worktree: Path) -> None:
        (worktree / name).write_text("work in progress\n", encoding="utf-8")

    report = _report("completed")
    report["modified_files"] = [name]
    runner = Worker(report, before=change, wait_for_stop=False, run_for=1.3)
    attempt, _, _ = _attempt(tmp_path, runner)

    outcome = attempt._work()

    assert outcome is None
    assert runner.stop_calls == []
    assert attempt.report["status"] == "completed"


def test_restored_carry_checkpoint_is_not_an_unchanged_tree(tmp_path):
    _repository(tmp_path)
    runner = Worker(_report("completed"), wait_for_stop=False, run_for=1.3)
    attempt, git, base = _attempt(tmp_path, runner)
    (attempt.worktree / "task.txt").write_text("kept work\n", encoding="utf-8")
    assert attempt.carry.save(git, attempt.worktree, base, ("task.txt",), "stopped")
    _git(runner, attempt.worktree, "read-tree", base)
    (attempt.worktree / "task.txt").write_text("before\n", encoding="utf-8")
    _git(runner, attempt.worktree, "update-index", "--refresh")
    attempt.kept = attempt.carry.restore(git, attempt.worktree)
    assert attempt.kept == ("task.txt",)
    assert carry.tree_base(git, attempt.worktree) == base
    assert carry.work_files(git, attempt.worktree, base) == ["task.txt"]

    outcome = attempt._work()

    assert outcome is None
    assert runner.stop_calls == []


def test_zero_grace_disables_the_watchdog_and_keeps_the_hard_timeout(tmp_path):
    _repository(tmp_path)
    runner = Worker(_report(), wait_for_stop=False)
    attempt, _, _ = _attempt(tmp_path, runner, grace=0)

    outcome = attempt._work()

    assert (outcome.kind, outcome.code) == (pipeline.FAILED, "stopped")
    assert runner.stop_calls == []
    assert runner.run_kwargs["timeout"] == 17 + agents._AFTER_TURN_SEC


@pytest.mark.parametrize(
    ("issues", "late_change", "expected"),
    [([], True, "stopped"), (["work_remains"], False, "work_remains")],
    ids=["task-change-after-stop", "another-unfinished-issue"],
)
def test_a_watchdog_stop_with_work_or_another_issue_is_not_no_change(
    tmp_path, issues, late_change, expected
):
    _repository(tmp_path)

    def late(worktree: Path) -> None:
        if late_change:
            (worktree / "late.txt").write_text("arrived with the stop\n", encoding="utf-8")

    runner = Worker(_report(issues=issues), after_stop=late)
    attempt, _, _ = _attempt(tmp_path, runner)

    outcome = attempt._work()

    assert (outcome.kind, outcome.code) == (pipeline.FAILED, expected)
    assert len(runner.stop_calls) == 1


def test_a_failed_stop_request_keeps_the_existing_stopped_outcome(tmp_path):
    _repository(tmp_path)
    runner = Worker(_report(), stop_code=1)
    attempt, _, _ = _attempt(tmp_path, runner)

    outcome = attempt._work()

    assert (outcome.kind, outcome.code) == (pipeline.FAILED, "stopped")
    assert len(runner.stop_calls) == 1


def test_the_default_grace_leaves_room_for_a_long_first_read():
    # 2026-12-28: 900 s stopped turns that were still reading a large task.
    assert config.Limits().no_change_grace_sec >= 2400
