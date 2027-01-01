"""Empty console starts stay out of session listings (lane C, 2026-11-23).

``initialize`` saves the fresh session before the user says anything, so
every console launch without a resume left a "0 msgs" row in ``r4 session
list``, ``/sessions`` and the console picker. The row is kept (resume by id,
tab restore, the journal mirror and the remote venue worker name it); the
listings hide it until it holds a message or something the user chose.
"""

from __future__ import annotations

import json
import threading
from argparse import Namespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from r4.companion import session_store as store_module
from r4.companion.session_models import SessionMessage
from r4.companion.session_store import CompanionSessionStore, is_empty_draft


class _Config:
    profile = "default"
    gateway_url = "http://gw.test"
    project_id = "proj-x"
    model = "test-model"
    auto_retry = False


class _FakeClient:
    """Config + scripted journal GETs; POSTs are recorded and accepted."""

    def __init__(self, snapshots: list[dict[str, Any]] | None = None, *_a: Any, **_k: Any):
        self.config = _Config()
        self._config = _Config()
        self._snapshots = snapshots or []

    def post(self, _path: str, json: Any = None, **_kw: Any) -> dict:
        return {"status": "ok", "applied": True}

    def get(self, path: str, **_kw: Any) -> Any:
        if path.startswith("/umrs/companion/sessions?"):
            return {"snapshots": self._snapshots}
        return {}


class _RemotePruneClient:
    """Scripted summary/detail journal with the existing delete verb."""

    def __init__(self, sessions: dict[str, dict[str, Any]]):
        self.config = _Config()
        self._config = _Config()
        self._sessions = sessions
        self.detail_calls: list[str] = []
        self.delete_calls: list[str] = []

    def get(self, path: str, **_kw: Any) -> Any:
        if path.startswith("/umrs/companion/sessions?"):
            return {
                "snapshots": [
                    {
                        "session_id": sid,
                        "name": payload["name"],
                        "updated_at": payload["updated_at"],
                        "revision": 1,
                    }
                    for sid, payload in self._sessions.items()
                ]
            }
        sid = path.rsplit("/", 1)[-1]
        payload = self._sessions.get(sid)
        if payload is None:
            return {}
        self.detail_calls.append(sid)
        return {
            "session_id": sid,
            "name": payload["name"],
            "payload": json.dumps(payload),
            "updated_at": payload["updated_at"],
            "revision": 1,
        }

    def delete(self, path: str, **_kw: Any) -> dict[str, Any]:
        self.delete_calls.append(path)
        return {"status": "ok", "deleted": True}


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> CompanionSessionStore:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    store_module.set_snapshot_enabled(None)
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    return CompanionSessionStore(db_path=tmp_path / "sessions.db")


def _cli_args(**over: Any) -> Namespace:
    base = {
        "session_subcommand": "list",
        "session_id": None,
        "kind": "companion",
        "endpoint": None,
        "project": None,
        "venue": None,
        "state": None,
        "no_remote": True,
        "include_archived": False,
        "include_empty": False,
        "limit": 50,
        "older_than_days": None,
        "yes": False,
        "as_json": False,
    }
    base.update(over)
    return Namespace(**base)


def _cli_ids(**over: Any) -> list[str]:
    from r4._cli.sessions import _collect_rows

    return [row["id"] for row in _collect_rows(_cli_args(**over))]


def _start_bridge(store: CompanionSessionStore, client: Any = None):
    """A console start: initialize({}) and wait for its background save."""
    from r4.companion.ui.bridge_server import CompanionBridgeServer

    server = CompanionBridgeServer(client=client or _FakeClient(), store=store)
    server.initialize({})
    for thread in threading.enumerate():
        if thread.name == "bridge-init-save":
            thread.join(timeout=10)
    return server


def _send_one_message(store: CompanionSessionStore, session: Any) -> None:
    """What a turn leaves behind: a user message, saved."""
    session.messages.append(SessionMessage(role="user", content="hello there"))
    store.save(session)


def test_fresh_bridge_start_lists_nothing(store: CompanionSessionStore) -> None:
    server = _start_bridge(store)

    assert store.get_session_record(server.session.session_id) is not None  # row kept
    assert store.list_sessions() == []
    assert server.list_sessions({"no_remote": True})["sessions"] == []
    assert _cli_ids() == []


