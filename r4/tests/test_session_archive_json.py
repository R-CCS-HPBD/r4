"""JSON and human output coverage for ``r4 session archive``."""

from __future__ import annotations

import json
from argparse import Namespace
from typing import Any

import pytest

from r4._cli import sessions

_TARGETS = [
    {"kind": "agent", "id": "agent-1"},
    {"kind": "companion", "id": "companion-1"},
]


def _patch_archive(
    monkeypatch: pytest.MonkeyPatch,
    outcomes: dict[str, bool],
) -> None:
    monkeypatch.setattr(
        sessions,
        "_action_targets",
        lambda *_args, **_kwargs: (_TARGETS, None),
    )
    monkeypatch.setattr(
        sessions,
        "_archive_session",
        lambda _kind, session_id: outcomes[session_id],
    )


def _archive(args_json: bool) -> int:
    return sessions._handle_archive(Namespace(as_json=args_json))


def test_archive_json_reports_each_result(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _archive(args_json=True) == 1
    assert json.loads(capsys.readouterr().out) == {
        "results": [
            {"kind": "agent", "id": "agent-1", "archived": True},
            {"kind": "companion", "id": "companion-1", "archived": False},
        ]
    }


def test_archive_json_all_success_returns_zero(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": True})

    assert _archive(args_json=True) == 0
    payload: dict[str, Any] = json.loads(capsys.readouterr().out)
    assert [result["archived"] for result in payload["results"]] == [True, True]


def test_archive_without_json_retains_human_messages(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _patch_archive(monkeypatch, {"agent-1": True, "companion-1": False})

    assert _archive(args_json=False) == 1
    captured = capsys.readouterr()
    assert captured.out == "Archived agent session agent-1\n"
    assert captured.err == ""


_OLD = "2020-01-01T00:00:00+00:00"


class _RemoteClient:
    def __init__(self, snapshots: list[dict[str, Any]], *, outcome: str = "pulled") -> None:
        self.snapshots = snapshots
        self.outcome = outcome

    def get(self, _path: str) -> dict[str, Any]:
        return {"snapshots": self.snapshots}


class _RemoteStore:
    def __init__(self, records: dict[str, dict[str, Any]]) -> None:
        self.records = records
        self.local: dict[str, dict[str, Any]] = {}
        self.pull_calls: list[str] = []

    def pull_session(self, client: _RemoteClient, session_id: str) -> str:
        self.pull_calls.append(session_id)
        if client.outcome != "pulled":
            return client.outcome
        self.local[session_id] = self.records[session_id]
        return "pulled"

    def get_session_record(self, session_id: str) -> dict[str, Any] | None:
        return self.local.get(session_id)


def _remote_record(session_id: str, *, pinned: bool = False) -> dict[str, Any]:
    return {
        "id": session_id,
        "updated_at": _OLD,
        "archived_at": "",
        "pinned": pinned,
        "named": False,
        "empty_draft": False,
    }


def _bulk_args() -> Namespace:
    return Namespace(
        as_json=True,
        session_id=None,
        kind="companion",
        older_than_days=30,
        no_remote=False,
        include_empty=False,
        limit=50,
        endpoint=None,
        project=None,
        venue=None,
        state=None,
    )


def _patch_remote_boundary(
    monkeypatch: pytest.MonkeyPatch,
    store: _RemoteStore,
    client: _RemoteClient,
) -> None:
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4.companion.session_store.CompanionSessionStore", lambda: store)
    monkeypatch.setattr(sessions, "_rows_for_kind", lambda _kind: [])
    monkeypatch.setattr(
        sessions,
        "_find_record",
        lambda session_id, _kind: store.local.get(session_id),
    )


def test_bulk_archive_materializes_remote_only_sessions(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    aged = "remote-aged"
    pinned = "remote-pinned"
    store = _RemoteStore(
        {
            aged: _remote_record(aged),
            pinned: _remote_record(pinned, pinned=True),
        }
    )
    client = _RemoteClient(
        [{"session_id": session_id, "updated_at": _OLD} for session_id in (aged, pinned)]
    )
    _patch_remote_boundary(monkeypatch, store, client)
    archived: list[str] = []
    monkeypatch.setattr(
        sessions,
        "_archive_session",
        lambda _kind, session_id: archived.append(session_id) or True,
    )

    assert sessions._handle_archive(_bulk_args()) == 0

    assert store.pull_calls == [aged, pinned]
    assert archived == [aged]
    assert json.loads(capsys.readouterr().out) == {
        "results": [{"kind": "companion", "id": aged, "archived": True}]
    }


def test_bulk_archive_unavailable_remote_pull_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    session_id = "remote-unavailable"
    store = _RemoteStore({session_id: _remote_record(session_id)})
    client = _RemoteClient(
        [{"session_id": session_id, "updated_at": _OLD}],
        outcome="unavailable",
    )
    _patch_remote_boundary(monkeypatch, store, client)
    archived: list[str] = []
    monkeypatch.setattr(
        sessions,
        "_archive_session",
        lambda _kind, target_id: archived.append(target_id) or True,
    )

    assert sessions._handle_archive(_bulk_args()) == 2

    assert archived == []
    captured = capsys.readouterr()
    assert captured.err == (
        f"Session {session_id} could not be pulled because the remote journal is unavailable; "
        "no local changes were made\n"
    )
    assert json.loads(captured.out) == {"results": []}
