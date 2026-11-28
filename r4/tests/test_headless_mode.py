"""Headless ``r4 -p`` runs in ``--mode`` (default chat) and says so on stderr
(tutorial dry run 2026-11-23).

The headless session kept ``ask_always``: with nobody to answer, even
``final_output`` and ``file_read`` were refused, ``--mode`` was parsed but
dropped, and a refused ask or an autopilot note never reached the terminal.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from r4.companion import ui
from r4.companion.permissions import PermissionManager, PermissionMode

YOLO_NOTICE = (
    "mode: autopilot (--yolo): tools run without asking; deny rules hold; "
    "deletions refused headless"
)


class _FakeAgent:
    def __init__(self) -> None:
        self.listeners: list = []

    def on_event(self, callback) -> None:
        self.listeners.append(callback)


class _FakeSession:
    """What ``open_cli_session`` hands back: a fresh session in ask_always."""

    def __init__(self) -> None:
        self.metadata: dict = {}
        self.permissions = PermissionManager(mode=PermissionMode.ASK_ALWAYS)
        self.agent = _FakeAgent()
        self.seen: dict = {}

    def _check(self, tool: str, args: dict) -> bool:
        return self.permissions.check(tool, args)

    def send(self, prompt: str) -> str:
        self.seen["mode"] = self.metadata.get("interaction_mode")
        self.seen["final_output"] = self._check("final_output", {"answer": "hi"})
        self.seen["file_read"] = self._check("file_read", {"path": "README.md"})
        self.seen["write"] = self._check("file_write", {"path": "n.txt", "content": "x"})
        for listener in self.agent.listeners:
            listener(SimpleNamespace(message="[autopilot] shell_exec: default ask auto-answered"))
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


def _run(**kwargs) -> None:
    ui.launch(client=SimpleNamespace(config=SimpleNamespace()), prompt="hello", **kwargs)


def test_plain_headless_runs_final_output_and_file_read(headless, capsys):
    _run()
    assert headless.seen["final_output"] is True
    assert headless.seen["file_read"] is True
    assert headless.permissions.mode is PermissionMode.AUTO_SAFE
    assert headless.seen["mode"] == "chat"
    assert capsys.readouterr().err.startswith("mode: chat: read-only tools run")


def test_a_refused_ask_names_yolo_and_allow_rules_on_stderr(headless, capsys):
    _run()
    assert headless.seen["write"] is False
    err = capsys.readouterr().err
    assert "r4 -p: file_write refused: it needs an approval and nobody can answer here" in err
    assert "chat mode: tools that change files or run commands ask" in err
    assert "--yolo" in err and "permissions.json" in err


def test_mode_autopilot_equals_yolo(headless, monkeypatch):
    _run(mode="autopilot")
    by_mode = (dict(headless.seen), headless.permissions.mode, dict(headless.metadata))
    other = _FakeSession()
    monkeypatch.setattr("r4.companion.ui.repl.open_cli_session", lambda *a, **k: other)
    _run(allow_all_tools=True)
    assert by_mode == (other.seen, other.permissions.mode, other.metadata)
    assert other.seen["write"] is True and other.permissions.mode is PermissionMode.TRUST


def test_yolo_prints_the_mode_notice_and_the_permission_notes(headless, capsys):
    _run(allow_all_tools=True)
    err = capsys.readouterr().err
    assert err.splitlines()[0] == YOLO_NOTICE
    assert "r4 -p: [autopilot] shell_exec: default ask auto-answered" in err


@pytest.mark.parametrize(
    ("stored", "flags"),
    [
        ({"interaction_mode": "autopilot"}, {}),
        ({"interaction_mode": "plan", "plan_mode_state": {"step": 2}}, {}),
        ({"interaction_mode": "plan", "plan_mode_state": {"step": 2}}, {"allow_all_tools": True}),
        ({}, {"mode": "autopilot"}),
    ],
)
def test_the_headless_mode_holds_for_the_turn_only(headless, monkeypatch, stored, flags):
    saved: list[dict] = []
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore.save",
        lambda self, s: saved.append(dict(s.metadata)),
    )
    headless.metadata.update(stored)
    _run(**flags)
    assert headless.seen["mode"] in {"chat", "autopilot"}
    assert saved == [stored]


def test_cli_threads_mode_into_launch(monkeypatch):
    from r4 import cli

    seen: dict = {}
    monkeypatch.setattr("r4.companion.ui.launch", lambda **kw: seen.update(kw))
    monkeypatch.setattr("r4.client.Client", lambda: object())
    args = SimpleNamespace(prompt="hi", mode="autopilot", allow_all_tools=False, tui_model=None)
    cli._launch_tui(args)
    assert seen["mode"] == "autopilot"


# ---- re-verification 2026-11-23: tool activity, narrow hints, ask_user ----


def _tool_events(name: str, result: str) -> list:
    from r4.companion.agent import CompanionEvent, CompanionEventType

    call = CompanionEvent(CompanionEventType.TOOL_CALL, f"Calling tool: {name}", {"name": name})
    data = {"name": name, "result": result}
    return [call, CompanionEvent(CompanionEventType.TOOL_RESULT, result[:200], data)]


def _send_events(session: _FakeSession, events: list) -> None:
    def send(prompt: str) -> str:
        for event in events:
            for listener in session.agent.listeners:
                listener(event)
        return "Plot written."

    session.send = send  # type: ignore[method-assign]


def _send_check(session: _FakeSession, tool: str, args: dict) -> None:
    def send(prompt: str) -> str:
        session.permissions.check(tool, args)
        return "done"

    session.send = send  # type: ignore[method-assign]


def test_yolo_prints_one_line_per_tool_call_and_its_status(headless, capsys):
    """A false success claim is visible: the call and its failing exit."""
    result = "Traceback (most recent call last):\nFileNotFoundError: picks.csv\n[exit code: 1]"
    _send_events(headless, _tool_events("python_exec", result))
    _run(allow_all_tools=True)
    err = capsys.readouterr().err.splitlines()
    assert [line for line in err if line.startswith("r4 -p: tool ")] == [
        "r4 -p: tool python_exec",
        "r4 -p: tool python_exec -> exit 1: FileNotFoundError: picks.csv",
    ]


def test_tool_result_status_reads_contracts_and_plain_success(headless, capsys):
    denied = "Error: no\n[tool_contract:permission_denied for 'shell_exec' case] Do NOT retry."
    _send_events(headless, _tool_events("shell_exec", denied) + _tool_events("file_read", "a\nb"))
    _run()
    err = capsys.readouterr().err
    assert "r4 -p: tool shell_exec -> permission_denied: Error: no" in err
    assert "r4 -p: tool file_read -> ok: b" in err


def test_a_refused_shell_ask_suggests_a_prefix_rule_not_the_whole_tool(headless, capsys):
    _send_check(headless, "shell_exec", {"command": "python plot.py --out a.png"})
    _run()
    err = capsys.readouterr().err
    assert '{"allow": ["shell_exec(prefix:python)"]}' in err
    assert '["shell_exec"]' not in err


def test_ask_user_refusal_says_nobody_can_answer(headless, capsys):
    _send_check(headless, "ask_user", {"question": "Which file?"})
    _run()
    err = capsys.readouterr().err
    assert "r4 -p: ask_user refused: nobody can answer a question here" in err
    assert "tools that change files or run commands" not in err


def test_the_no_approver_log_line_is_debug_when_a_notice_is_set(headless, caplog):
    import logging

    _send_check(headless, "file_write", {"path": "n.txt", "content": "x"})
    with caplog.at_level(logging.DEBUG, logger="r4.companion.permissions"):
        _run()
    rows = [r for r in caplog.records if "No approval callback set" in r.getMessage()]
    assert [r.levelno for r in rows] == [logging.DEBUG]


def test_a_rule_allow_is_noted():
    from r4.companion.permission_rules import PermissionRule, RuleSet
    from r4.companion.permissions import take_permission_notes

    rule = PermissionRule("allow", "shell_exec", "python", "user", "shell_exec(prefix:python)")
    manager = PermissionManager(mode=PermissionMode.AUTO_SAFE)
    manager.ruleset = RuleSet([rule])
    take_permission_notes()
    assert manager.check("shell_exec", {"command": "python plot.py"}) is True
    notes = take_permission_notes()
    assert len(notes) == 1 and "permission rule allows" in notes[0]


def test_a_rule_allow_is_labelled_rule_not_autopilot():
    """A rule allow in chat mode was shown as ``[autopilot] …``, though
    autopilot did not decide it (re-verification 2026-11-23)."""
    from r4.companion.permission_rules import PermissionRule, RuleSet
    from r4.companion.permissions import labelled_permission_note, take_permission_notes

    rule = PermissionRule("allow", "file_write", "", "user", "file_write")
    manager = PermissionManager(mode=PermissionMode.AUTO_SAFE)
    manager.ruleset = RuleSet([rule])
    take_permission_notes()
    assert manager.check("file_write", {"path": "n.txt", "content": "x"}) is True
    lines = [labelled_permission_note(note) for note in take_permission_notes()]
    assert len(lines) == 1 and lines[0].startswith("[rule] file_write: ")


def test_headless_forwards_rule_notes(capsys):
    event = SimpleNamespace(message="[rule] file_write: user permission rule allows (x)")
    ui._print_headless_event(event)
    assert "r4 -p: [rule] file_write: user permission rule allows (x)" in capsys.readouterr().err