def test_start_then_one_message_lists_exactly_one(store: CompanionSessionStore) -> None:
    server = _start_bridge(store)
    _send_one_message(store, server.session)

    sid = server.session.session_id
    assert [row["id"] for row in store.list_sessions()] == [sid]
    assert [row["id"] for row in server.list_sessions({"no_remote": True})["sessions"]] == [sid]
    assert _cli_ids() == [sid]


def test_include_empty_shows_the_draft(store: CompanionSessionStore) -> None:
    server = _start_bridge(store)
    sid = server.session.session_id

    assert [row["id"] for row in store.list_sessions(include_empty=True)] == [sid]
    listed = server.list_sessions({"no_remote": True, "include_empty": True})["sessions"]
    assert [row["id"] for row in listed] == [sid]
    assert _cli_ids(include_empty=True) == [sid]


def test_resume_by_id_still_loads_the_draft(store: CompanionSessionStore) -> None:
    first = _start_bridge(store)
    sid = first.session.session_id
    from r4.companion.ui.bridge_server import CompanionBridgeServer

    second = CompanionBridgeServer(client=_FakeClient(), store=store)
    second.initialize({"session_id": sid})
    assert second.session.session_id == sid
    assert second.load_session({"session_id": sid})["session"]["id"] == sid


def test_mirrored_draft_does_not_return_as_remote_only(
    store: CompanionSessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    server = _start_bridge(store)
    sid = server.session.session_id
    snapshot = {"session_id": sid, "name": "x", "updated_at": "", "venue": "local"}
    server._client = _FakeClient([snapshot])

    listing = server.list_sessions({"limit": 50})
    assert listing["remote_available"] is True
    assert listing["sessions"] == []

    monkeypatch.setattr("r4.client.Client", lambda *a, **k: _FakeClient([snapshot]))
    assert _cli_ids(no_remote=False) == []


@pytest.mark.parametrize(
    ("name", "metadata", "pinned"),
    [
        ("my notes", {}, None),  # renamed
        ("Session 2026-11-23 10:00", {}, "2026-11-23T10:00:00"),  # pinned
        ("Session 2026-11-23 10:00", {"project_id": "p1"}, None),  # project bound
        ("Session 2026-11-23 10:00", {"venue": "frontend"}, None),  # remote venue
        ("Session 2026-11-23 10:00", {"state": "completed"}, None),  # concluded
        ("Session 2026-11-23 10:00", {"system_prompt_override": "be terse"}, None),
        ("Session 2026-11-23 10:00", {"chat_queue": ["queued prompt"]}, None),
        ("Session 2026-11-23 10:00", {"sandbox": {"mode": "on"}}, None),
    ],
)
def test_user_choices_keep_an_empty_session_visible(
    name: str, metadata: dict[str, Any], pinned: Any
) -> None:
    assert not is_empty_draft(name, 0, metadata, pinned)


def test_launch_presets_and_an_empty_queue_are_not_user_choices() -> None:
    presets = {"web_access": {"mode": "default_off"}, "interaction_mode": "chat", "chat_queue": []}
    assert is_empty_draft("Session 2026-11-23 10:00", 0, presets, None)


def test_system_prompt_set_before_first_message_stays_listed(
    store: CompanionSessionStore,
) -> None:
    session = store.create_session(_FakeClient())
    session.metadata["system_prompt_override"] = "answer in Japanese"
    store.save(session)
    assert [row["id"] for row in store.list_sessions()] == [session.session_id]


def test_profile_project_stamp_is_not_a_user_choice() -> None:
    stamped = {"config": {"project_id": "proj-x"}, "venue": "local"}
    assert is_empty_draft("Session 2026-11-23 10:00", 0, stamped, None)


def test_pinned_empty_session_stays_listed(store: CompanionSessionStore) -> None:
    session = store.create_session(_FakeClient())
    store.set_pinned(session.session_id, True)
    assert [row["id"] for row in store.list_sessions()] == [session.session_id]


def _age(store: CompanionSessionStore, session_id: str, days: int) -> None:
    stamp = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    with store._conn() as conn:
        conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (stamp, session_id))


