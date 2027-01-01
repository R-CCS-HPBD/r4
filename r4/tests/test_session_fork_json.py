"""JSON failure coverage for ``r4 session fork``."""

from __future__ import annotations

import json
import sqlite3
from argparse import Namespace
from unittest.mock import Mock

import pytest

from r4._cli.sessions import _handle_fork

_SESSION_ID = "missing-local-session"


def test_fork_json_reports_missing_source(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Mock()
    store.fork.side_effect = KeyError(f"session not found: {_SESSION_ID}")
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        lambda: store,
    )
    args = Namespace(
        session_id=_SESSION_ID,
        new_id="forked-session",
        name="",
        from_turn="",
        as_json=True,
    )

    assert _handle_fork(args) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "ok": False,
        "error": f"session not found: {_SESSION_ID}",
    }
    assert captured.err == ""


def test_fork_json_reports_local_storage_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Mock()
    store.fork.side_effect = sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        lambda: store,
    )
    args = Namespace(
        session_id=_SESSION_ID,
        new_id="forked-session",
        name="",
        from_turn="",
        as_json=True,
    )

    assert _handle_fork(args) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "ok": False,
        "error": f"fork failed: local storage error for {_SESSION_ID}: database is locked",
    }
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err


def test_fork_json_reports_local_storage_initialization_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        Mock(side_effect=sqlite3.OperationalError("database is locked")),
    )
    args = Namespace(
        session_id=_SESSION_ID,
        new_id="forked-session",
        name="",
        from_turn="",
        as_json=True,
    )

    assert _handle_fork(args) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "ok": False,
        "error": f"fork failed: local storage error for {_SESSION_ID}: database is locked",
    }
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err


def test_fork_human_reports_local_storage_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    store = Mock()
    store.fork.side_effect = OSError("disk is read-only")
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        lambda: store,
    )
    args = Namespace(
        session_id=_SESSION_ID,
        new_id="forked-session",
        name="",
        from_turn="",
        as_json=False,
    )

    assert _handle_fork(args) == 1

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == (
        f"fork failed: local storage error for {_SESSION_ID}: disk is read-only\n"
    )
    assert "Traceback" not in captured.err
