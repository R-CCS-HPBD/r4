"""JSON and human output coverage for ``r4 session pull``."""

from __future__ import annotations

import json
import sqlite3
from argparse import Namespace
from pathlib import Path
from unittest.mock import Mock

import pytest

from r4._cli.sessions import SessionsCommand
from r4.companion import session_store as store_module
from r4.companion.session_store import CompanionSessionStore

_SESSION_ID = "session-123"


class _SnapshotClient:
    def __init__(self, detail: dict[str, object], summaries: list[dict[str, object]] | None = None):
        self.detail = detail
        self.summaries = summaries

    def get(self, path: str, **_kwargs: object) -> dict[str, object]:
        if self.summaries is not None and path.endswith("/companion/sessions"):
            return {"snapshots": self.summaries}
        return self.detail


def _detail(
    payload: dict[str, object], updated_at: str = "2026-01-02T00:00:00Z"
) -> dict[str, object]:
    return {
        "session_id": _SESSION_ID,
        "name": "remote",
        "updated_at": updated_at,
        "payload": json.dumps(payload),
    }


def _run_pull(monkeypatch: pytest.MonkeyPatch, outcome: str, as_json: bool) -> int:
    client = object()
    store = Mock()
    store.pull_session.return_value = outcome
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(
        "r4.companion.session_store.CompanionSessionStore",
        lambda: store,
    )

    result = SessionsCommand().handle(
        Namespace(session_subcommand="pull", session_id=_SESSION_ID, as_json=as_json)
    )

    store.pull_session.assert_called_once_with(client, _SESSION_ID)
    return result


@pytest.mark.parametrize("outcome", ["pulled", "already-local"])
def test_pull_json_reports_outcome(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=True) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "outcome": outcome,
        "ok": True,
    }
    assert captured.err == ""


@pytest.mark.parametrize("outcome", ["not-found", "subagent", "unavailable"])
def test_pull_json_failure_reports_outcome(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=True) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "session_id": _SESSION_ID,
        "outcome": outcome,
        "ok": False,
    }
    assert captured.err == ""


@pytest.mark.parametrize(
    ("outcome", "expected_rc", "expected_out", "expected_err"),
    [
        (
            "pulled",
            0,
            f"Pulled session {_SESSION_ID} from the server journal.\n",
            "",
        ),
        ("already-local", 0, f"Session {_SESSION_ID} already local (no pull performed).\n", ""),
        (
            "not-found",
            1,
            "",
            f"Not found remotely: {_SESSION_ID} "
            "(absent in the journal, or owned by another user).\n",
        ),
        (
            "subagent",
            1,
            "",
            f"subagent session {_SESSION_ID} is read-only; use inspect_subagent\n",
        ),
        (
            "unavailable",
            1,
            "",
            f"pull failed: snapshot journal unreachable for {_SESSION_ID}\n",
        ),
    ],
)
def test_pull_without_json_retains_human_output(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
    expected_rc: int,
    expected_out: str,
    expected_err: str,
) -> None:
    assert _run_pull(monkeypatch, outcome, as_json=False) == expected_rc

    captured = capsys.readouterr()
    assert captured.out == expected_out
    assert captured.err == expected_err


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_pull_storage_failure_is_reported_without_traceback(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    as_json: bool,
) -> None:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    store_module.set_snapshot_enabled(None)
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    payload = json.dumps({"id": _SESSION_ID, "name": "remote", "metadata": "{}"})

    class _JournalClient:
        def get(self, path: str, **_kwargs: object) -> dict[str, object]:
            assert path == f"/umrs/companion/sessions/{_SESSION_ID}"
            return {
                "session_id": _SESSION_ID,
                "name": "remote",
                "payload": payload,
            }

    def _fail_insert(*_args: object, **_kwargs: object) -> None:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(
        CompanionSessionStore,
        "_insert_snapshot_row",
        staticmethod(_fail_insert),
    )
    monkeypatch.setattr("r4.client.Client", _JournalClient)

    result = SessionsCommand().handle(
        Namespace(session_subcommand="pull", session_id=_SESSION_ID, as_json=as_json)
    )

    assert result == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == (
        f"pull failed: local storage error for {_SESSION_ID}: database is locked\n"
    )
    assert "Traceback" not in captured.err


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("messages", [{"role": "user"}]),
        ("messages", [{"role": "user", "content": "x", "timestamp": []}]),
        ("messages", [{"role": "user", "content": "x", "metadata": []}]),
        ("active_skills", [{}]),
        ("memory", []),
        ("metadata", []),
    ],
)
def test_pull_rejects_malformed_snapshot_payload_without_creating_local_row(
    tmp_path: Path, field: str, value: object
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "sessions.db")
    payload = {
        "id": _SESSION_ID,
        "name": "remote",
        "messages": [{"role": "user", "content": "valid"}],
        "active_skills": [],
        "memory": {},
        "metadata": {},
        field: value,
    }
    client = _SnapshotClient(_detail(payload))

    assert store.pull_session(client, _SESSION_ID) == "unavailable"
    assert store.raw_row(_SESSION_ID) is None
    with store._conn() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_reconcile_rejects_malformed_snapshot_without_replacing_local_row(
    tmp_path: Path,
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "sessions.db")
    local_updated = "2026-01-01T00:00:00Z"
    original_messages = [{"role": "user", "content": "keep me"}]
    original_metadata = {"keep": "original", "_mirror_marker": local_updated}
    with store._conn() as conn:
        conn.execute(
            """INSERT INTO sessions (id, name, created_at, updated_at, messages,
                active_skills, memory, metadata, model)
               VALUES (?, ?, ?, ?, ?, '[]', '{}', ?, '')""",
            (
                _SESSION_ID,
                "local",
                local_updated,
                local_updated,
                json.dumps(original_messages),
                json.dumps(original_metadata),
            ),
        )
    client = _SnapshotClient(
        _detail(
            {
                "id": _SESSION_ID,
                "name": "remote",
                "messages": [{"role": "user", "content": "replace me"}],
                "memory": [],
                "metadata": {"keep": "remote"},
            }
        ),
        summaries=[{"session_id": _SESSION_ID, "updated_at": "2026-01-02T00:00:00Z"}],
    )

    counters = store.reconcile(client)

    assert counters is not None
    assert (counters["failed"], counters["adopted"]) == (1, 0)
    row = store.raw_row(_SESSION_ID)
    assert row is not None
    assert json.loads(row["messages"]) == original_messages
    assert json.loads(row["metadata"]) == original_metadata


def test_rebuild_rejects_malformed_snapshot_without_creating_local_row(tmp_path: Path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "sessions.db")
    client = _SnapshotClient(
        _detail({"id": _SESSION_ID, "messages": [{"role": "user"}]}),
        summaries=[{"session_id": _SESSION_ID}],
    )

    assert store.rebuild_from_remote(client) == 0
    assert store.raw_row(_SESSION_ID) is None


def test_pull_accepts_legacy_snapshot_with_omitted_optional_fields(tmp_path: Path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "sessions.db")
    client = _SnapshotClient(_detail({"id": _SESSION_ID, "name": "remote", "metadata": "{}"}))

    assert store.pull_session(client, _SESSION_ID) == "pulled"
    row = store.raw_row(_SESSION_ID)
    assert row is not None
    assert json.loads(row["messages"]) == []
    assert json.loads(row["active_skills"]) == []
    assert json.loads(row["memory"]) == {}
    assert json.loads(row["metadata"]) == {"_mirror_marker": "2026-01-02T00:00:00Z"}