def test_prune_removes_only_old_empty_drafts(
    store: CompanionSessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4._cli.sessions import _handle_prune

    monkeypatch.setattr("r4.client.Client", _FakeClient)
    old_draft = store.create_session(_FakeClient())
    new_draft = store.create_session(_FakeClient())
    old_named = store.create_session(_FakeClient(), name="kept on purpose")
    for sid in (old_draft.session_id, old_named.session_id):
        _age(store, sid, 30)

    assert _handle_prune(_cli_args(session_subcommand="prune")) == 0
    assert store.get_session_record(old_draft.session_id) is not None  # dry run

    assert _handle_prune(_cli_args(session_subcommand="prune", yes=True)) == 0
    assert store.get_session_record(old_draft.session_id) is None
    assert store.get_session_record(new_draft.session_id) is not None
    assert store.get_session_record(old_named.session_id) is not None


def test_prune_refuses_an_age_below_one_day(store: CompanionSessionStore) -> None:
    from r4._cli.sessions import _handle_prune

    draft = store.create_session(_FakeClient())
    _age(store, draft.session_id, 30)

    assert _handle_prune(_cli_args(session_subcommand="prune", older_than_days=0, yes=True)) == 2
    assert store.get_session_record(draft.session_id) is not None


def test_prune_skips_a_draft_whose_console_is_live(
    store: CompanionSessionStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import os

    from r4._cli.sessions import _handle_prune
    from r4.companion.session_bus import LiveSession, SessionBus

    monkeypatch.setenv("R4_SESSION_BUS_DIR", str(tmp_path / "bus"))
    live = store.create_session(_FakeClient())
    idle = store.create_session(_FakeClient())
    for sid in (live.session_id, idle.session_id):
        _age(store, sid, 30)
    bus = SessionBus()
    bus.register(LiveSession(session_id=live.session_id, pid=os.getpid(), host=bus.host))

    assert _handle_prune(_cli_args(session_subcommand="prune", yes=True)) == 0
    assert store.get_session_record(live.session_id) is not None
    assert store.get_session_record(idle.session_id) is None


def _remote_draft_payload(session_id: str, **overrides: Any) -> dict[str, Any]:
    updated_at = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    payload = {
        "id": session_id,
        "name": "Session 2026-11-23 10:00",
        "created_at": updated_at,
        "updated_at": updated_at,
        "messages": [],
        "active_skills": [],
        "memory": {},
        "metadata": {},
        "model": "",
    }
    payload.update(overrides)
    return payload


def test_prune_removes_remote_only_empty_draft(
    store: CompanionSessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4._cli.sessions import _handle_prune

    session_id = "remote-empty-draft"
    client = _RemotePruneClient({session_id: _remote_draft_payload(session_id)})
    monkeypatch.setattr("r4.client.Client", lambda *a, **k: client)

    assert _handle_prune(_cli_args(session_subcommand="prune", no_remote=False, yes=True)) == 0
    assert client.detail_calls == [session_id]
    assert client.delete_calls == [f"/umrs/companion/sessions/{session_id}"]
    assert store.get_session_record(session_id) is None


def test_prune_pulls_but_keeps_remote_only_non_empty_drafts(
    store: CompanionSessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    from r4._cli.sessions import _handle_prune

    with_messages = "remote-with-messages"
    with_metadata = "remote-with-user-metadata"
    client = _RemotePruneClient(
        {
            with_messages: _remote_draft_payload(
                with_messages, messages=[{"role": "user", "content": "keep me"}]
            ),
            with_metadata: _remote_draft_payload(
                with_metadata, metadata={"project_id": "chosen-project"}
            ),
        }
    )
    monkeypatch.setattr("r4.client.Client", lambda *a, **k: client)

    assert _handle_prune(_cli_args(session_subcommand="prune", no_remote=False, yes=True)) == 0
    assert client.detail_calls == [with_messages, with_metadata]
    assert client.delete_calls == []
    assert store.get_session_record(with_messages) is not None
    assert store.get_session_record(with_metadata) is not None
