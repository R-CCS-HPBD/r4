"""Session lifecycle fixes from the 2026-11-23 harness bug hunt (items 14-19, 30).

14: bulk archive/remove by age leaves pinned rows (and, for remove, rows the
    user named) alone unless the id is given.
15: deleting a parent deletes its subagent child rows; orphans can be removed
    and are swept.
16/17: a live save keeps a conclude, a rename and an archive another command
    stored since the copy was loaded.
18: a fork starts unarchived and unmirrored; an existing --new-id fails cleanly.
19: a suspended (stale but alive) session is not pruned from the bus, and a
    pruned one re-registers on its next heartbeat.
30: a default skill the user turned off stays off on resume.
"""

from __future__ import annotations

import json
import os
import sqlite3
from argparse import Namespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from r4.companion import session_store as store_module
from r4.companion.session_bus import STALE_AFTER_SEC, LiveSession, SessionBus
from r4.companion.session_models import SessionMessage
from r4.companion.session_store import CompanionSessionStore


class _Config:
    profile = "default"
    gateway_url = ""
    project_id = ""
    model = "test-model"
    auto_retry = False


class _FakeClient:
    def __init__(self, *_a: Any, **_k: Any) -> None:
        self.config = _Config()
        self._config = _Config()

    def get(self, _path: str, **_kw: Any) -> Any:
        return {}

    def post(self, _path: str, json: Any = None, **_kw: Any) -> dict:
        return {"status": "ok"}


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> CompanionSessionStore:
    monkeypatch.setenv("R4_SESSION_SNAPSHOT", "off")
    monkeypatch.setenv("R4_SESSION_BUS_DIR", str(tmp_path / "bus"))
    store_module.set_snapshot_enabled(None)
    monkeypatch.setattr("r4.companion.session.DB_PATH", tmp_path / "sessions.db")
    monkeypatch.setattr("r4.client.Client", _FakeClient)
    return CompanionSessionStore(db_path=tmp_path / "sessions.db")


def _say(session: Any, text: str) -> None:
    session.messages.append(SessionMessage(role="user", content=text))
    session.messages.append(SessionMessage(role="assistant", content=f"re: {text}"))


def _stored(store: CompanionSessionStore, sid: str) -> tuple[str, dict[str, Any]]:
    with sqlite3.connect(store.db_path) as conn:
        name, raw = conn.execute(
            "SELECT name, metadata FROM sessions WHERE id = ?", (sid,)
        ).fetchone()
    return name, json.loads(raw)


def _ids(store: CompanionSessionStore) -> set[str]:
    with sqlite3.connect(store.db_path) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM sessions")}


def _age(store: CompanionSessionStore, sid: str, days: int) -> None:
    stamp = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    with sqlite3.connect(store.db_path) as conn:
        conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (stamp, sid))


def _session_with_talk(store: CompanionSessionStore, text: str = "hello") -> Any:
    session = store.create_session(_FakeClient())
    _say(session, text)
    store.save(session)
    return session


