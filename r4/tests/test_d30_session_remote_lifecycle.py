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


class _JournalClient(_FakeClient):
    """Return archived journal snapshots only when the server filter asks for them."""

    def __init__(self, snapshots: list[dict[str, Any]]) -> None:
        super().__init__()
        self.snapshots = snapshots
        self.get_calls: list[str] = []

    def get(self, path: str) -> dict[str, Any]:
        self.get_calls.append(path)
        include_archived = "include_archived=true" in path
        return {
            "snapshots": [
                snapshot
                for snapshot in self.snapshots
                if include_archived or not snapshot.get("archived_at")
            ]
        }


class _MalformedJournalClient(_FakeClient):
    def __init__(self, reply: Any) -> None:
        super().__init__()
        self.reply = reply
        self.get_calls: list[str] = []

    def get(self, path: str) -> Any:
        self.get_calls.append(path)
        return self.reply


class _ArchivedRemoteStore(_FakeStore):
    """Materialize an old archived record through the normal pull path."""

    def pull_session(self, client: object, session_id: str) -> str:
        outcome = super().pull_session(client, session_id)
        if self.record is not None:
            self.record.update(
                updated_at="2000-01-01T00:00:00+00:00",
                archived_at="2026-01-02T00:00:00+00:00",
                state="archived",
            )
        return outcome


def _archived_snapshot() -> dict[str, Any]:
    return {
        "session_id": _SESSION_ID,
        "name": "archived remote companion",
        "updated_at": "2000-01-01T00:00:00+00:00",
        "archived_at": "2026-01-02T00:00:00+00:00",
        "venue": "frontend",
        "state": "archived",
    }


def _list_args(*, include_archived: bool) -> Namespace:
    return Namespace(
        kind="companion",
        include_archived=include_archived,
        no_remote=False,
        limit=50,
        as_json=True,
        include_empty=True,
    )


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


def test_list_includes_archived_remote_only_rows(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    client = _JournalClient([_archived_snapshot()])
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(sessions, "_companion_rows", lambda: [])

    assert sessions._handle_list(_list_args(include_archived=False)) == 0
    assert json.loads(capsys.readouterr().out) == []

    assert sessions._handle_list(_list_args(include_archived=True)) == 0
    rows = json.loads(capsys.readouterr().out)
    assert [(row["id"], row["sync"], row["archived_at"]) for row in rows] == [
        (_SESSION_ID, "remote-only", "2026-01-02T00:00:00+00:00")
    ]
    assert ["include_archived=true" in path for path in client.get_calls] == [False, True]


@pytest.mark.parametrize(
    "reply",
    [
        [],
        {"snapshots": {"not": "a list"}},
        {"snapshots": [{"session_id": "remote-only"}, "not an object"]},
    ],
    ids=["non-object-reply", "non-list-snapshots", "non-object-row"],
)
def test_list_rejects_malformed_remote_snapshot_journal(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    reply: Any,
) -> None:
    client = _MalformedJournalClient(reply)
    local_row = _record("local-session")
    local_row["kind"] = "companion"
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr(sessions, "_companion_rows", lambda: [local_row])

    assert sessions._handle_list(_list_args(include_archived=False)) == 0

    captured = capsys.readouterr()
    assert captured.err == (
        "warning: remote session journal unreachable: malformed remote session journal response\n"
    )
    rows = json.loads(captured.out)
    assert [(row["id"], row["sync"]) for row in rows] == [("local-session", "local-only")]
    assert all(row["id"] != "remote-only" for row in rows)
    assert client.get_calls == ["/umrs/companion/sessions?limit=200"]


def test_remove_includes_archived_remote_only_targets(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    client = _JournalClient([_archived_snapshot()])
    store = _ArchivedRemoteStore()
    monkeypatch.setattr("r4.client.Client", lambda: client)
    monkeypatch.setattr("r4.companion.session_store.CompanionSessionStore", lambda: store)
    monkeypatch.setattr(sessions, "_companion_rows", lambda: [])
    args = Namespace(
        session_id=None,
        kind="companion",
        older_than_days=30,
        include_archived=False,
        no_remote=False,
        as_json=True,
        yes=True,
        limit=50,
        include_empty=True,
    )

    assert sessions._handle_remove(args) == 0

    assert client.get_calls == ["/umrs/companion/sessions?limit=200&include_archived=true"]
    assert store.pull_calls == [(client, _SESSION_ID)]
    assert store.delete_calls == [(_SESSION_ID, client)]
    assert json.loads(capsys.readouterr().out) == {
        "results": [{"kind": "companion", "id": _SESSION_ID, "removed": True}]
    }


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
@pytest.mark.parametrize("as_json", [False, True])
def test_not_found_pull_keeps_existing_empty_result(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    as_json: bool,
) -> None:
    store = _FakeStore(outcome="not-found")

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
@pytest.mark.parametrize("as_json", [False, True])
def test_explicit_remote_pull_failure_is_not_success(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    as_json: bool,
) -> None:
    store = _FakeStore(outcome="unavailable")

    result, client = _run(monkeypatch, store, verb, as_json=as_json)

    assert (result, store.pull_calls, store.archive_calls, store.delete_calls) == (
        2,
        [(client, _SESSION_ID)],
        [],
        [],
    )
    captured = capsys.readouterr()
    assert captured.err == (
        f"Session {_SESSION_ID} could not be pulled because the remote journal is unavailable; "
        "no local changes were made\n"
    )
    if as_json:
        assert json.loads(captured.out) == {"results": []}
    else:
        assert captured.out == ""


@pytest.mark.parametrize("verb", ["archive", "remove"])
@pytest.mark.parametrize("as_json", [False, True])
def test_explicit_remote_pull_without_local_row_fails(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    verb: str,
    as_json: bool,
) -> None:
    store = _FakeStore(materialize=False)

    result, client = _run(monkeypatch, store, verb, as_json=as_json)

    assert (result, store.pull_calls, store.archive_calls, store.delete_calls) == (
        2,
        [(client, _SESSION_ID)],
        [],
        [],
    )
    captured = capsys.readouterr()
    assert captured.err == (
        f"Session {_SESSION_ID} was pulled but failed to materialize a local session record; "
        "retry the pull and check the local session store\n"
    )
    if as_json:
        assert json.loads(captured.out) == {"results": []}
    else:
        assert captured.out == ""
