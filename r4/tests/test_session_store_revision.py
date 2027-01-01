"""The r4 store speaks the journal revision CAS (ADR-057 D-6/D-7, lane SH-J2).

A fake journal implements the UMRS contract of umrs#154 (migration 0143):
a PUT with ``base_revision`` applies only on the stored revision, else the
typed 409 ``companionsessions.revision_conflict`` with the current revision
in ``x-companion-session-revision``; a PUT without it keeps the legacy
marker last-writer-wins. ``revisions=False`` plays a server before 0143.

Acceptance (decision record 2026-11-24, SH-J2): two stores, one base → one
409, the loser copied, no message lost; a server without revisions → legacy
bodies; offline then a moved journal → conflict copy.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from r4.companion import session_store as store_mod
from r4.companion.journal_revision import (
    MIRROR_REVISION_KEY,
    REVISION_CONFLICT_CODE,
    is_revision_conflict,
    metadata_revision,
    newer_revision,
    reply_revision,
    with_base_revision,
)
from r4.companion.session_store import CompanionSessionStore
from r4.errors import APIError
from r4.venue_rail import VenueRailClient, VenueRailError
from r4.venue_worker import VenueWorker

SID = "sess-rev"

# ── fake journal ──────────────────────────────────────────────────────────


class FakeJournal:
    """The UMRS snapshot journal's CAS contract, in memory."""

    def __init__(self, *, revisions: bool = True) -> None:
        self.revisions = revisions
        self.rows: dict[str, dict[str, Any]] = {}
        self.puts: list[dict[str, Any]] = []
        self.conflicts = 0

    def answer(self, sid: str, body: dict[str, Any]) -> tuple[int, dict[str, Any], dict[str, str]]:
        """(status, json, headers) for one snapshot PUT."""
        self.puts.append(dict(body))
        row = self.rows.get(sid)
        current = int(row["revision"]) if row else 0
        base = body.get("base_revision") if self.revisions else None
        if base is not None and base != current:
            return self._conflict(base, current)
        if base is None and self._legacy_older(row, body):
            return 200, self._reply(False, current), {}
        self._write(sid, body, current + 1)
        return 200, self._reply(True, current + 1), {}

    def _conflict(self, base: int, current: int) -> tuple[int, dict[str, Any], dict[str, str]]:
        self.conflicts += 1
        headers = {
            "x-platform-error-code": REVISION_CONFLICT_CODE,
            "x-companion-session-revision": str(current),
        }
        return 409, {"message": f"revision conflict: base {base}"}, headers

    @staticmethod
    def _legacy_older(row: dict[str, Any] | None, body: dict[str, Any]) -> bool:
        """Legacy LWW: the stored marker is newer than the write's."""
        return bool(row) and row["updated_at"] > str(body.get("updated_at") or "")

    def _write(self, sid: str, body: dict[str, Any], revision: int) -> None:
        self.rows[sid] = {
            "name": body.get("name", ""),
            "payload": body.get("payload", ""),
            "updated_at": body.get("updated_at", ""),
            "venue": body.get("venue") or "local",
            "state": body.get("state", ""),
            "revision": revision,
        }

    def _reply(self, applied: bool, revision: int) -> dict[str, Any]:
        reply: dict[str, Any] = {"status": "ok", "applied": applied}
        if self.revisions:
            reply["revision"] = revision
        return reply

    def detail(self, sid: str) -> dict[str, Any]:
        row = self.rows.get(sid)
        if row is None:
            return {}
        out = {"session_id": sid, **row}
        if not self.revisions:
            out.pop("revision")
        return out

    def summaries(self) -> list[dict[str, Any]]:
        out = []
        for sid in self.rows:
            detail = self.detail(sid)
            detail.pop("payload")
            out.append(detail)
        return out

    def messages(self, sid: str) -> list[str]:
        payload = json.loads(self.rows[sid]["payload"])
        return [m["content"] for m in json.loads(payload["messages"])]


