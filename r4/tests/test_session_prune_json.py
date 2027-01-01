"""JSON and human output coverage for ``r4 session prune``."""

from __future__ import annotations

import json
import sqlite3
from argparse import Namespace
from typing import Any

import pytest

from r4._cli import sessions

_TARGETS = [
    {"kind": "companion", "id": "deleted-session"},
    {"kind": "companion", "id": "retained-session"},
]


def _args(**overrides: Any) -> Namespace:
    values: dict[str, Any] = {
        "older_than_days": 30,
        "no_remote": True,
        "yes": True,
        "as_json": True,
    }
    values.update(overrides)
    return Namespace(**values)


def _patch_prune(
    monkeypatch: pytest.MonkeyPatch,
    outcomes: dict[str, bool],
    *,
    targets: list[dict[str, Any]] | None = None,
) -> None:
    selected = _TARGETS if targets is None else targets
    monkeypatch.setattr(
        sessions,
        "_prune_targets",
        lambda *_args, **_kwargs: selected,
    )
    monkeypatch.setattr(
        sessions,
        "_remove_session",
        lambda _kind, session_id: outcomes[session_id],
    )


def test_prune_json_reports_each_deleted_session(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_prune(
        monkeypatch,
        {"deleted-session": True, "retained-session": False},
    )

    assert sessions._handle_prune(_args()) == 1

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "results": [
            {"kind": "companion", "id": "deleted-session", "deleted": True},
            {"kind": "companion", "id": "retained-session", "deleted": False},
        ]
    }
    assert captured.err == ""


def test_prune_json_empty_selection(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_prune(monkeypatch, {}, targets=[])

    assert sessions._handle_prune(_args()) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {"results": []}
    assert captured.err == ""


def test_prune_json_dry_run_reports_candidates_without_deleting(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_prune(monkeypatch, {})
    monkeypatch.setattr(
        sessions,
        "_remove_session",
        lambda *_args: pytest.fail("dry run must not delete a session"),
    )

    assert sessions._handle_prune(_args(yes=False)) == 0

    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "results": [
            {
                "kind": "companion",
                "id": target["id"],
                "deleted": False,
                "dry_run": True,
            }
            for target in _TARGETS
        ]
    }
    assert captured.err == ""


def test_prune_json_reports_remote_materialization_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    session_id = "remote-materialization-failure"
    row = {
        "kind": "companion",
        "id": session_id,
        "updated_at": "2020-01-01T00:00:00+00:00",
        "sync": "remote-only",
    }
    message = "remote journal unavailable; no local changes were made"
    monkeypatch.setattr(sessions, "_companion_rows", lambda: [row])
    monkeypatch.setattr(sessions, "_merge_remote_companion", lambda rows: rows)
    monkeypatch.setattr(sessions, "_live_bus_ids", lambda: set())
    monkeypatch.setattr(
        sessions,
        "_materialize_remote_row",
        lambda _row, **_kwargs: (_ for _ in ()).throw(
            sessions._SessionMaterializationError(message)
        ),
    )
    removed: list[str] = []
    monkeypatch.setattr(
        sessions,
        "_remove_session",
        lambda _kind, target_id: removed.append(target_id) or True,
    )

    assert sessions._handle_prune(_args(no_remote=False)) == 2

    assert removed == []
    captured = capsys.readouterr()
    assert json.loads(captured.out) == {
        "results": [
            {
                "kind": "companion",
                "id": session_id,
                "deleted": False,
                "error": message,
            }
        ]
    }
    assert captured.err == f"{message}\n"


def test_prune_reports_remote_materialization_storage_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    session_id = "remote-materialization-storage-failure"
    row = {
        "kind": "companion",
        "id": session_id,
        "updated_at": "2020-01-01T00:00:00+00:00",
        "sync": "remote-only",
    }
    monkeypatch.setattr(sessions, "_companion_rows", lambda: [row])
    monkeypatch.setattr(sessions, "_merge_remote_companion", lambda rows: rows)
    monkeypatch.setattr(sessions, "_live_bus_ids", lambda: set())
    monkeypatch.setattr("r4.client.Client", object)

    class _Store:
        def get_session_record(self, _session_id: str) -> None:
            return None

        def pull_session(self, _client: object, _session_id: str) -> str:
            raise sqlite3.Error("database is locked")

    monkeypatch.setattr("r4.companion.session_store.CompanionSessionStore", _Store)
    removed: list[str] = []
    monkeypatch.setattr(
        sessions,
        "_remove_session",
        lambda _kind, target_id: removed.append(target_id) or True,
    )

    assert sessions._handle_prune(_args(no_remote=False)) == 2

    assert removed == []
    captured = capsys.readouterr()
    message = f"local storage error for {session_id}: database is locked"
    assert json.loads(captured.out) == {
        "results": [
            {
                "kind": "companion",
                "id": session_id,
                "deleted": False,
                "error": message,
            }
        ]
    }
    assert captured.err == f"{message}\n"
    assert "Traceback" not in captured.out + captured.err


def test_prune_without_json_retains_human_output(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_prune(
        monkeypatch,
        {"deleted-session": True, "retained-session": False},
    )

    assert sessions._handle_prune(_args(as_json=False)) == 1

    captured = capsys.readouterr()
    assert captured.out == "Removed 1 empty session(s) older than 30 day(s).\n"
    assert captured.err == ""
