"""Tests for ``r4 session reconcile`` summaries."""

import json
import sqlite3
from argparse import Namespace
from pathlib import Path

import pytest

from r4._cli.sessions import SessionsCommand
from r4.companion.journal_revision import MIRROR_REVISION_KEY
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


def test_reconcile_as_json_reports_counters(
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

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    assert rc == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out) == counters
    assert "reconcile:" not in captured.out
    assert "winners per revision" in captured.err


@pytest.mark.parametrize(("failed", "expected_rc"), [(1, 1), (0, 0)])
def test_reconcile_json_failed_work_returns_nonzero(
    failed: int,
    expected_rc: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    counters = {
        "remote_adopted": 1,
        "reuploaded": 2,
        "skipped": 3,
        "conflicts": 0,
        "conflict_copies": 0,
        "failed": failed,
    }
    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", lambda _self, _client: counters)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    assert rc == expected_rc
    captured = capsys.readouterr()
    assert json.loads(captured.out) == counters
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err


def test_reconcile_human_failed_work_returns_nonzero_with_summary(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    counters = {
        "remote_adopted": 0,
        "reuploaded": 0,
        "skipped": 0,
        "conflicts": 0,
        "conflict_copies": 0,
        "failed": 1,
    }
    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", lambda _self, _client: counters)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=False))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == "reconcile: failed=1\n"
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err


def test_reconcile_as_json_reports_unreachable_journal(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", lambda _self, _client: None)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    assert rc == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "reconciled": False,
        "error": "reconcile failed: snapshot journal unreachable",
    }
    assert captured.err == ""


def test_reconcile_refuses_a_full_snapshot_page_as_absence_authority(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db_path = tmp_path / "sessions.db"
    CompanionSessionStore(db_path)
    deleted_sid = "locally-deleted-session"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO session_delete_tombstones (session_id, deleted_at, retries) "
            "VALUES (?, ?, 0)",
            (deleted_sid, "2026-11-27T10:00:00+00:00"),
        )

    class _Client:
        def __init__(self) -> None:
            self.deleted: list[str] = []

        def get(self, path: str, **_kwargs: object) -> dict[str, object]:
            assert path == "/umrs/companion/sessions"
            return {
                "snapshots": [
                    {
                        "session_id": f"remote-{index}",
                        "updated_at": "2026-11-27T10:30:00+00:00",
                        "revision": 1,
                    }
                    for index in range(50)
                ],
                "count": 50,
            }

        def delete(self, path: str, **_kwargs: object) -> dict[str, object]:
            self.deleted.append(path)
            return {}

    client = _Client()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4.companion.session.DB_PATH", db_path)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    captured = capsys.readouterr()
    assert rc == 1
    assert json.loads(captured.out) == {
        "reconciled": False,
        "error": "reconcile failed: snapshot journal unreachable",
    }
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err
    assert client.deleted == []
    with sqlite3.connect(db_path) as conn:
        tombstone = conn.execute(
            "SELECT retries FROM session_delete_tombstones WHERE session_id = ?",
            (deleted_sid,),
        ).fetchone()
    assert tombstone == (0,)


def test_full_snapshot_page_still_allows_additive_remote_rebuild(tmp_path: Path) -> None:
    store = CompanionSessionStore(tmp_path / "sessions.db")

    class _Client:
        def get(self, path: str, **_kwargs: object) -> object:
            if path == "/umrs/companion/sessions":
                return {
                    "snapshots": [{"session_id": f"remote-{index}"} for index in range(50)],
                    "count": 50,
                }
            sid = path.rsplit("/", 1)[-1]
            return {"session_id": sid, "name": sid, "payload": json.dumps({"name": sid})}

    assert store.rebuild_from_remote(_Client()) == 50  # type: ignore[arg-type]
    with sqlite3.connect(store.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone() == (50,)


def test_reconcile_storage_failure_returns_json_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def _fail_reconcile(_self: CompanionSessionStore, _client: object) -> None:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", _fail_reconcile)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    assert rc == 1
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "reconciled": False,
        "error": "reconcile failed: local storage error: database is locked",
    }
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err


def test_reconcile_oserror_reports_human_storage_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def _fail_reconcile(_self: CompanionSessionStore, _client: object) -> None:
        raise OSError("disk is read-only")

    monkeypatch.setattr("r4.client.Client", lambda: object())
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr(CompanionSessionStore, "reconcile", _fail_reconcile)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=False))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "reconcile failed: local storage error: disk is read-only\n"
    assert "Traceback" not in captured.err


def test_reconcile_failed_remote_adoption_returns_partial_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    sid = "failed-adoption"
    updated = "2026-11-27T10:00:00+00:00"
    db_path = tmp_path / "sessions.db"
    store = CompanionSessionStore(db_path=db_path)
    metadata = {"_mirror_marker": updated, MIRROR_REVISION_KEY: 1}
    with store._conn() as conn:
        conn.execute(
            """INSERT INTO sessions
               (id, name, created_at, updated_at, messages, metadata, model)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (sid, "local", updated, updated, "[]", json.dumps(metadata), "m"),
        )

    class _Client:
        def get(self, path: str, **_kwargs: object) -> object:
            if path == "/umrs/companion/sessions":
                return {
                    "snapshots": [
                        {
                            "session_id": sid,
                            "updated_at": "2026-11-27T10:30:00+00:00",
                            "revision": 2,
                        }
                    ]
                }
            if path == f"/umrs/companion/sessions/{sid}":
                return {"session_id": sid, "payload": "not json"}
            raise AssertionError(path)

    monkeypatch.setattr("r4.client.Client", _Client)
    monkeypatch.setattr("r4.companion.session.DB_PATH", db_path)

    rc = SessionsCommand().handle(Namespace(session_subcommand="reconcile", as_json=True))

    captured = capsys.readouterr()
    result = json.loads(captured.out)
    assert rc == 1
    assert (result["failed"], result["adopted"]) == (1, 0)
    assert captured.err == ""
    assert "Traceback" not in captured.out + captured.err