class FakeClient:
    """The owner route: ``post``/``get`` like ``r4.client.Client``."""

    def __init__(self, journal: FakeJournal) -> None:
        self.journal = journal
        self.offline = False

    def post(self, path: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
        if self.offline:
            raise ConnectionError("journal unreachable")
        sid = path.rstrip("/").split("/")[-2]
        status, body, headers = self.journal.answer(sid, dict(json or {}))
        if status == 409:
            raise APIError(
                body["message"],
                status_code=409,
                error_code=headers["x-platform-error-code"],
            )
        return body

    def get(self, path: str, **_kw: Any) -> dict[str, Any]:
        if self.offline:
            raise ConnectionError("journal unreachable")
        tail = path.rstrip("/").split("/companion/sessions")[-1]
        if not tail:
            return {"snapshots": self.journal.summaries()}
        return self.journal.detail(tail.strip("/"))


def _rail_handler(journal: FakeJournal):
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content or b"{}")
        status, payload, headers = journal.answer(SID, body)
        return httpx.Response(status, json=payload, headers=headers)

    return handler


# ── sessions ──────────────────────────────────────────────────────────────


def _message(text: str) -> SimpleNamespace:
    return SimpleNamespace(role="user", content=text, timestamp="", metadata={})


def _session(client: Any, texts: list[str], updated_at: str, **extra: Any) -> SimpleNamespace:
    session = SimpleNamespace(
        session_id=SID,
        name="Revision demo",
        created_at="2026-11-27T09:00:00+00:00",
        updated_at=updated_at,
        messages=[_message(t) for t in texts],
        metadata=dict(extra.pop("metadata", {})),
        client=client,
        skills=SimpleNamespace(_active=set()),
        context=SimpleNamespace(_memory={}),
        agent=SimpleNamespace(model="m1"),
        **extra,
    )
    session._sync_metadata_usage_state = lambda: None
    return session


def _live(store: CompanionSessionStore, client: Any, add: str, updated_at: str) -> SimpleNamespace:
    """A console's live copy of the stored row, with one new message."""
    row = store.raw_row(SID)
    assert row is not None
    texts = [m["content"] for m in json.loads(row["messages"])] + [add]
    return _session(
        client,
        texts,
        updated_at,
        metadata=json.loads(row["metadata"]),
        _store_revision=int(row["revision"]),
    )


def _row_texts(store: CompanionSessionStore, sid: str) -> list[str]:
    row = store.raw_row(sid)
    assert row is not None
    return [m["content"] for m in json.loads(row["messages"])]


def _row_metadata(store: CompanionSessionStore, sid: str) -> dict[str, Any]:
    row = store.raw_row(sid)
    assert row is not None
    return json.loads(row["metadata"])


def _conflict_copy_count(store: CompanionSessionStore, sid: str) -> int:
    with store._conn() as conn:
        rows = conn.execute("SELECT metadata FROM sessions WHERE id <> ?", (sid,)).fetchall()
    return sum(json.loads(raw).get("conflict_copy_of") == sid for (raw,) in rows)


def _assert_failed_adoption(
    store: CompanionSessionStore,
    before: dict[str, Any] | None,
    counters: dict[str, int] | None,
    adoption_path: str,
) -> None:
    assert counters is not None
    assert (counters["failed"], counters["adopted"], counters["skipped"]) == (1, 0, 0)
    assert counters["conflicts"] == int(adoption_path == "conflict")
    assert counters.get("conflict_copies", 0) == int(adoption_path == "conflict")
    assert store.raw_row(SID) == before
    assert _conflict_copy_count(store, SID) == int(adoption_path == "conflict")


def _override_detail(client: FakeClient, detail: dict[str, Any]) -> Any:
    original_get = client.get

    def get(path: str, **kwargs: Any) -> Any:
        if path == f"/umrs/companion/sessions/{SID}":
            return detail
        return original_get(path, **kwargs)

    client.get = get
    return original_get


