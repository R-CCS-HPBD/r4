"""Remote-journal lifecycle coverage for explicit companion archive/remove."""

from __future__ import annotations

import json
from argparse import Namespace
from typing import Any

import pytest

from r4._cli import sessions

_SESSION_ID = "session-remote-lifecycle"


def _record(session_id: str = _SESSION_ID) -> dict[str, Any]:
    return {
        "id": session_id,
        "name": "remote companion",
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": "2026-01-01T00:00:00+00:00",
        "project_id": "",
        "endpoints": [],
        "message_count": 1,
        "archived_at": "",
        "messages": [],
        "metadata": {},
        "active_skills": [],
        "memory": {},
        "model": "",
        "venue": "frontend",
        "state": "active",
    }


class _FakeClient:
    def __init__(self) -> None:
        self.archive_calls: list[str] = []

    def companion_session_archive(self, session_id: str) -> None:
        self.archive_calls.append(session_id)


class _FakeStore:
    """A store double that materializes a row only for a successful pull."""

    def __init__(self, *, local: bool = False, outcome: str = "pulled", materialize: bool = True):
        self.record = _record() if local else None
        self.outcome = outcome
        self.materialize = materialize
        self.pull_calls: list[tuple[object, str]] = []
        self.archive_calls: list[str] = []
        self.delete_calls: list[tuple[str, object]] = []

    def get_session_record(self, session_id: str) -> dict[str, Any] | None:
        if self.record is None or session_id != _SESSION_ID:
            return None
        return self.record

    def pull_session(self, client: object, session_id: str) -> str:
        self.pull_calls.append((client, session_id))
        if self.outcome in ("pulled", "already-local") and self.materialize:
            self.record = _record(session_id)
        return self.outcome

    def archive(self, session_id: str) -> bool:
        self.archive_calls.append(session_id)
        if self.record is None:
            return False
        self.record["archived_at"] = "2026-01-02T00:00:00+00:00"
        return True

    def delete(self, session_id: str, client: object | None = None) -> str | None:
        self.delete_calls.append((session_id, client))
        if self.record is None:
            return None
        self.record = None
        return "deleted"


def _run(
    monkeypatch: pytest.MonkeyPatch,
    store: _FakeStore,
    verb: str,
    *,
    as_json: bool = False,
) -> tuple[int, _FakeClient]:
    client = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4.companion.session_store.CompanionSessionStore", lambda: store)
    args = Namespace(
        session_id=_SESSION_ID,
        kind="companion",
        older_than_days=None,
        as_json=as_json,
        yes=True,
    )
    handler = sessions._handle_archive if verb == "archive" else sessions._handle_remove
    return handler(args), client


def _empty_output(verb: str, as_json: bool) -> str:
    if as_json:
        return json.dumps({"results": []}, indent=2) + "\n"
    return f"No matching sessions to {verb}.\n"


@pytest.mark.parametrize("as_json", [False, True])
def test_archive_pulls_remote_only_companion(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    as_json: bool,
) -> None:
    store = _FakeStore()

    result, client = _run(monkeypatch, store, "archive", as_json=as_json)

    assert result == 0
    assert store.pull_calls == [(client, _SESSION_ID)]
    assert store.archive_calls == [_SESSION_ID]
    assert client.archive_calls == [_SESSION_ID]
    captured = capsys.readouterr()
    if as_json:
        assert json.loads(captured.out) == {
            "results": [{"kind": "companion", "id": _SESSION_ID, "archived": True}]
        }
    else:
        assert captured.out == f"Archived companion session {_SESSION_ID}\n"
    assert captured.err == ""


@pytest.mark.parametrize("as_json", [False, True])
def test_remove_pulls_remote_only_companion(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    as_json: bool,
) -> None:
    store = _FakeStore()

    result, client = _run(monkeypatch, store, "remove", as_json=as_json)

    assert result == 0
    assert store.pull_calls == [(client, _SESSION_ID)]
    assert store.delete_calls == [(_SESSION_ID, client)]
    captured = capsys.readouterr()
    if as_json:
        assert json.loads(captured.out) == {
            "results": [{"kind": "companion", "id": _SESSION_ID, "removed": True}]
        }
    else:
        assert captured.out == f"Removed companion session {_SESSION_ID}\n"
    assert captured.err == ""


@pytest.mark.parametrize("verb", ["archive", "remove"])
@pytest.mark.parametrize("outcome", ["not-found", "unavailable"])
@pytest.mark.parametrize("as_json", [False, True])
def test_failed_pull_keeps_existing_empty_result(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    outcome: str,
    as_json: bool,
) -> None:
    store = _FakeStore(outcome=outcome)

    result, client = _run(monkeypatch, store, verb, as_json=as_json)

    assert result == 0
    assert store.pull_calls == [(client, _SESSION_ID)]
    assert store.archive_calls == []
    assert store.delete_calls == []
    assert store.record is None
    captured = capsys.readouterr()
    assert captured.out == _empty_output(verb, as_json)
    assert captured.err == ""


@pytest.mark.parametrize("verb", ["archive", "remove"])
def test_local_companion_is_not_pulled(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
) -> None:
    store = _FakeStore(local=True)

    result, _client = _run(monkeypatch, store, verb)

    assert result == 0
    assert store.pull_calls == []
    assert len(store.archive_calls) + len(store.delete_calls) == 1
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("verb", ["archive", "remove"])
def test_successful_pull_still_requires_a_local_row(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
) -> None:
    store = _FakeStore(materialize=False)

    result, client = _run(monkeypatch, store, verb)

    assert result == 0
    assert store.pull_calls == [(client, _SESSION_ID)]
    assert store.archive_calls == []
    assert store.delete_calls == []
    assert capsys.readouterr().out == f"No matching sessions to {verb}.\n"
