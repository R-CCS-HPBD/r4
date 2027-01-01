"""ADR-108 D-5 (S-W3c): a level's proposed knowledge moves with its branch.

A real git repository and a fake platform with the server's answers. Every
request goes through the real ``HTTPCore``, so its headers are r4's own.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from git_hermetic import git_init, run_git

from r4 import level_knowledge as lk
from r4 import scopes, worktrees
from r4._http import HTTPCore
from r4.actor import COMPANION_SHELL_ENV, acting_as_agent
from r4.companion import session_worktree as sw
from r4.companion.ui.worktree_bridge import WorktreeBridgeMixin
from r4.companion.worktree_tools import _exit as agent_exit
from r4.errors import APIError, R4ConnectionError
from r4.runtime import LocalRuntime, LoopSpec

SERVER = "https://platform.example"
CONFLICT = json.dumps({"detail": {"error": "open_beneath", "beneath": ["L/loop-1"]}})


class Platform:
    """``/gw/scopes`` as UMRS answers; ``fail`` is raised by merge and discard."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], dict[str, str]]] = []
        self.projects: list[Any] = []
        self.fail: Exception | None = None
        self.answer: dict[str, Any] = {"changed": {"artifacts": 1, "nodes": 2}, "pending_jobs": 0}

    def client(self, project_id: Any = None) -> Any:
        self.projects.append(project_id)
        config = SimpleNamespace(
            api_key="k",
            timeout=1,
            verify_ssl=False,
            project_id=project_id,
            umrs_username=None,
            bound_source="x",
            gateway_url=SERVER,
        )
        core = HTTPCore(config)

        def post(path: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
            self.calls.append((path, dict(json or {}), core.build_headers()))
            if path == "/gw/scopes":
                return {"token": f"tok:{json['path']}", "scope": {"grants": []}}
            if self.fail is not None:
                raise self.fail
            return dict(self.answer)

        return SimpleNamespace(_api_prefix="/gw", config=config, post=post)

    def decided(self) -> list[tuple[str, dict[str, Any]]]:
        return [(path, body) for path, body, _headers in self.calls if path != "/gw/scopes"]


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch) -> Platform:
    fake = Platform()
    monkeypatch.setattr("r4.client.Client", fake.client)
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    return fake


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    git_init(root)
    (root / "a.txt").write_text("one\n")
    run_git(root, "add", "a.txt")
    run_git(root, "commit", "-q", "-m", "init")
    monkeypatch.chdir(root)
    return root


def _level(path: str, project: str = "proj") -> str:
    """A loop is started in the worktree at ``path``; the worktree's scope."""
    scope = worktrees.knowledge_scope(path)
    worktrees.record_level(path, f"{scope}/loop-1", project, SERVER)
    return scope


def _work(name: str, text: str = "two\n", *, level: bool = True) -> worktrees.Worktree:
    """A worktree with one commit in which (``level``) a loop was started."""
    made, _ = worktrees.create(os.getcwd(), name)
    path = Path(made.path)
    (path / "a.txt").write_text(text)
    run_git(path, "commit", "-q", "-am", f"work in {name}")
    if level:
        _level(made.path)
    found = worktrees.find(os.getcwd(), name)
    assert found is not None
    return found


def _r4(*argv: str) -> int:
    from argparse import ArgumentParser

    from r4._cli.knowledge import KnowledgeCommand
    from r4._cli.worktree import WorktreeCommand

    handler = WorktreeCommand() if argv[0] == "worktree" else KnowledgeCommand()
    parser = ArgumentParser()
    handler.register(parser.add_subparsers(dest="cmd"))
    return int(handler.handle(parser.parse_args(list(argv))))


def _at_a_terminal(monkeypatch: pytest.MonkeyPatch, answer: str) -> list[str]:
    asked: list[str] = []
    monkeypatch.setattr("r4._cli.knowledge_levels.person_is_there", lambda: True)
    monkeypatch.setattr("builtins.input", lambda prompt="": asked.append(prompt) or answer)
    return asked


# ── a level started in a worktree belongs to its branch ────────────────────