def _cli_args(**over: Any) -> Namespace:
    base = {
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


# -- 14: bulk actions by age -------------------------------------------------


def test_bulk_remove_by_age_keeps_pinned_and_named_sessions(store) -> None:
    from r4._cli.sessions import _handle_remove

    plain, pinned, named = (_session_with_talk(store, t) for t in ("a", "b", "c"))
    store.set_pinned(pinned.session_id, True)
    store.rename_record(named.session_id, "my analysis")
    for session in (plain, pinned, named):
        _age(store, session.session_id, 90)

    assert _handle_remove(_cli_args(older_than_days=30, yes=True)) == 0

    assert _ids(store) == {pinned.session_id, named.session_id}


def test_bulk_archive_by_age_keeps_pinned_sessions(store) -> None:
    from r4._cli.sessions import _handle_archive

    plain, pinned = _session_with_talk(store, "a"), _session_with_talk(store, "b")
    store.set_pinned(pinned.session_id, True)
    for session in (plain, pinned):
        _age(store, session.session_id, 90)

    assert _handle_archive(_cli_args(older_than_days=30)) == 0

    assert _stored(store, plain.session_id)[1].get("archived_at")
    assert not _stored(store, pinned.session_id)[1].get("archived_at")


def test_remove_by_id_still_removes_a_pinned_session(store) -> None:
    from r4._cli.sessions import _handle_remove

    pinned = _session_with_talk(store)
    store.set_pinned(pinned.session_id, True)

    assert _handle_remove(_cli_args(session_id=pinned.session_id)) == 0
    assert pinned.session_id not in _ids(store)


# -- 15: subagent child rows ---------------------------------------------------


def _child(store: CompanionSessionStore, child_id: str, parent_id: str) -> None:
    store.save_subagent(
        session_id=child_id,
        name=f"child {child_id}",
        model="m",
        messages=[{"role": "user", "content": "secret"}],
        metadata={
            "session_kind": "subagent",
            "parent_session_id": parent_id,
            "parent_agent_id": "agent-0",
            "agent_id": f"agent-{child_id}",
        },
    )


def test_deleting_a_parent_deletes_its_children_at_any_depth(store) -> None:
    parent, other = _session_with_talk(store, "p"), _session_with_talk(store, "o")
    _child(store, "child-1", parent.session_id)
    _child(store, "grandchild-1", "child-1")
    _child(store, "child-other", other.session_id)

    assert store.delete(parent.session_id) == "deleted"

    assert _ids(store) == {other.session_id, "child-other"}


def test_a_child_with_a_live_parent_is_refused_cleanly_by_the_cli(store, capsys) -> None:
    from r4._cli.sessions import _handle_remove

    parent = _session_with_talk(store)
    _child(store, "child-1", parent.session_id)

    assert _handle_remove(_cli_args(session_id="child-1")) == 1
    assert "remove its parent session" in capsys.readouterr().err
    assert "child-1" in _ids(store)


def _orphan(store: CompanionSessionStore) -> None:
    """A child left behind by a parent deleted before the cascade existed."""
    _child(store, "orphan-1", "gone-parent")


def test_an_orphaned_child_can_be_removed_by_id(store) -> None:
    from r4._cli.sessions import _handle_remove

    _orphan(store)
    assert _handle_remove(_cli_args(session_id="orphan-1")) == 0
    assert "orphan-1" not in _ids(store)


def test_the_retention_sweep_expires_orphaned_children(store) -> None:
    _orphan(store)
    later = datetime.now(timezone.utc) + timedelta(days=30)

    counters = store.sweep_retention(max_days=1, now=later)

    assert counters["deleted"] == 1
    assert "orphan-1" not in _ids(store)


# -- 16/17: user-owned fields survive a live save ------------------------------


def _live_and_other(store: CompanionSessionStore) -> tuple[Any, CompanionSessionStore]:
    live = _session_with_talk(store, "first")
    return live, CompanionSessionStore(db_path=store.db_path)


def test_a_conclude_from_another_process_survives_the_live_save(store) -> None:
    live, other = _live_and_other(store)
    assert other.set_state(live.session_id, "completed")

    _say(live, "second")
    store.save(live)

    assert _stored(store, live.session_id)[1].get("state") == "completed"
    assert live.metadata.get("state") == "completed"


def test_a_rename_from_another_command_survives_the_live_save(store) -> None:
    live, other = _live_and_other(store)
    assert other.rename_record(live.session_id, "Renamed")

    _say(live, "second")
    store.save(live)

    assert _stored(store, live.session_id)[0] == "Renamed"
    assert live.name == "Renamed"


def test_an_unarchive_elsewhere_is_not_undone_by_the_live_save(store) -> None:
    live = _session_with_talk(store)
    store.archive(live.session_id)
    loaded = store.load(live.session_id, _FakeClient())
    with sqlite3.connect(store.db_path) as conn:
        name, meta = _stored(store, live.session_id)
        meta.pop("archived_at")
        conn.execute(
            "UPDATE sessions SET metadata = ? WHERE id = ?", (json.dumps(meta), live.session_id)
        )

    _say(loaded, "more")
    store.save(loaded)

    assert not _stored(store, live.session_id)[1].get("archived_at")


def test_the_live_copys_own_rename_still_wins(store) -> None:
    live = _session_with_talk(store)
    live.name = "set in the console"
    store.save(live)
    _say(live, "again")
    store.save(live)

    assert _stored(store, live.session_id)[0] == "set in the console"


# -- 18: fork -------------------------------------------------------------------


def test_a_fork_of_an_archived_mirrored_session_is_a_fresh_visible_session(store) -> None:
    source = _session_with_talk(store)
    store._write_mirror_marker(source.session_id, "2026-11-01T00:00:00+00:00")
    store.archive(source.session_id)

    assert store.fork(source.session_id, "fork-1") is not None

    metadata = _stored(store, "fork-1")[1]
    assert not metadata.get("archived_at")
    assert "_mirror_marker" not in metadata
    assert "fork-1" in {row["id"] for row in store.list_sessions()}
    assert store.delete("fork-1") == "deleted"


def test_a_fork_onto_an_existing_id_fails_cleanly(store, capsys) -> None:
    from r4._cli.sessions import _handle_fork
    from r4.companion.session_store import SessionExistsError

    source = _session_with_talk(store)
    store.fork(source.session_id, "fork-1")

    with pytest.raises(SessionExistsError):
        store.fork(source.session_id, "fork-1")
    args = Namespace(session_id=source.session_id, new_id="fork-1", name="", from_turn="")
    assert _handle_fork(args) == 1
    assert "already exists" in capsys.readouterr().err


# -- 19: session bus -----------------------------------------------------------


def _bus_pair(tmp_path: Path, now: list[float], host_b: str = "here") -> tuple[SessionBus, ...]:
    root = tmp_path / "bus"
    a = SessionBus(root=root, host="here", clock=lambda: now[0])
    b = SessionBus(root=root, host=host_b, clock=lambda: now[0])
    a.register(LiveSession(session_id="sess-aaaaaaa1", name="a", pid=os.getpid(), host="here"))
    b.register(LiveSession(session_id="sess-bbbbbbb2", name="b", pid=os.getpid(), host=host_b))
    return a, b


def _entry_mtime(bus: SessionBus, sid: str) -> float:
    return os.path.getmtime(bus.root / "sessions" / f"{sid}.json")


def test_a_suspended_session_keeps_its_entry_and_inbox(tmp_path) -> None:
    now = [0.0]
    a, b = _bus_pair(tmp_path, now)
    now[0] = _entry_mtime(a, "sess-aaaaaaa1") + 1
    b.send(sender_id="sess-bbbbbbb2", sender_name="b", recipient_id="sess-aaaaaaa1", body="hi")
    now[0] += STALE_AFTER_SEC + 30  # A's process was stopped; it still exists

    assert "sess-aaaaaaa1" not in {e.session_id for e in b.live_sessions()}
    assert a.unread_count("sess-aaaaaaa1") == 1
    a.heartbeat("sess-aaaaaaa1")
    now[0] = _entry_mtime(a, "sess-aaaaaaa1") + 1
    assert "sess-aaaaaaa1" in {e.session_id for e in b.live_sessions()}


def test_a_pruned_entry_comes_back_on_the_next_heartbeat(tmp_path) -> None:
    now = [0.0]
    a, b = _bus_pair(tmp_path, now, host_b="elsewhere")  # pid unknowable from b's host
    now[0] = _entry_mtime(a, "sess-aaaaaaa1") + STALE_AFTER_SEC + 30
    peer = SessionBus(root=a.root, host="elsewhere", clock=lambda: now[0])
    peer.live_sessions()
    assert not (a.root / "sessions" / "sess-aaaaaaa1.json").exists()

    a.heartbeat("sess-aaaaaaa1")

    now[0] = _entry_mtime(a, "sess-aaaaaaa1") + 1
    assert "sess-aaaaaaa1" in {e.session_id for e in peer.live_sessions()}


# -- 30: skills on resume ---------------------------------------------------------


def test_a_default_skill_turned_off_stays_off_on_resume(store, monkeypatch) -> None:
    monkeypatch.setattr("r4.companion.tool_availability.platform_live", lambda _c: True)
    session = store.create_session(_FakeClient())
    if "umrs" not in session.skills._active:
        pytest.skip("the umrs default skill is not installed here")
    session.skills.deactivate("umrs")
    _say(session, "no platform today")
    store.save(session)

    resumed = store.load(session.session_id, _FakeClient())

    assert "umrs" not in resumed.skills._active


def test_a_skill_the_user_turned_off_stays_off_after_resume(store) -> None:
    """Hunt #29 re-review: the turn-off is saved with the session, so a
    keyword in the first message after a resume does not bring it back."""
    session = store.create_session(_FakeClient())
    session.skills.activate("code")
    session.skills.deactivate("code")
    _say(session, "coding off for now")
    store.save(session)

    resumed = store.load(session.session_id, _FakeClient())

    assert "code" in resumed.skills.user_disabled
    assert "code" not in resumed.skills.auto_activate("fix the bug in main.py")


def test_a_resume_does_not_turn_off_skills_the_user_left_alone(store, monkeypatch) -> None:
    """A default missing from the saved set only because the harness dropped
    it (offline platform, terminal profile) is not a user turn-off: keywords
    may still activate it after the resume."""
    monkeypatch.setattr("r4.companion.tool_availability.platform_live", lambda _c: True)
    session = store.create_session(_FakeClient())
    if "umrs" not in session.skills._active:
        pytest.skip("the umrs default skill is not installed here")
    session.skills.deactivate("umrs", by_user=False)
    _say(session, "hello")
    store.save(session)

    resumed = store.load(session.session_id, _FakeClient())

    assert "umrs" not in resumed.skills._active
    assert resumed.skills.user_disabled == frozenset()
