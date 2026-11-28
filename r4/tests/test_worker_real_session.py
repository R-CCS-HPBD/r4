"""``r4 worker run`` on a real ``CompanionSession`` (ADR-120 D-1, D-3).

The other worker tests use a session double. Here the session is the real
class (its worktree controller, ``rebind_workspace``, permission rules and
sandbox context), built on a client double; only ``send`` is scripted, so no
model and no network are involved.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from bridge_rpc_harness import FakeClient
from worker_fakes import Harness, make_repo, worker_cli


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = make_repo(tmp_path / "repo")
    monkeypatch.chdir(root)
    return root


@pytest.fixture
def real(monkeypatch: pytest.MonkeyPatch, repo: Path):
    """The harness, opening a real session whose ``send`` is ``seen``'s probe."""
    from r4.companion import session_worktree, user_hooks
    from r4.companion.sandbox import installed_sandbox, set_current_sandbox
    from r4.companion.session import CompanionSession

    before = (installed_sandbox(), user_hooks._current_user_hooks)
    harness = Harness().install(monkeypatch)
    seen: dict[str, Any] = {}

    def open_real(*_args: Any, **_kwargs: Any) -> CompanionSession:
        session = CompanionSession(session_id="s-real-0001", name="Headless", client=FakeClient())
        session.agent.model = "stub-model"
        session.send = lambda prompt: _probe(session, seen)  # type: ignore[method-assign]
        harness.sessions.append(session)  # type: ignore[arg-type]
        return session

    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", open_real)
    yield harness, seen
    harness.release()
    session_worktree.set_current_controller(None)
    set_current_sandbox(before[0])
    user_hooks.set_current_user_hooks(before[1])


def _probe(session: Any, seen: dict[str, Any]) -> str:
    """What the turn sees from inside: where it is, what it may do."""
    Path("new.txt").write_text("fresh\n")
    check = session.permissions.check
    seen.update(
        cwd=str(Path.cwd()),
        mode=session.metadata.get("interaction_mode"),
        commit=check("shell_exec", {"command": "git commit -m x"}),
        leave=check("worktree_exit", {}),
        write=check("file_write", {"path": "notes.txt", "content": "x"}),
        write_roots=session.sandbox_context.status()["write_roots"],
        cancel=session._turn_cancel is not None,
    )
    return "added new.txt"


def test_a_real_session_works_in_the_worktree_under_the_worker_rules(
    repo: Path, real: tuple[Harness, dict[str, Any]], tmp_path: Path
) -> None:
    harness, seen = real
    task = tmp_path / "task.md"
    task.write_text("Add new.txt.\n")

    code = worker_cli("run", "--task-file", str(task), "--id", "t1", "--sandbox", "off")

    tree = str(repo / ".r4" / "worktrees" / "w-t1")
    report = json.loads((repo / ".r4" / "workers" / "t1" / "report.json").read_text())
    assert code == 0
    assert seen == {
        "cwd": tree,
        "mode": "autopilot",
        "commit": False,
        "leave": False,
        "write": True,
        "write_roots": [tree],
        "cancel": True,
    }
    assert (report["session_id"], report["model"]) == ("s-real-0001", "stub-model")
    assert report["modified_files"] == ["new.txt"]
    assert (report["worktree"]["path"], report["worktree"]["removed"]) == (tree, False)
    assert (report["sandbox"]["mode"], report["issues"]) == ("off", ["sandbox_off"])
    session = harness.session
    # The turn-only mode is not saved with the session; the worker tag is.
    tagged = (session.name, session.metadata["worker"]["task_id"])
    assert (*tagged, session.metadata.get("interaction_mode")) == ("worker:t1", "t1", None)
    assert Path.cwd() == repo