def test_a_loop_started_in_a_worktree_opens_beneath_its_scope(
    repo: Path, platform: Platform, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made, _ = worktrees.create(repo, "feat")
    monkeypatch.chdir(made.path)
    level_scopes = scopes.LevelScopes(platform.client("proj"))
    runtime = LocalRuntime(db_path=tmp_path / "l.db", scopes=level_scopes)
    state = runtime.start_loop(LoopSpec(project_id="proj", research_goal="g", max_iterations=1))
    monkeypatch.chdir(repo)
    row = worktrees.find(repo, "feat")
    assert row is not None and row.projects == [["proj", SERVER]]
    assert row.scope.startswith("wt-") and row.scope.endswith("-feat")
    assert state.metadata["scope"]["path"] == f"{row.scope}/loop-{state.loop_id}"


def test_a_nested_worktree_marks_the_one_it_was_made_from(repo: Path) -> None:
    parent, _ = worktrees.create(repo, "parent")
    child, _ = worktrees.create(parent.path, "child")
    scope = _level(child.path)
    assert _level(child.path) == scope  # stable
    rows = {w.id: w for w in worktrees.list_worktrees(repo)}
    assert scope == rows["child"].scope
    assert scope.rpartition("/")[0] == rows["parent"].scope
    assert rows["parent"].projects == [["proj", SERVER]]
    assert worktrees.knowledge_scope(repo) == ""


def test_a_worktree_with_knowledge_is_not_cleaned_away(repo: Path) -> None:
    made, _ = worktrees.create(repo, "quiet")
    _level(made.path)
    assert worktrees.clean(repo) == []
    with pytest.raises(worktrees.WorkspaceError, match="r4 worktree merge quiet"):
        worktrees.remove(repo, "quiet")


# ── merge ──────────────────────────────────────────────────────────────────


def test_merge_moves_the_branch_then_the_knowledge(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    wt = _work("feat")
    assert _r4("worktree", "merge", "feat") == 0
    assert (repo / "a.txt").read_text() == "two\n"
    assert platform.decided() == [
        ("/gw/scopes/merge", {"token": f"tok:{wt.scope}", "include_beneath": False})
    ]
    assert platform.projects == ["proj"]
    out = capsys.readouterr().out
    assert "✓ r4/feat merged into" in out
    assert f"✓ knowledge: moved 3 proposed item(s) of {wt.scope} to the project" in out


def test_the_call_is_the_persons_own(repo: Path, platform: Platform) -> None:
    _work("feat")
    with scopes.acting_in_scope("some-level"):
        lk.merge_worktree(repo, "feat")
    for _path, _body, headers in platform.calls:
        names = {name.lower() for name in headers}
        assert not names & {"x-r4-actor", "x-umrs-actor", "x-r4-scope", "x-umrs-scope"}


def test_a_conflict_leaves_the_knowledge_alone(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    _work("feat")
    (repo / "a.txt").write_text("other\n")
    run_git(repo, "commit", "-q", "-am", "other work")
    assert _r4("worktree", "merge", "feat") == 1
    assert platform.calls == []
    assert "conflicts in" in (err := capsys.readouterr().err) and "a.txt" in err
    run_git(repo, "checkout", "--ours", "a.txt")
    run_git(repo, "commit", "-q", "-am", "resolved")
    assert _r4("worktree", "merge", "feat") == 0  # the same command goes on
    assert "is already merged into" in capsys.readouterr().out
    assert len(platform.decided()) == 1


def test_git_refusals_say_why(repo: Path, platform: Platform) -> None:
    wt = _work("feat")
    (repo / "a.txt").write_text("not committed\n")
    with pytest.raises(worktrees.WorkspaceError, match="local changes .* a.txt"):
        lk.merge_worktree(repo, "feat")
    (Path(wt.path) / "a.txt").write_text("not committed there\n")
    with pytest.raises(worktrees.WorkspaceError, match="commit them there first"):
        lk.merge_worktree(repo, "feat")
    assert platform.calls == []


@pytest.mark.parametrize(
    ("failure", "said", "then"),
    [
        (R4ConnectionError("cannot reach it"), "cannot reach it", "to repeat"),
        (APIError("API error: 404", status_code=404), "too old", "after its update"),
        (APIError("no", status_code=403), "no", "to repeat"),
    ],
)
def test_a_failed_call_is_told_and_the_merge_stays(
    repo: Path,
    platform: Platform,
    capsys: pytest.CaptureFixture[str],
    failure: Exception,
    said: str,
    then: str,
) -> None:
    wt = _work("feat")
    platform.fail = failure
    assert _r4("worktree", "merge", "feat") == 0
    shown = capsys.readouterr()
    assert "✓ r4/feat merged into" in shown.out
    assert (repo / "a.txt").read_text() == "two\n"
    was = "may not have been" if isinstance(failure, R4ConnectionError) else "was not"
    assert f"{was} moved: " in shown.err and said in shown.err
    assert f"{then}: r4 knowledge merge {wt.scope} -p proj" in shown.err


def test_levels_beneath_are_named_and_offered(
    repo: Path,
    platform: Platform,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _work("feat")
    platform.fail = APIError("API error: 409", status_code=409, response_body=CONFLICT)
    assert _r4("worktree", "merge", "feat") == 0
    err = capsys.readouterr().err
    assert "L/loop-1" in err and "--include-beneath" in err and "decide about each" in err
    assert len(platform.decided()) == 1  # nobody there to ask
    asked = _at_a_terminal(monkeypatch, "y")
    _r4("worktree", "merge", "feat")
    assert asked == ["Move those too? [y/N] "]
    assert [body["include_beneath"] for _path, body in platform.decided()[1:]] == [False, True]


def test_pending_jobs_are_told_once(platform: Platform, capsys: pytest.CaptureFixture[str]) -> None:
    platform.answer = {"changed": {}, "pending_jobs": 2}
    assert _r4("knowledge", "merge", "s-1/loop-2", "-p", "proj", "--include-beneath") == 0
    out = capsys.readouterr().out
    assert "2 job(s)" in out and len(platform.decided()) == 1
    assert "r4 knowledge merge s-1/loop-2 -p proj --include-beneath" in out


# ── discard ────────────────────────────────────────────────────────────────


def test_discard_archives_with_a_reason_that_names_it(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    wt = _work("feat")
    assert _r4("worktree", "remove", "feat", "--discard") == 0
    why = "worktree feat (branch r4/feat) was discarded"
    assert platform.decided() == [
        ("/gw/scopes/discard", {"token": f"tok:{wt.scope}", "reason": why})
    ]
    assert worktrees.find(repo, "feat") is None
    assert f"archived 3 proposed item(s) of {wt.scope} (reason: {why})" in capsys.readouterr().out


def test_the_person_is_asked_why(
    repo: Path, platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    _work("feat")
    asked = _at_a_terminal(monkeypatch, "wrong catalyst")
    assert _r4("worktree", "remove", "feat", "--discard") == 0
    assert len(asked) == 1
    assert platform.decided()[0][1]["reason"] == "wrong catalyst"


def test_the_worktree_goes_when_the_server_does_not_answer(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    wt = _work("feat")
    platform.fail = R4ConnectionError("cannot reach it")
    assert _r4("worktree", "remove", "feat", "--discard", "--reason", "dead end") == 0
    assert worktrees.find(repo, "feat") is None
    shown = capsys.readouterr()
    assert "✓ removed worktree feat" in shown.out
    command = f"r4 knowledge discard {wt.scope} -p proj --reason 'dead end'"
    assert command in shown.err
    platform.fail = None  # later, without the worktree
    assert _r4("knowledge", "discard", wt.scope, "-p", "proj", "--reason", "dead end") == 0
    assert platform.decided()[-1][1]["token"] == f"tok:{wt.scope}"


def test_a_refused_removal_decides_nothing(repo: Path, platform: Platform) -> None:
    wt = _work("feat")
    worktrees.create(wt.path, "child")
    for name, discard in (("feat", True), ("feat", False), ("none", True)):
        with pytest.raises(worktrees.WorkspaceError):
            lk.remove_worktree(repo, name, discard=discard)
    assert platform.calls == []


def test_a_branch_merged_by_hand_keeps_its_knowledge(repo: Path, platform: Platform) -> None:
    _work("feat")
    run_git(repo, "merge", "-q", "r4/feat")
    lk.remove_worktree(repo, "feat", discard=True)
    assert [path for path, _body in platform.decided()] == ["/gw/scopes/merge"]


def test_without_a_level_nothing_is_sent_or_said(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    _work("one", level=False)
    _work("two", level=False)
    assert _r4("worktree", "merge", "one") == 0
    assert _r4("worktree", "remove", "two", "--discard") == 0
    shown = capsys.readouterr()
    assert platform.calls == [] and "knowledge" not in shown.out + shown.err


@pytest.mark.parametrize(
    ("given", "reason"), [("", "d"), ("  ", "d"), ("no", "d: no"), ("x" * 600, "x" * 500)]
)
def test_a_reason_fits_the_servers_limits(given: str, reason: str) -> None:
    assert lk.discard_reason(given, "d") == reason


# ── an agent never decides ─────────────────────────────────────────────────


@pytest.fixture
def controller(repo: Path):
    ctrl = sw.WorktreeController(owner="session:s", rebind=lambda: None)
    sw.set_current_controller(ctrl)
    yield ctrl
    ctrl.worktree = None  # no exit-time cleanup in the test process
    sw.set_current_controller(None)


def test_the_agents_discard_leaves_the_knowledge_to_a_person(
    controller: Any, platform: Platform
) -> None:
    wt = _work("feat")
    heard: list[dict[str, Any]] = []
    controller.add_listener(heard.append)
    controller.enter("feat")
    with acting_as_agent():  # as the agent's tool executor does
        reply = json.loads(agent_exit("remove", True))
    assert reply["removed"] and platform.calls == []
    assert "a person decides" in reply["message"]
    assert f"r4 knowledge discard {wt.scope}" in reply["message"]
    assert heard[-1]["message"] == reply["message"]  # the console shows it


def test_the_assistants_shell_neither_merges_nor_decides(
    repo: Path, platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    _work("feat")
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    assert _r4("worktree", "merge", "feat") == 1
    assert (repo / "a.txt").read_text() == "one\n"
    assert _r4("knowledge", "merge", "s-1", "-p", "proj") == 1
    assert _r4("knowledge", "discard", "s-1", "-p", "proj") == 1
    assert _r4("worktree", "remove", "feat", "--discard") == 0
    assert platform.calls == []


def test_the_consoles_discard_carries_the_reason(controller: Any, platform: Platform) -> None:
    _work("feat")
    controller.enter("feat")
    bridge = WorktreeBridgeMixin()
    bridge.session = SimpleNamespace(worktree=controller)  # type: ignore[attr-defined]
    left = bridge.worktree_exit({"action": "remove", "discard": True, "reason": "dead end"})
    assert left["removed"] and "✓ knowledge: archived 3" in left["message"]
    assert platform.decided()[0][1]["reason"] == "dead end"


# ── what counts as merged ──────────────────────────────────────────────────


def _main_moves(repo: Path) -> None:
    (repo / "b.txt").write_text("b\n")
    run_git(repo, "add", "b.txt")
    run_git(repo, "commit", "-q", "-m", "main moves")
    run_git(repo, "branch", "-f", "main-now")


def _routes(platform: Platform) -> list[str]:
    return [path.rpartition("/")[2] for path, _body in platform.decided()]


@pytest.mark.parametrize("update", [("merge", "-q"), ("rebase", "-q"), ("reset", "-q", "--hard")])
def test_a_branch_only_updated_from_main_is_discarded(
    repo: Path, platform: Platform, update: tuple[str, ...]
) -> None:
    made, _ = worktrees.create(repo, "feat")
    _level(made.path)
    _main_moves(repo)
    run_git(Path(made.path), *update, "main-now")
    assert lk.wants_reason(repo, "feat")
    assert _r4("worktree", "remove", "feat", "--discard") == 0
    assert _routes(platform) == ["discard"]


def test_a_rebased_branch_merged_by_hand_is_merged(repo: Path, platform: Platform) -> None:
    made, _ = worktrees.create(repo, "feat")
    _level(made.path)
    (Path(made.path) / "c.txt").write_text("c\n")
    run_git(Path(made.path), "add", "c.txt")
    run_git(Path(made.path), "commit", "-q", "-m", "own work")
    _main_moves(repo)
    run_git(Path(made.path), "rebase", "-q", "main-now")
    run_git(repo, "merge", "-q", "r4/feat")
    lk.remove_worktree(repo, "feat", discard=True)
    assert _routes(platform) == ["merge"]


def test_a_reason_always_discards(repo: Path, platform: Platform) -> None:
    _work("feat")
    run_git(repo, "merge", "-q", "r4/feat")
    assert _r4("worktree", "remove", "feat", "--discard", "--reason", "all wrong") == 0
    assert _routes(platform) == ["discard"]


def test_a_recorded_merge_counts_on_any_branch_until_undone(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    run_git(repo, "branch", "other")
    _work("feat")
    _work_beside("undone")
    platform.fail = R4ConnectionError("down")
    assert _r4("worktree", "merge", "feat") == 0
    assert _r4("worktree", "merge", "undone") == 0
    platform.fail = None
    platform.calls.clear()
    run_git(repo, "reset", "-q", "--hard", "HEAD^")  # the second merge
    run_git(repo, "checkout", "-q", "other")
    lk.remove_worktree(repo, "feat", discard=True)
    lk.remove_worktree(repo, "undone", discard=True)
    assert _routes(platform) == ["merge", "discard"]


def _work_beside(name: str) -> None:
    """A worktree whose commit touches a file of its own."""
    made, _ = worktrees.create(os.getcwd(), name)
    (Path(made.path) / f"{name}.txt").write_text("x\n")
    run_git(Path(made.path), "add", f"{name}.txt")
    run_git(Path(made.path), "commit", "-q", "-m", name)
    _level(made.path)


def test_a_stray_file_does_not_turn_a_merge_into_a_discard(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    wt = _work("feat")
    run_git(repo, "merge", "-q", "r4/feat")
    (Path(wt.path) / "junk").write_text("x")
    assert _r4("worktree", "remove", "feat", "--discard") == 0
    assert _routes(platform) == ["merge"]
    assert "r4/feat is merged, so its knowledge moves on" in capsys.readouterr().out


# ── the record of what a worktree holds ────────────────────────────────────


def test_levels_started_together_share_the_worktrees_scope(repo: Path) -> None:
    for turn in range(8):
        made, _ = worktrees.create(repo, f"w{turn}")
        gate = threading.Barrier(4)
        got: list[str] = []

        def start(number: int, path: str = made.path, gate: Any = gate, got: Any = got) -> None:
            gate.wait()
            got.append(_level(path, f"p{number}"))

        threads = [threading.Thread(target=start, args=(n,)) for n in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        row = worktrees.find(repo, f"w{turn}")
        assert row is not None and got == [row.scope] * 4
        assert [project for project, _server in row.projects] == ["p0", "p1", "p2", "p3"]


def test_a_refused_start_leaves_the_worktree_unchanged(
    repo: Path, platform: Platform, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made, _ = worktrees.create(repo, "feat")
    client = platform.client("proj")

    def refuse(*_a: Any, **_kw: Any) -> None:
        raise R4ConnectionError("down")

    client.post = refuse
    monkeypatch.chdir(made.path)
    runtime = LocalRuntime(db_path=tmp_path / "l.db", scopes=scopes.LevelScopes(client))
    with pytest.raises(scopes.LevelScopeError):
        runtime.start_loop(LoopSpec(project_id="proj", research_goal="g", max_iterations=1))
    monkeypatch.chdir(repo)
    assert worktrees.clean(repo) == ["feat"]


def test_a_level_that_cannot_be_recorded_does_not_start(
    repo: Path, platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    made, _ = worktrees.create(repo, "feat")
    monkeypatch.chdir(made.path)
    worktrees.knowledge_scope(made.path)

    def full(*_a: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(worktrees, "_save", full)
    with pytest.raises(scopes.LevelScopeError, match="disk full"):
        scopes.LevelScopes(platform.client("proj")).open_child("team", "r1", ["ingest"])


@pytest.mark.parametrize("repeated_alone", [False, True])
def test_a_worktree_can_go_once_its_knowledge_moved_on(
    repo: Path, platform: Platform, repeated_alone: bool
) -> None:
    made, _ = worktrees.create(repo, "feat")
    scope = _level(made.path)
    platform.answer["pending_jobs"] = 1
    assert _r4("worktree", "merge", "feat") == 0
    assert _r4("worktree", "remove", "feat") == 1  # a job may still add to it
    platform.answer["pending_jobs"] = 0
    repeat = ("knowledge", "merge", scope, "-p", "proj")
    assert _r4(*(repeat if repeated_alone else ("worktree", "merge", "feat"))) == 0
    row = worktrees.find(repo, "feat")
    assert row is not None and row.projects == [] and row.scope == scope
    assert _r4("worktree", "remove", "feat") == 0


# ── git and the server, one after the other ────────────────────────────────


def test_a_locked_worktree_is_refused_before_the_server_is_asked(
    repo: Path, platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    wt = _work("feat")
    run_git(repo, "worktree", "lock", "--reason", "on a disk", wt.path)
    assert _r4("worktree", "remove", "feat", "--discard", "--reason", "bad") == 1
    assert platform.calls == []
    assert f"git worktree unlock {wt.path}" in capsys.readouterr().err
    run_git(repo, "worktree", "unlock", wt.path)
    assert _r4("worktree", "remove", "feat", "--discard", "--reason", "bad") == 0


def test_a_removal_git_refuses_says_what_became_of_the_knowledge(
    repo: Path, platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    _work("feat")
    real = worktrees._git_quiet
    monkeypatch.setattr(
        worktrees, "_git_quiet", lambda cwd, *args: args[1] != "remove" and real(cwd, *args)
    )
    with pytest.raises(worktrees.WorkspaceError) as caught:
        lk.remove_worktree(repo, "feat", discard=True)
    assert "it is kept, but its knowledge was dealt with first:\n✓ knowledge: archived" in str(
        caught.value
    )


def test_the_merge_is_told_before_the_question_and_ctrl_c_is_a_no(
    repo: Path,
    platform: Platform,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    wt = _work("feat")
    platform.fail = APIError("API error: 409", status_code=409, response_body=CONFLICT)
    _at_a_terminal(monkeypatch, "")
    before: list[str] = []

    def interrupt(_prompt: str = "") -> str:
        before.append(capsys.readouterr().out)
        raise KeyboardInterrupt

    monkeypatch.setattr("builtins.input", interrupt)
    assert _r4("worktree", "merge", "feat") == 0
    assert "✓ r4/feat merged into" in before[0]
    shown = capsys.readouterr()
    assert "merged into" not in shown.out  # once
    assert f"r4 knowledge merge {wt.scope} -p proj --include-beneath" in shown.err


def test_another_server_is_named_and_not_asked(
    repo: Path,
    platform: Platform,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, _ = worktrees.create(repo, "feat")
    scope = worktrees.knowledge_scope(made.path)
    worktrees.record_level(made.path, f"{scope}/loop-1", "proj", "https://first.example")
    source = SimpleNamespace(name="first", url="https://first.example/")
    monkeypatch.setattr("r4.source.get_platform_sources", lambda: [source])
    assert _r4("worktree", "merge", "feat") == 0
    assert platform.calls == []
    err = capsys.readouterr().err
    assert f"it is on https://first.example, and r4 uses {SERVER} now" in err
    assert f"(r4 source use first): r4 knowledge merge {scope} -p proj" in err


def test_nothing_found_claims_no_success(
    platform: Platform, capsys: pytest.CaptureFixture[str]
) -> None:
    platform.answer = {"changed": {}, "pending_jobs": 0}
    assert _r4("knowledge", "discard", "s-1/mistyped", "-p", "proj") == 0
    out = capsys.readouterr().out
    assert f"no proposal found in s-1/mistyped on {SERVER}" in out and "✓" not in out


def test_a_slow_merge_is_not_cut_off(
    repo: Path, platform: Platform, monkeypatch: pytest.MonkeyPatch
) -> None:
    (repo / ".git" / "info" / "attributes").write_text("a.txt merge=slow\n")
    run_git(repo, "config", "merge.slow.driver", "sleep 0.5; cp %B %A")
    _work("feat")
    (repo / "a.txt").write_text("other\n")
    run_git(repo, "commit", "-q", "-am", "other work")
    limits: list[Any] = []
    real = worktrees.subprocess.run

    def run(args: list[str], **kwargs: Any) -> Any:
        if "merge" in args:
            limits.append(kwargs["timeout"])
            kwargs["timeout"] = kwargs["timeout"] and 0.1
        return real(args, **kwargs)

    monkeypatch.setattr(worktrees.subprocess, "run", run)
    assert _r4("worktree", "merge", "feat") == 0
    assert limits == [None] and (repo / "a.txt").read_text() == "two\n"
    assert not (repo / ".git" / "index.lock").exists()
