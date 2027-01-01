"""Stubs for the ``r4 worker`` tests (ADR-120): no model, no network.

The real pieces under test are ``r4.workers``, ``r4._cli.worker``,
``r4.companion.ui.run_headless_turn``, the session's ``WorktreeController``,
the permission manager and git on a scratch repository. The stubbed piece is
the session itself: :class:`FakeSession` runs a scripted ``send`` instead of
an agent loop.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

from git_hermetic import git_init, run_git

from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.session_worktree import WorktreeController

Script = Callable[["FakeSession", str], str]


class FakeAgent:
    def __init__(self) -> None:
        self.model = "stub-model"
        self.reasoning_effort: str | None = None
        self._listeners: list[Callable[[Any], None]] = []

    def on_event(self, callback: Callable[[Any], None]) -> None:
        self._listeners.append(callback)

    def sent_reasoning_effort(self) -> str | None:
        return self.reasoning_effort or None

    def settle_default_effort(self, value: str) -> None:
        self.reasoning_effort = value

    def emit(self, kind: str, message: str = "", **data: Any) -> None:
        event = SimpleNamespace(
            event_type=SimpleNamespace(value=kind), message=message, data=data or None
        )
        for listener in list(self._listeners):
            listener(event)


class FakeSession:
    """A session whose turn is ``script(session, prompt)``."""

    def __init__(self, script: Script) -> None:
        self.session_id = "s-worker-0001"
        self.name = "Headless"
        self.metadata: dict[str, Any] = {}
        self.permissions = PermissionManager(mode=PermissionMode.AUTO_SAFE)
        self.agent = FakeAgent()
        self.usage_summary = SimpleNamespace(
            llm_calls=3,
            prompt_tokens=100,
            completion_tokens=20,
            total_tokens=120,
            estimated_calls=1,
        )
        self.rebinds: list[str] = []
        self.worktree = WorktreeController(
            owner=f"session:{self.session_id}",
            rebind=self.rebind_workspace,
            session_key=self.session_id,
        )
        self._turn_cancel: Any = None
        self.script = script
        self.prompts: list[str] = []
        self.seen: dict[str, Any] = {}

    def rebind_workspace(self) -> None:
        self.rebinds.append(os.getcwd())

    def send(self, prompt: str) -> str:
        self.prompts.append(prompt)
        return self.script(self, prompt)

    def tool(self, name: str, result: str = "ok") -> None:
        """One tool call and its result, as the agent loop emits them."""
        self.agent.emit("tool_call", name, name=name)
        self.agent.emit("tool_result", result, name=name, result=result)


def make_repo(root: Path) -> Path:
    """A repository with one commit (``a.txt``)."""
    root.mkdir()
    git_init(root)
    (root / "a.txt").write_text("one\n")
    run_git(root, "add", "a.txt")
    run_git(root, "commit", "-q", "-m", "init")
    return root


def commit_file(repo: Path, name: str, text: str, *, force: bool = False) -> str:
    """Commit ``name`` in ``repo``; the new commit."""
    target = repo / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text)
    run_git(repo, "add", *(["-f"] if force else []), name)
    run_git(repo, "commit", "-q", "-m", f"add {name}")
    return head(repo)


def head(path: Path) -> str:
    return run_git(path, "rev-parse", "HEAD").stdout.strip()


def worker_cli(*argv: str) -> int:
    """``r4 worker <argv>`` through the registered handler."""
    import r4._cli.worker  # noqa: F401 - registers the command
    from r4._cli.registry import registry

    parser = argparse.ArgumentParser(prog="r4")
    handler = registry.get("worker")
    handler.register(parser.add_subparsers(dest="command"))
    return handler.handle(parser.parse_args(["worker", *argv]))


class Harness:
    """What a test reads back: the session the turn ran on, what was saved,
    the sandbox choice handed to the turn, the hard exits asked for."""

    def __init__(self) -> None:
        self.script: Script = lambda session, prompt: "nothing done"
        self.sessions: list[FakeSession] = []
        self.saved: list[Any] = []
        self.launch: list[Any] = []
        self.hard_exits: list[int] = []
        self.sandbox_refusal = ""

    @property
    def session(self) -> FakeSession:
        return self.sessions[-1]

    def open(self, *_args: Any, **_kwargs: Any) -> FakeSession:
        self.sessions.append(FakeSession(self.script))
        return self.session

    def apply_sandbox(self, session: Any, *, launch_env: Any = None) -> None:
        from r4.companion.sandbox import SANDBOX_LAUNCH_ENV, make_sandbox_setting

        mode = (launch_env or {}).get(SANDBOX_LAUNCH_ENV)
        self.launch.append(mode)
        if mode:
            session.metadata["sandbox"] = make_sandbox_setting(mode, source="flag").to_metadata()

    def install(self, monkeypatch: Any) -> "Harness":
        """Stub the session, its store, the sandbox probe and the client."""
        monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", self.open)
        monkeypatch.setattr("r4._cli.sandbox_prompt.apply_local_sandbox", self.apply_sandbox)
        monkeypatch.setattr("r4._cli.web_access_prompt.apply_local_web_access", lambda s, c: None)
        monkeypatch.setattr(
            "r4.companion.session_store.CompanionSessionStore.save",
            lambda _store, session: self.saved.append(session),
        )
        client = SimpleNamespace(config=SimpleNamespace())
        monkeypatch.setattr("r4._cli.worker._client", lambda source: client)
        monkeypatch.setattr("r4._cli.worker._sandbox_refusal", lambda c: self.sandbox_refusal)
        monkeypatch.setattr("r4._cli.worker._hard_exit", self.hard_exits.append)
        monkeypatch.setattr("r4.workers.active_source", lambda: "local")
        return self

    def release(self) -> None:
        """No exit-time worktree cleanup in the test process."""
        for session in self.sessions:
            session.worktree.worktree = None