@pytest.fixture(autouse=True)
def _mirror_on():
    store_mod.set_snapshot_enabled(True)
    yield
    store_mod.set_snapshot_enabled(None)


def _store(tmp_path: Path, name: str) -> CompanionSessionStore:
    return CompanionSessionStore(db_path=tmp_path / f"{name}.db")


def _seeded(tmp_path: Path, journal: FakeJournal) -> tuple[Any, Any, FakeClient]:
    """Store A created and mirrored the session; store B pulled it (one base)."""
    client = FakeClient(journal)
    a, b = _store(tmp_path, "a"), _store(tmp_path, "b")
    a.save(_session(client, ["hello"], "2026-11-27T10:00:00+00:00"))
    assert b.pull_session(client, SID) == "pulled"
    return a, b, client


# ── pure vocabulary (implemented in the seam commit) ──────────────────────


def test_reply_revision_reads_only_non_negative_ints() -> None:
    assert reply_revision({"revision": 3}) == 3
    assert reply_revision({"revision": 0}) == 0
    for bad in ({}, {"revision": "3"}, {"revision": True}, {"revision": -1}, None, [1]):
        assert reply_revision(bad) is None


def test_metadata_revision_and_body() -> None:
    assert metadata_revision({MIRROR_REVISION_KEY: 4}) == 4
    assert metadata_revision({}) is None
    assert metadata_revision("x") is None
    body = {"name": "n"}
    assert with_base_revision(body, None) == {"name": "n"}
    assert with_base_revision(body, 0) == {"name": "n", "base_revision": 0}
    assert body == {"name": "n"}


def test_newer_revision() -> None:
    assert newer_revision(None, None) is None
    assert newer_revision(2, None) == 2
    assert newer_revision(None, 5) == 5
    assert newer_revision(7, 5) == 7


def test_only_the_typed_409_is_a_revision_conflict() -> None:
    assert is_revision_conflict(APIError("x", status_code=409, error_code=REVISION_CONFLICT_CODE))
    assert is_revision_conflict(VenueRailError(409, "x", code=REVISION_CONFLICT_CODE))
    assert not is_revision_conflict(
        APIError("x", status_code=409, error_code="companionvenue.conflict")
    )
    assert not is_revision_conflict(
        APIError("x", status_code=500, error_code=REVISION_CONFLICT_CODE)
    )
    assert not is_revision_conflict(RuntimeError("409"))


# ── feature detection and the base (runs on the seam commit) ──────────────


