"""`r4 -p "task" --yolo` runs the turn in autopilot (tutorial readiness, 2026-11-23).

`r4 --help` advertised "Headless with auto-approved tools", but the flag
never reached the headless turn: with no approval callback every write was
refused. Autopilot is the mode the console bridge gives the same flag
(ADR-104 D-1); deletions of user files still ask, so headless refuses them.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from r4.companion import ui
from r4.companion.permissions import PermissionManager, PermissionMode


class _FakeSession:
    def __init__(self) -> None:
        self.metadata: dict = {}
        self.permissions = PermissionManager(mode=PermissionMode.AUTO_SAFE)
        self.seen: dict = {}
        self.agent = SimpleNamespace()

    def send(self, prompt: str) -> str:
        self.seen["mode"] = self.metadata.get("interaction_mode")
        args = {"path": "notes.txt", "content": "hello"}
        self.seen["write"] = self.permissions.check("file_write", args)
        self.seen["delete"] = self.permissions.check("shell_exec", {"command": "rm -rf ./data"})
        return "done"


@pytest.fixture
def headless(monkeypatch):
    session = _FakeSession()
    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", lambda *a, **k: session)
    monkeypatch.setattr("r4._cli.sandbox_prompt.apply_local_sandbox", lambda s: None)
    monkeypatch.setattr("r4._cli.web_access_prompt.apply_local_web_access", lambda s, c: None)
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore.save", lambda self, s: None
    )
    return session


def _run(allow_all_tools: bool) -> None:
    ui.launch(
        client=SimpleNamespace(config=SimpleNamespace()),
        prompt="write notes.txt",
        allow_all_tools=allow_all_tools,
    )


def test_yolo_runs_a_write_tool_headless_without_a_prompt(headless, capsys):
    _run(allow_all_tools=True)
    assert headless.seen["write"] is True
    # The turn runs in autopilot; the stored mode is restored before the save.
    assert headless.seen["mode"] == "autopilot"
    assert "interaction_mode" not in headless.metadata
    assert headless.permissions.mode is PermissionMode.TRUST
    assert "done" in capsys.readouterr().out


def test_yolo_still_refuses_a_deletion_headless(headless):
    _run(allow_all_tools=True)
    assert headless.seen["delete"] is False


def test_without_yolo_a_write_is_still_refused_headless(headless):
    _run(allow_all_tools=False)
    assert headless.seen["write"] is False
    assert headless.permissions.mode is PermissionMode.AUTO_SAFE
