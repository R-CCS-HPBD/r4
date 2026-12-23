"""Tests for ``r4 session reconcile`` summaries."""

from argparse import Namespace
from pathlib import Path

import pytest

from r4._cli.sessions import SessionsCommand
from r4.companion.session_store import CompanionSessionStore


def test_reconcile_summary_describes_revision_authority(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    counters = {
        "remote_adopted": 1,
        "reuploaded": 0,
        "skipped": 0,
        "conflicts": 1,
        "conflict_copies": 1,
    }
    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", lambda _self, _client: counters)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=False))

    assert rc == 0
    captured = capsys.readouterr()
    assert "winners per revision" in captured.err
    assert "winners per timestamp" not in captured.err
    assert "conflict_copies=1" in captured.out
