"""Handoff, watch, tell, stop and continue of ``r4 worker`` (ADR-134).

As in ``test_worker_command.py`` the session is a stub; git, the record, the
inbox and the turn's thread are real.
"""

from __future__ import annotations

import json
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Callable

import jsonschema
import pytest
from git_hermetic import run_git
from worker_fakes import FakeSession, Harness, head, make_repo, worker_cli

from r4 import workers

_REPORT_SCHEMA = Path(__file__).parents[2] / "contracts" / "worker" / "v1" / "report.schema.json"
_PARTIAL = '```handoff\n{"state": "partial", "remaining": ["add the test"]}\n```'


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


def _report(repo: Path, task_id: str) -> dict[str, Any]:
    report = json.loads((workers.record_dir(repo, task_id) / "report.json").read_text())
    jsonschema.validate(report, json.loads(_REPORT_SCHEMA.read_text()))
    return report


def _until(ready: Callable[[], Any], what: str) -> Any:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        found = ready()
        if found:
            return found
        time.sleep(0.01)
    raise AssertionError(f"not within 10 s: {what}")


def _editing(answer: str) -> Callable[[FakeSession, str], str]:
    """A turn that read a file, changed it and answered ``answer``."""

    def turn(session: FakeSession, prompt: str) -> str:
        Path("a.txt").write_text(Path("a.txt").read_text() + "more\n")
        call = {"id": "c1", "type": "function", "function": {"name": "file_read"}}
        session.agent.round_messages = [
            {"role": "system", "content": "the system prompt"},
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": None, "tool_calls": [call]},
            {"role": "tool", "tool_call_id": "c1", "content": "one"},
        ]
        return answer

    return turn


def test_the_prompt_states_the_time_limit(repo: Path, harness: Harness, task: str) -> None:
    worker_cli("run", "--task-file", task, "--id", "t1", "--timeout", "5400")

    assert "about 90 minutes" in harness.session.prompts[0]