def test_first_put_is_legacy_then_cas(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, _b, client = _seeded(tmp_path, journal)
    assert "base_revision" not in journal.puts[0]
    assert _row_metadata(a, SID)[MIRROR_REVISION_KEY] == 1
    a.save(_live(a, client, "next", "2026-11-27T10:01:00+00:00"))
    assert journal.puts[-1]["base_revision"] == 1
    assert journal.rows[SID]["revision"] == 2
    assert _row_metadata(a, SID)[MIRROR_REVISION_KEY] == 2
    assert a.sync_status()["mode"] == "mirrored"


def test_pulled_row_records_the_journal_revision(tmp_path: Path) -> None:
    _a, b, _client = _seeded(tmp_path, FakeJournal())
    assert _row_metadata(b, SID)[MIRROR_REVISION_KEY] == 1


def test_server_without_revisions_stays_legacy(tmp_path: Path) -> None:
    journal = FakeJournal(revisions=False)
    a, b, client = _seeded(tmp_path, journal)
    a.save(_live(a, client, "a2", "2026-11-27T10:01:00+00:00"))
    b.save(_live(b, client, "b2", "2026-11-27T10:02:00+00:00"))
    assert all("base_revision" not in put for put in journal.puts)
    assert MIRROR_REVISION_KEY not in _row_metadata(a, SID)
    assert MIRROR_REVISION_KEY not in _row_metadata(b, SID)
    # Reconcile keeps the marker pass (the revision helpers are never asked).
    assert a.reconcile(client) is not None


def test_refused_legacy_write_never_records_the_server_revision(tmp_path: Path) -> None:
    journal = FakeJournal()
    client = FakeClient(journal)
    a = _store(tmp_path, "a")
    journal.rows[SID] = {
        "name": "n",
        "payload": "{}",
        "updated_at": "2026-11-27T23:00:00+00:00",
        "venue": "local",
        "state": "",
        "revision": 9,
    }
    a.save(_session(client, ["older"], "2026-11-27T10:00:00+00:00"))
    assert a.sync_status()["journal_newer"] is True
    assert MIRROR_REVISION_KEY not in _row_metadata(a, SID)


def test_other_409_keeps_no_copy(tmp_path: Path) -> None:
    a = _store(tmp_path, "a")

    class Refusing:
        def post(self, *_a: Any, **_kw: Any) -> Any:
            raise APIError("conflict", status_code=409, error_code="companionvenue.conflict")

    a.save(_session(Refusing(), ["x"], "2026-11-27T10:00:00+00:00"))
    status = a.sync_status()
    assert status["mode"] == "degraded"
    assert not status["journal_newer"]
    assert len(a.list_sessions()) == 1


def test_fork_does_not_inherit_the_journal_base(tmp_path: Path) -> None:
    a, _b, _client = _seeded(tmp_path, FakeJournal())
    assert MIRROR_REVISION_KEY in store_mod._FORK_RESET_KEYS
    assert _row_metadata(a, SID)[MIRROR_REVISION_KEY] == 1


def test_rail_poster_forwards_the_base() -> None:
    calls: list[dict[str, Any]] = []
    worker = SimpleNamespace(rail=SimpleNamespace(put_snapshot=lambda **kw: calls.append(kw) or {}))
    VenueWorker._rail_poster(worker, "/ignored", json={"name": "n", "base_revision": 3})
    VenueWorker._rail_poster(worker, "/ignored", json={"name": "n"})
    assert calls[0]["base_revision"] == 3
    assert calls[1]["base_revision"] is None


# ── acceptance (needs the sh-j2 tasks) ────────────────────────────────────


def _raced(tmp_path: Path) -> tuple[FakeJournal, Any, FakeClient]:
    """Stores A and B loaded at one base; A saved first, then B (stale base)."""
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    live_b = _live(b, client, "from B", "2026-11-27T10:02:00+00:00")
    a.save(_live(a, client, "from A", "2026-11-27T10:01:00+00:00"))
    b.save(live_b)
    return journal, b, client


def test_two_stores_one_base_get_one_409_and_the_first_write_stays(tmp_path: Path) -> None:
    journal, b, _client = _raced(tmp_path)
    assert journal.conflicts == 1
    assert journal.messages(SID) == ["hello", "from A"]
    assert b.sync_status()["journal_newer"] is True


def test_the_loser_is_copied_as_a_fresh_local_session(tmp_path: Path) -> None:
    _journal, b, _client = _raced(tmp_path)
    copy_id = b.sync_status()["conflict_copy"]
    assert copy_id not in ("", SID)
    assert _row_texts(b, copy_id) == ["hello", "from B"]
    copy_meta = _row_metadata(b, copy_id)
    assert copy_meta["conflict_copy_of"] == SID
    assert MIRROR_REVISION_KEY not in copy_meta


def test_after_adoption_the_loser_store_writes_on_the_new_base(tmp_path: Path) -> None:
    journal, b, client = _raced(tmp_path)
    copy_id = b.sync_status()["conflict_copy"]
    # The caller adopts the journal row (server wins); its revision is the base.
    assert b.adopt_remote_detail(SID, client.get(f"/umrs/companion/sessions/{SID}"))
    assert _row_metadata(b, SID)[MIRROR_REVISION_KEY] == 2
    b.save(_live(b, client, "B again", "2026-11-27T10:03:00+00:00"))
    assert journal.messages(SID) == ["hello", "from A", "B again"]
    assert journal.conflicts == 1
    # No message lost: every turn is in the journal or in the copy.
    every = set(journal.messages(SID)) | set(_row_texts(b, copy_id))
    assert {"hello", "from A", "from B", "B again"} <= every


def test_repeated_stale_save_keeps_one_copy(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    a.save(_live(a, client, "from A", "2026-11-27T10:01:00+00:00"))
    live_b = _live(b, client, "from B", "2026-11-27T10:02:00+00:00")
    b.save(live_b)
    first = b.sync_status()["conflict_copy"]
    b.save(live_b)
    assert b.sync_status()["conflict_copy"] == first
    assert len(b.list_sessions()) == 2


def _offline_then_moved(tmp_path: Path) -> tuple[FakeJournal, Any, dict[str, int] | None]:
    """A saves offline (with the NEWER timestamp: the legacy pass would
    re-upload it over B's turn), B writes revision 2, A reconciles."""
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    client.offline = True
    a.save(_live(a, client, "offline A", "2026-11-27T12:00:00+00:00"))
    client.offline = False
    b.save(_live(b, client, "from B", "2026-11-27T11:00:00+00:00"))
    return journal, a, a.reconcile(client)


def test_offline_then_moved_journal_counts_one_conflict_copy(tmp_path: Path) -> None:
    journal, a, counters = _offline_then_moved(tmp_path)
    assert counters is not None
    assert (counters["conflicts"], counters["conflict_copies"]) == (1, 1)
    assert journal.messages(SID) == ["hello", "from B"]
    assert _row_texts(a, SID) == ["hello", "from B"]
    assert _row_metadata(a, SID)[MIRROR_REVISION_KEY] == 2


def test_offline_then_moved_journal_keeps_the_offline_turn(tmp_path: Path) -> None:
    _journal, a, _counters = _offline_then_moved(tmp_path)
    entry = _row_metadata(a, SID)["_mirror_conflicts"][-1]
    assert entry["winner"] == "server"
    assert _row_texts(a, entry["conflict_copy"]) == ["hello", "offline A"]


def test_reconcile_adopts_when_only_the_journal_moved(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    b.save(_live(b, client, "from B", "2026-11-27T09:30:00+00:00"))
    counters = a.reconcile(client)
    assert counters is not None
    assert counters["adopted"] == 1
    assert counters["conflicts"] == 0
    assert _row_texts(a, SID) == ["hello", "from B"]


@pytest.mark.parametrize("adoption_path", ["clean", "revision", "conflict"])
@pytest.mark.parametrize(
    "bad_detail",
    [{}, {"session_id": SID}, {"session_id": SID, "payload": "{"}],
    ids=["missing", "missing-payload", "malformed"],
)
def test_reconcile_counts_failed_remote_adoption_and_preserves_local_row(
    tmp_path: Path, adoption_path: str, bad_detail: dict[str, Any]
) -> None:
    journal = FakeJournal(revisions=adoption_path != "clean")
    a, b, client = _seeded(tmp_path, journal)
    if adoption_path == "conflict":
        client.offline = True
        a.save(_live(a, client, "offline A", "2026-11-27T10:15:00+00:00"))
        client.offline = False
    b.save(_live(b, client, "from B", "2026-11-27T10:30:00+00:00"))
    before = a.raw_row(SID)
    original_get = _override_detail(client, bad_detail)
    first = a.reconcile(client)

    _assert_failed_adoption(a, before, first, adoption_path)

    client.get = original_get
    retry = a.reconcile(client)

    assert retry is not None
    assert (retry["failed"], retry["adopted"]) == (0, 1)
    assert _row_texts(a, SID) == ["hello", "from B"]


def test_reconcile_reuploads_with_the_base_when_only_local_moved(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, _b, client = _seeded(tmp_path, journal)
    client.offline = True
    a.save(_live(a, client, "offline A", "2026-11-27T10:05:00+00:00"))
    client.offline = False
    counters = a.reconcile(client)
    assert counters is not None
    assert counters["reuploaded"] == 1
    assert journal.puts[-1]["base_revision"] == 1
    assert journal.messages(SID) == ["hello", "offline A"]
    assert _row_metadata(a, SID)[MIRROR_REVISION_KEY] == 2


def test_reconcile_skips_when_nothing_moved(tmp_path: Path) -> None:
    a, _b, client = _seeded(tmp_path, FakeJournal())
    counters = a.reconcile(client)
    assert counters is not None
    assert counters["skipped"] == 1


def test_state_change_catches_up_by_revision(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    # B's write carries an OLDER marker than A's row: only the revision shows it.
    b.save(_live(b, client, "from B", "2026-11-27T09:30:00+00:00"))
    a.set_mirror_poster(client.post, client)
    a.set_state(SID, "stopped")
    assert _row_texts(a, SID) == ["hello", "from B"]
    assert journal.conflicts == 0
    assert journal.rows[SID]["state"] == "stopped"


def test_rail_stale_base_gets_409_and_keeps_the_worker_copy(tmp_path: Path) -> None:
    journal = FakeJournal()
    a, _b, client = _seeded(tmp_path, journal)
    rail = VenueRailClient(
        "http://rail.test", SID, "tok", transport=httpx.MockTransport(_rail_handler(journal))
    )
    worker = SimpleNamespace(rail=rail)
    w = _store(tmp_path, "worker")
    assert w.adopt_remote_detail(SID, client.get(f"/umrs/companion/sessions/{SID}"))
    w.set_mirror_poster(
        lambda url, json=None, **kw: VenueWorker._rail_poster(worker, url, json=json), None
    )
    a.save(_live(a, client, "owner turn", "2026-11-27T10:01:00+00:00"))
    w.save(_live(w, None, "worker turn", "2026-11-27T10:02:00+00:00"))

    assert journal.puts[-1]["base_revision"] == 1
    assert journal.conflicts == 1
    status = w.sync_status()
    assert status["journal_newer"] is True
    assert _row_texts(w, status["conflict_copy"]) == ["hello", "worker turn"]
    assert journal.messages(SID) == ["hello", "owner turn"]


# ── adversarial: try to lose a message (integration, 2026-11-27) ──────────


def _copies_of(store: CompanionSessionStore, sid: str) -> list[str]:
    ids = [str(row["id"]) for row in store.list_sessions()]
    return [i for i in ids if i != sid and _row_metadata(store, i).get("conflict_copy_of") == sid]


def _every_text(store: CompanionSessionStore, journal: FakeJournal) -> set[str]:
    texts = set(journal.messages(SID))
    for row in store.list_sessions():
        texts |= set(_row_texts(store, str(row["id"])))
    return texts


def _offline_turn_then_b(tmp_path: Path, at: str) -> tuple[FakeJournal, Any, FakeClient]:
    """A saves "offline A" offline, then B moves the journal to revision 2."""
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    client.offline = True
    a.save(_live(a, client, "offline A", at))
    client.offline = False
    b.save(_live(b, client, "from B", "2026-11-27T11:00:00+00:00"))
    return journal, a, client


def test_state_change_never_adopts_over_unsynced_local_turns(tmp_path: Path) -> None:
    """Offline turn on A, B moves the journal, A stops it online: the catch-up
    adoption must keep A's offline turn (a loser copy), never drop it."""
    journal, a, client = _offline_turn_then_b(tmp_path, "2026-11-27T12:00:00+00:00")
    a.set_mirror_poster(client.post, client)
    a.set_state(SID, "stopped")
    assert {"hello", "offline A", "from B"} <= _every_text(a, journal)
    assert _row_texts(a, SID) == ["hello", "from B"]
    (copy_id,) = _copies_of(a, SID)
    assert _row_texts(a, copy_id) == ["hello", "offline A"]


def test_409_storm_keeps_one_growing_copy(tmp_path: Path) -> None:
    """A console that keeps saving on a stale base (nobody adopts) gets a 409
    per save: one loser copy that grows, not one copy per turn."""
    journal = FakeJournal()
    a, b, client = _seeded(tmp_path, journal)
    a.save(_live(a, client, "from A", "2026-11-27T10:01:00+00:00"))
    for n in range(3):
        b.save(_live(b, client, f"B{n}", f"2026-11-27T10:0{n + 2}:00+00:00"))
    assert journal.conflicts == 3
    (copy_id,) = _copies_of(b, SID)
    assert _row_texts(b, copy_id) == ["hello", "B0", "B1", "B2"]
    assert b.sync_status()["conflict_copy"] == copy_id
    assert journal.messages(SID) == ["hello", "from A"]


def test_crash_after_copy_before_adoption_reuses_the_copy(tmp_path: Path) -> None:
    """The 409 copy is written, the process dies before any adoption: a
    restarted store reconciles to the journal row with that one copy."""
    journal, b, client = _raced(tmp_path)
    first = b.sync_status()["conflict_copy"]
    restarted = _store(tmp_path, "b")
    counters = restarted.reconcile(client)
    assert counters is not None
    assert counters["adopted"] == 1
    assert _copies_of(restarted, SID) == [first]
    assert _row_texts(restarted, SID) == ["hello", "from A"]
    assert _row_metadata(restarted, SID)[MIRROR_REVISION_KEY] == 2
    assert {"from A", "from B"} <= _every_text(restarted, journal)


def test_reconcile_copy_then_detail_unreachable_retries_with_one_copy(tmp_path: Path) -> None:
    """Both moved, the copy is written but the detail read (the adoption half)
    fails: the row stays, and the next pass adopts reusing that one copy."""
    _journal, a, client = _offline_turn_then_b(tmp_path, "2026-11-27T12:00:00+00:00")
    real_get = client.get

    def list_only(path: str, **kw: Any) -> dict[str, Any]:
        if path.rstrip("/").endswith(SID):
            raise ConnectionError("detail unreachable")
        return real_get(path, **kw)

    client.get = list_only  # type: ignore[method-assign]
    a.reconcile(client)
    assert _row_texts(a, SID) == ["hello", "offline A"]
    client.get = real_get  # type: ignore[method-assign]
    a.reconcile(client)
    (copy_id,) = _copies_of(a, SID)
    assert _row_texts(a, copy_id) == ["hello", "offline A"]
    assert _row_texts(a, SID) == ["hello", "from B"]


def test_offline_turn_then_online_save_on_a_moved_journal_keeps_both(tmp_path: Path) -> None:
    journal, a, client = _offline_turn_then_b(tmp_path, "2026-11-27T10:01:00+00:00")
    a.save(_live(a, client, "online A", "2026-11-27T12:03:00+00:00"))
    status = a.sync_status()
    assert status["journal_newer"] is True
    assert _row_texts(a, status["conflict_copy"]) == ["hello", "offline A", "online A"]
    assert a.adopt_newer_journal(SimpleNamespace(session_id=SID), client) is not None
    assert _row_texts(a, SID) == ["hello", "from B"]
    assert {"offline A", "online A", "from B"} <= _every_text(a, journal)


def test_server_rolled_back_to_legacy_keeps_writing_through(tmp_path: Path) -> None:
    """A row mirrored at a revision, then a server without revisions: the
    stray base_revision is ignored and saves keep landing."""
    journal = FakeJournal()
    a, _b, client = _seeded(tmp_path, journal)
    journal.revisions = False
    a.save(_live(a, client, "after rollback", "2026-11-27T10:05:00+00:00"))
    assert a.sync_status()["mode"] == "mirrored"
    assert journal.messages(SID) == ["hello", "after rollback"]
    assert a.reconcile(client) is not None
    assert _row_texts(a, SID) == ["hello", "after rollback"]
