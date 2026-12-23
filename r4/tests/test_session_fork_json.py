"""JSON failure coverage for ``r4 session fork``."""

from __future__ import annotations

import json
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