def test_work_the_worker_says_remains_is_exhausted_and_not_checked(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _editing(f"Half of it is in.\n\n{_PARTIAL}")

    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true")

    report = _report(repo, "t1")
    assert (code, report["status"]) == (1, "exhausted")
    assert report["claimed"]["summary"] == "Half of it is in."
    assert report["claimed"]["handoff"]["remaining"] == ["add the test"]
    assert [check["ran"] for check in report["validation"]] == [False]
    assert "remaining: add the test" in capsys.readouterr().out


def test_the_prompt_names_the_helpers_and_switches_no_skill_on(
    repo: Path, harness: Harness, task: str
) -> None:
    """ADR-127 T-5. The rules are part of every task: a keyword in them would
    load that skill's text into every worker turn."""
    from r4.companion.skills import SkillRegistry

    worker_cli("run", "--task-file", task, "--id", "t1")

    prompt = harness.session.prompts[0]
    assert "`explore`" in prompt and "`review`" in prompt and "async_agent_spawn" in prompt
    helpers = next(part for part in workers.RULES.split("\n\n") if part.startswith("Helpers:"))
    assert SkillRegistry().auto_activate(helpers) == []


def test_a_helper_left_running_is_stopped_before_the_tree_is_measured(
    repo: Path, harness: Harness, task: str
) -> None:
    from r4.companion.async_agents import AsyncAgentPool

    stopped: list[bool] = []

    def helper(record: Any) -> str:
        _until(record.cancel.is_set, "the helper's cancel")
        stopped.append(True)
        return "cut off"

    def turn(session: FakeSession, _prompt: str) -> str:
        pool = session.agent._async_pool = AsyncAgentPool()
        cancel = session._turn_cancel
        pool.spawn("look", helper, before_start=lambda r: cancel.register_close(r.cancel.request))
        return "done"

    harness.script = turn
    measured = workers.measure_safely
    seen: list[list[bool]] = []

    def measure(path: str, base: str) -> dict[str, Any]:
        seen.append(list(stopped))
        return measured(path, base)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(workers, "measure_safely", measure)
        worker_cli("run", "--task-file", task, "--id", "t1")

    assert seen[0] == [True]
    assert _report(repo, "t1")["status"] == "completed"


def test_a_helper_that_does_not_stop_voids_the_measurement(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It may still write: nothing is measured, checked or removed, and the
    process ends without waiting for it."""
    from r4.companion.async_agents import AsyncAgentPool

    monkeypatch.setattr(workers, "HELPER_STOP_SEC", 0.1)
    release = threading.Event()

    def turn(session: FakeSession, _prompt: str) -> str:
        pool = session.agent._async_pool = AsyncAgentPool()
        pool.spawn("look", lambda _record: "late" if release.wait(20) else "")
        return "done"

    harness.script = turn
    code = worker_cli("run", "--task-file", task, "--id", "t1", "--validate", "true")
    release.set()

    report = _report(repo, "t1")
    assert "helper" in report["measure_error"] and "measure_failed" in report["issues"]
    assert [check["ran"] for check in report["validation"]] == [False]
    assert Path(report["worktree"]["path"]).is_dir()
    assert (code, harness.hard_exits) == (workers.EXIT_ERROR, [workers.EXIT_ERROR])


class _Running:
    """``r4 worker run`` on a thread, its turn waiting for a message."""

    def __init__(self, harness: Harness, task: str, until_cancelled: bool = False) -> None:
        self.heard: list[str] = []
        self.code: list[int] = []
        self._until_cancelled = until_cancelled
        harness.script = self._turn
        argv = ("run", "--task-file", task, "--id", "t1", "--timeout", "60")
        self._thread = threading.Thread(target=lambda: self.code.append(worker_cli(*argv)))
        self._thread.start()

    def _turn(self, session: FakeSession, _prompt: str) -> str:
        session.tool("file_read")
        if self._until_cancelled:
            _until(session._turn_cancel.is_set, "the cancel")
            return "cut off"
        self.heard += _until(session.agent.turn_control.notes, "a message")
        return "heard it"

    def end(self) -> int:
        self._thread.join(15)
        assert not self._thread.is_alive()
        return self.code[0]


def _started(repo: Path) -> Path:
    log = workers.record_dir(repo, "t1") / "activity.log"
    _until(lambda: log.is_file() and log.read_text(), "the turn to start")
    return log


def test_tell_reaches_the_running_turn_and_is_in_the_report(
    repo: Path, harness: Harness, task: str
) -> None:
    running = _Running(harness, task)
    _started(repo)

    assert worker_cli("tell", "t1", "use the helper in x.py") == 0

    assert running.end() == 0
    assert running.heard == ["[message from the orchestrator] use the helper in x.py"]
    sent = [(row["kind"], row["text"], row["delivered"]) for row in _report(repo, "t1")["messages"]]
    assert sent == [("tell", "use the helper in x.py", True)]


def test_report_of_a_running_task_says_how_far_it_is(
    repo: Path, harness: Harness, task: str
) -> None:
    running = _Running(harness, task)
    _started(repo)

    now = workers.current_report(repo, "t1")
    worker_cli("tell", "t1", "go on")
    running.end()

    assert now["status"] == "running"
    assert now["progress"]["timeout_sec"] == 60
    assert "file_read" in now["progress"]["last"][0]


def test_stop_ends_the_turn_as_stopped(repo: Path, harness: Harness, task: str) -> None:
    running = _Running(harness, task)
    _started(repo)

    assert worker_cli("stop", "t1", "--reason", "the task changed") == 0

    assert running.end() == 1
    assert "the task changed" in running.heard[0]
    report = _report(repo, "t1")
    assert report["status"] == "stopped"
    assert "stopped" in report["issues"]


def test_stop_now_cancels_the_turn(repo: Path, harness: Harness, task: str) -> None:
    running = _Running(harness, task, until_cancelled=True)
    _started(repo)

    assert worker_cli("stop", "t1", "--now") == 0

    assert (running.end(), _report(repo, "t1")["status"]) == (1, "stopped")


def test_watch_follows_a_task_to_its_report_and_exits_as_it_did(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    running = _Running(harness, task)
    _started(repo)
    codes: list[int] = []
    watching = threading.Thread(target=lambda: codes.append(worker_cli("watch", "t1")))
    watching.start()

    worker_cli("stop", "t1")
    running.end()
    watching.join(10)

    assert codes == [1]
    assert "file_read" in capsys.readouterr().err


@pytest.mark.parametrize("argv", [("tell", "t1", "hello"), ("stop", "t1")])
def test_a_task_that_ended_takes_no_message(
    repo: Path, harness: Harness, task: str, argv: tuple[str, ...]
) -> None:
    worker_cli("run", "--task-file", task, "--id", "t1")

    assert worker_cli(*argv) == 2
    assert not (workers.record_dir(repo, "t1") / workers.INBOX_FILE).exists()


def test_continue_starts_from_what_the_first_task_read_in_its_worktree(
    repo: Path, harness: Harness, task: str, tmp_path: Path
) -> None:
    base = head(repo)
    harness.script = _editing("first answer")
    worker_cli("run", "--task-file", task, "--id", "t1")
    review = tmp_path / "review.md"
    review.write_text("The reviewer wants a test.\n")
    harness.script = _editing("second answer")

    code = worker_cli("run", "--continue", "t1", "--task-file", str(review), "--id", "t2")

    prior = harness.session.agent.prior_rounds
    assert [m["role"] for m in prior] == ["user", "assistant", "tool", "assistant"]
    assert prior[-1]["content"] == "first answer"
    assert harness.session.prompts[0].startswith(workers.CONTINUED)
    first, second = _report(repo, "t1"), _report(repo, "t2")
    assert (code, second["continues"]) == (0, "t1")
    assert second["worktree"]["path"] == first["worktree"]["path"]
    assert second["worktree"]["base_commit"] == first["worktree"]["base_commit"] == base
    # The whole change is measured, the first task's part included.
    assert second["diff_stat"]["insertions"] == 2


def test_a_turn_cut_off_in_a_tool_call_can_be_continued(
    repo: Path, harness: Harness, task: str
) -> None:
    def dies(session: FakeSession, prompt: str) -> str:
        _editing("")(session, prompt)
        session.agent.round_messages.pop()  # the call never got its result
        raise RuntimeError("the endpoint went away")

    harness.script = dies
    worker_cli("run", "--task-file", task, "--id", "t1")

    messages = workers.read_conversation(repo, "t1")

    assert [m["role"] for m in messages] == ["user", "assistant", "tool", "assistant"]
    assert messages[2]["tool_call_id"] == "c1"


@pytest.mark.parametrize(
    ("extra", "code"),
    [(("--continue", "nobody"), "unknown"), (("--continue", "t1"), "no_conversation")],
)
def test_continue_refuses_what_it_cannot_start_from(
    repo: Path,
    harness: Harness,
    task: str,
    capsys: pytest.CaptureFixture[str],
    extra: tuple[str, ...],
    code: str,
) -> None:
    worker_cli("run", "--task-file", task, "--id", "t1")  # the stub left no messages

    assert worker_cli("run", *extra, "--task-file", task, "--id", "t2") == 2
    assert f"({code})" in capsys.readouterr().err
    assert not workers.record_dir(repo, "t2").exists()


def test_continue_refuses_a_task_that_is_still_running(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    running = _Running(harness, task)
    _started(repo)

    refused = worker_cli("run", "--continue", "t1", "--task-file", task, "--id", "t2")
    worker_cli("tell", "t1", "go on")
    running.end()

    assert refused == 2
    assert "(running)" in capsys.readouterr().err


def _run(task: str, task_id: str, *extra: str) -> int:
    return worker_cli("run", "--task-file", task, "--id", task_id, *extra)


def _pretend_running(repo: Path, task_id: str, continues: str) -> None:
    """A record of a live process that continues ``continues``."""
    task = {**workers.load_task(repo, continues), "task_id": task_id, "continues": continues}
    workers.create_record(repo, task, "x")


@pytest.mark.parametrize("wanted", ["t1", "t2"])
def test_continue_refuses_a_worktree_in_use_through_a_chain(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str], wanted: str
) -> None:
    harness.script = _editing("ok")
    _run(task, "t1")
    _run(task, "t2", "--continue", "t1")
    _pretend_running(repo, "t3", "t2")

    assert _run(task, "t4", "--continue", wanted) == 2
    assert "task t3 is still running" in capsys.readouterr().err


def test_a_continued_task_does_not_answer_for_the_callers_commit(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _editing("ok")
    _run(task, "t1")
    tree = Path(_report(repo, "t1")["worktree"]["path"])
    run_git(tree, "commit", "-q", "-a", "-m", "the caller's commit")

    _run(task, "t2", "--continue", "t1")

    report = _report(repo, "t2")
    assert (report["commits_ahead"], report["issues"]) == (0, [])
    assert report["diff_stat"]["insertions"] == 2


def test_a_commit_the_first_worker_made_stays_the_workers(
    repo: Path, harness: Harness, task: str
) -> None:
    def commits(session: FakeSession, prompt: str) -> str:
        _editing("")(session, prompt)
        run_git(Path.cwd(), "commit", "-q", "-a", "-m", "the worker's commit")
        return "ok"

    harness.script = commits
    _run(task, "t1")
    harness.script = _editing("ok")
    _run(task, "t2", "--continue", "t1")

    assert "worker_committed" in _report(repo, "t2")["issues"]


def _reading(session: FakeSession, prompt: str) -> str:
    session.agent.round_messages = [{"role": "user", "content": prompt}]
    return "read only"


def test_a_worktree_removed_because_nothing_changed_is_made_again(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _reading
    _run(task, "t1")
    first = _report(repo, "t1")["worktree"]
    harness.script = _editing("ok")

    assert _run(task, "t2", "--continue", "t1") == 0

    second = _report(repo, "t2")["worktree"]
    assert first["removed"] is True
    assert (second["path"], second["base_commit"]) == (first["path"], first["base_commit"])


def test_continue_refuses_a_worktree_that_is_gone(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _editing("ok")
    _run(task, "t1")
    tree = _report(repo, "t1")["worktree"]["path"]
    run_git(repo, "worktree", "remove", "--force", tree)

    assert _run(task, "t2", "--continue", "t1") == 2
    assert "(worktree_gone)" in capsys.readouterr().err


def test_continue_works_in_given_work_trees(
    repo: Path, harness: Harness, task: str, tmp_path: Path
) -> None:
    trees = [str(tmp_path / name) for name in ("one", "two")]
    for tree in trees:
        run_git(repo, "worktree", "add", "-q", "--detach", tree)
    harness.script = _editing("ok")

    codes = [
        _run(task, "t1", "--worktree", trees[0]),
        _run(task, "t2", "--continue", "t1"),
        _run(task, "t3", "--continue", "t2", "--worktree", trees[1]),
    ]

    used = [_report(repo, name)["worktree"]["path"] for name in ("t1", "t2", "t3")]
    assert codes == [0, 0, 0]
    assert used == [trees[0], trees[0], trees[1]]


def test_continue_and_base_exclude_each_other(repo: Path, harness: Harness, task: str) -> None:
    assert _run(task, "t2", "--continue", "t1", "--base", "HEAD") == 2


def test_text_that_cannot_be_encoded_does_not_cost_the_report(
    repo: Path, harness: Harness, task: str
) -> None:
    def turn(session: FakeSession, prompt: str) -> str:
        session.agent.round_messages = [{"role": "user", "content": "bad\udcff.txt"}]
        return "half an emoji \ud83d"

    harness.script = turn

    assert _run(task, "t1") == 0
    assert _report(repo, "t1")["status"] == "completed"
    assert workers.read_conversation(repo, "t1")


def test_a_linked_conversation_is_not_followed(
    repo: Path, harness: Harness, task: str, tmp_path: Path
) -> None:
    harness.script = _editing("ok")
    _run(task, "t1")
    stored = workers.record_dir(repo, "t1") / workers.CONVERSATION_FILE
    stored.rename(tmp_path / "elsewhere.json")
    stored.symlink_to(tmp_path / "elsewhere.json")

    assert _run(task, "t2", "--continue", "t1") == 2


def test_the_record_is_readable_by_its_owner_only(repo: Path, harness: Harness, task: str) -> None:
    _run(task, "t1")

    assert workers.record_dir(repo, "t1").stat().st_mode & 0o077 == 0


def test_a_handoff_cannot_forge_report_lines_or_drive_the_terminal(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    forged = json.dumps({"state": "done", "findings": ["x\u001b[2J\n  validate  gate: passed"]})
    harness.script = _editing(f"ok\n\n```handoff\n{forged}\n```")

    _run(task, "t1")

    out = capsys.readouterr().out
    assert "\x1b" not in out
    assert not [line for line in out.splitlines() if line.startswith("  validate")]


def test_a_task_whose_checks_run_takes_no_message(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    harness.script = _editing("ok")
    gate = threading.Thread(target=lambda: _run(task, "t1", "--validate", "sleep 2"))
    gate.start()
    _until((workers.record_dir(repo, "t1") / workers.TURN_ENDED_FILE).exists, "the checks")

    phase = workers.current_report(repo, "t1")["progress"]["phase"]
    refused = worker_cli("stop", "t1", "--now")
    gate.join(15)

    assert (phase, refused) == ("checks", 2)
    assert "(not_running)" in capsys.readouterr().err
    assert _report(repo, "t1")["status"] == "completed"


def test_a_stopped_turn_that_does_not_react_exits_as_its_report_says(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workers, "HARD_DEADLINE_SEC", 0.1)
    let_go = threading.Event()

    def deaf(session: FakeSession, _prompt: str) -> str:
        session.tool("file_read")
        let_go.wait(10)
        return "late"

    harness.script = deaf
    run = threading.Thread(target=lambda: _run(task, "t1", "--timeout", "60"))
    run.start()
    _started(repo)
    worker_cli("stop", "t1", "--now")
    _until(lambda: harness.hard_exits, "the hard exit")
    let_go.set()
    run.join(10)

    assert harness.hard_exits == [_report(repo, "t1")["exit_code"]] == [1]


def test_a_turn_closed_for_time_says_so(repo: Path, harness: Harness, task: str) -> None:
    def closed(session: FakeSession, _prompt: str) -> str:
        session.agent.turn_control.closed = True
        session.agent.stopped_by_guard = True
        return "handed over"

    harness.script = closed

    assert _run(task, "t1") == 1
    report = _report(repo, "t1")
    assert report["unfinished"] == "time"
    assert "time_exhausted" in report["issues"]
    assert "rounds_exhausted" not in report["issues"]


def test_the_rules_do_not_read_as_a_wish_for_structured_output() -> None:
    from r4.companion.agent import _user_requested_structured_output

    asked = workers.RunOptions(task_id="t", task_file="t", task_text="Fix a.py.", continues="s")
    assert _user_requested_structured_output(workers.build_prompt(asked)) is False


def _committing(session: FakeSession, prompt: str) -> str:
    _editing("")(session, prompt)
    run_git(Path.cwd(), "commit", "-q", "-a", "-m", "the worker's commit")
    return "ok"


def test_a_commit_in_another_tree_is_not_counted(
    repo: Path, harness: Harness, task: str, tmp_path: Path
) -> None:
    trees = [str(tmp_path / name) for name in ("one", "two")]
    for tree in trees:
        run_git(repo, "worktree", "add", "-q", "--detach", tree)
    harness.script = _committing
    _run(task, "t1", "--worktree", trees[0])
    harness.script = _editing("ok")
    _run(task, "t2", "--continue", "t1", "--worktree", trees[1])

    report = _report(repo, "t2")
    assert (_report(repo, "t1")["commits_ahead"], report["commits_ahead"]) == (1, 0)
    assert report["issues"] == []


def test_a_worktree_made_again_starts_from_its_first_base(
    repo: Path, harness: Harness, task: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4 import worktrees

    outer, _warning = worktrees.create(repo, "sess")
    monkeypatch.chdir(outer.path)
    harness.script = _reading
    _run(task, "t1")
    (Path(outer.path) / "later.txt").write_text("the caller's\n")
    harness.script = _editing("ok")

    assert _run(task, "t2", "--continue", "t1") == 0
    assert _report(repo, "t2")["modified_files"] == ["a.txt"]


def test_text_that_cannot_be_encoded_does_not_cost_the_json_report(
    repo: Path, harness: Harness, task: str, capsysbinary: pytest.CaptureFixture[bytes]
) -> None:
    harness.script = lambda _session, _prompt: "half an emoji \ud83d"

    assert _run(task, "t1", "--json") == 0
    assert json.loads(capsysbinary.readouterr().out)["claimed"]["summary"] == "half an emoji ?"


def test_continue_does_not_need_the_record_of_the_first_task(
    repo: Path, harness: Harness, task: str
) -> None:
    harness.script = _editing("ok")
    _run(task, "t1")
    _run(task, "t2", "--continue", "t1")
    shutil.rmtree(workers.record_dir(repo, "t1"))

    assert _run(task, "t3", "--continue", "t2") == 0


def test_continue_refuses_a_worktree_whose_base_is_gone(
    repo: Path, harness: Harness, task: str, capsys: pytest.CaptureFixture[str]
) -> None:
    (repo / "a.txt").write_text("not committed\n")
    harness.script = _reading
    _run(task, "t1")
    run_git(repo, "gc", "-q", "--prune=now")

    assert _run(task, "t2", "--continue", "t1") == 2
    assert "(worktree_gone)" in capsys.readouterr().err
    assert not workers.record_dir(repo, "t2").exists()
