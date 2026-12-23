"""Exactly-once queued turns in the venue worker (ADR-057 D-8, slice SH-J3).

The worker used to ``pop`` a queued turn before running it: a worker that
died between the pop and the reply lost the turn, and a redelivered entry
ran twice. It now claims the turn, stamps ``metadata.queue_id`` on the turn
and its reply in the journal, and acks only after the reply is mirrored.

``ServerQueue`` mirrors the server's claim/ack/pop semantics (UMRS
``umrs_r4/api/_companion_queue_claim.py``) and ``Journal`` stands for the
mirrored snapshot a new attempt restores from.
"""

from __future__ import annotations

import copy
import itertools
from types import SimpleNamespace

import httpx

from r4.companion.session_models import SessionMessage
from r4.venue_rail import VenueRailClient, VenueRailError, claim_unsupported
from r4.venue_worker import QUEUE_TURN_ATTEMPT_CAP, VenueWorker, WorkerEnv


class _Crash(BaseException):
    """A worker process dying mid-turn (never caught by the turn's handler)."""


class ServerQueue:
    """The server's turn queue: claim leaves the entry queued until ack."""

    def __init__(self, entries: list[dict]):
        self.entries = [dict(e) for e in entries]
        self._claims = itertools.count(1)
        self.claims: list[str] = []
        self.acks: list[str] = []

    def claim(self) -> dict | None:
        if not self.entries:
            return None
        entry = self.entries[0]
        entry["claim_id"] = f"c-{next(self._claims)}"
        entry["attempts"] = int(entry.get("attempts") or 0) + 1
        self.claims.append(entry["id"])
        return dict(entry)

    def ack(self, queue_id: str, claim_id: str) -> dict:
        for index, entry in enumerate(self.entries):
            if entry["id"] == queue_id and entry.get("claim_id") == claim_id:
                del self.entries[index]
                self.acks.append(queue_id)
                return {"applied": True, "outcome": "acked"}
        return {"applied": False, "outcome": "absent"}

    def pop(self) -> dict | None:
        return self.entries.pop(0) if self.entries else None


class Journal:
    """The mirrored snapshot: the last saved copy of the session messages."""

    def __init__(self) -> None:
        self.messages: list[SessionMessage] = []

    def restore(self) -> list[SessionMessage]:
        return copy.deepcopy(self.messages)


class Rail:
    """Lease rail double over one ServerQueue (claim/ack, legacy pop)."""

    def __init__(self, queue: ServerQueue, *, fail_acks: int = 0):
        self.queue = queue
        self.fail_acks = fail_acks

    def get_settings(self):
        return {"session_id": "sess-1", "rev": 0, "settings": {}}

    def heartbeat(self, **_body):
        return {"ok": True}

    def put_snapshot(self, **_body):
        return {"status": "ok", "applied": True}

    def pop_queue(self):
        return self.queue.pop()

    def claim_queue(self):
        return self.queue.claim()

    def ack_queue(self, queue_id, claim_id):
        if self.fail_acks:
            self.fail_acks -= 1
            raise VenueRailError(0, "rail unreachable: ConnectError")
        return self.queue.ack(queue_id, claim_id)


class Session:
    """Appends the user row, fires the turn-start hook, then the reply."""

    def __init__(self, messages: list[SessionMessage], *, crash: bool = False):
        self.session_id = "sess-1"
        self.metadata = {"turn_seq": 0}
        self.messages = messages
        self.agent = SimpleNamespace(model="m")
        self.client = None
        self.bus_presence = None
        self._on_turn_started_hook = None
        self.crash = crash
        self.sent: list[str] = []

    def send(self, text, *, stream=False):
        del stream
        self.sent.append(text)
        self.messages.append(SessionMessage(role="user", content=text))
        if self._on_turn_started_hook:
            self._on_turn_started_hook("t")
        if self.crash:
            raise _Crash()
        self.messages.append(SessionMessage(role="assistant", content=f"re: {text}"))
        return "ok"


class Store:
    def __init__(self, journal: Journal):
        self.journal = journal

    def save(self, session):
        self.journal.messages = copy.deepcopy(session.messages)


def _worker(rail, session, journal: Journal) -> VenueWorker:
    env = WorkerEnv(
        session_id="sess-1",
        rail_url="http://egress:8081",
        token_file="/run/secrets/session_token",
        poll_sec=0,
        heartbeat_sec=1000,
        skip_selftest=True,
    )
    worker = VenueWorker(
        env,
        rail,
        token="tok-1",
        store=Store(journal),
        session_loader=lambda: session,
        clock=lambda: 0.0,
        sleep=lambda _s: None,
    )
    worker.bootstrap()
    return worker


def _turn(entry_id: str, content: str) -> dict:
    return {"id": entry_id, "content": content, "client_id": "tui", "added_at": "t"}


def _roles(journal: Journal) -> list[tuple[str, str]]:
    return [(m.role, m.content) for m in journal.messages]


def _dead_letter_rows(journal: Journal) -> list[SessionMessage]:
    return [m for m in journal.messages if m.metadata.get("dead_letter")]


def _assert_dead_letter(journal: Journal) -> None:
    assert len(journal.messages) == 2
    user, terminal = journal.messages
    assert (user.role, user.content, user.metadata["queue_id"]) == ("user", "poisoned", "q-a1")
    assert terminal.role == "assistant"
    assert "dead letter" in terminal.content.lower()
    assert terminal.metadata == {
        "queue_id": "q-a1",
        "outcome": "dead_letter",
        "dead_letter": True,
        "attempts": QUEUE_TURN_ATTEMPT_CAP,
    }


# ── the acceptance ─────────────────────────────────────────────────────────


def _crash_one_attempt(queue: ServerQueue, journal: Journal) -> None:
    dead = _worker(Rail(queue), Session(journal.restore(), crash=True), journal)
    try:
        dead.run_once()
    except _Crash:
        pass


def test_a_dead_attempt_leaves_its_turn_queued():
    queue = ServerQueue([_turn("q-a1", "fit the model")])
    journal = Journal()
    _crash_one_attempt(queue, journal)
    # The dead attempt mirrored its user row; the turn is still queued.
    assert _roles(journal) == [("user", "fit the model")]
    assert [e["id"] for e in queue.entries] == ["q-a1"]


def test_crash_between_claim_and_reply_reruns_once_with_one_turn_and_one_reply():
    queue = ServerQueue([_turn("q-a1", "fit the model")])
    journal = Journal()
    _crash_one_attempt(queue, journal)
    retry_session = Session(journal.restore())
    retry = _worker(Rail(queue), retry_session, journal)
    assert (retry.run_once(), retry.run_once()) == (True, False)
    assert retry_session.sent == ["fit the model"]
    assert (queue.claims, queue.acks) == (["q-a1", "q-a1"], ["q-a1"])
    assert _roles(journal) == [("user", "fit the model"), ("assistant", "re: fit the model")]
    assert [m.metadata.get("queue_id") for m in journal.messages] == ["q-a1", "q-a1"]


def test_a_redelivered_turn_whose_reply_is_journaled_is_skipped():
    queue = ServerQueue([_turn("q-a1", "once only")])
    journal = Journal()
    session = Session(journal.restore())
    # The first ack is lost: the server offers the same turn again.
    worker = _worker(Rail(queue, fail_acks=1), session, journal)
    assert worker.run_once() is True
    assert worker.run_once() is True
    assert worker.run_once() is False
    assert session.sent == ["once only"]
    assert queue.entries == [] and queue.acks == ["q-a1"]
    assert len(journal.messages) == 2


def test_a_duplicate_delivery_runs_the_turn_once():
    queue = ServerQueue([_turn("q-a1", "dup"), _turn("q-a1", "dup")])
    journal = Journal()
    session = Session(journal.restore())
    worker = _worker(Rail(queue), session, journal)
    while worker.run_once():
        pass
    assert session.sent == ["dup"]
    assert _roles(journal) == [("user", "dup"), ("assistant", "re: dup")]


def test_retries_below_the_attempt_cap_still_run_normally():
    queue = ServerQueue([_turn("q-a1", "retry me")])
    journal = Journal()
    for _ in range(QUEUE_TURN_ATTEMPT_CAP - 2):
        _crash_one_attempt(queue, journal)
    session = Session(journal.restore())
    worker = _worker(Rail(queue), session, journal)
    assert worker.run_once() is True
    assert session.sent == ["retry me"]
    assert _roles(journal) == [("user", "retry me"), ("assistant", "re: retry me")]
    assert queue.acks == ["q-a1"]


def test_the_attempt_cap_dead_letters_without_running_and_preserves_the_user_turn():
    queue = ServerQueue([_turn("q-a1", "poisoned")])
    journal = Journal()
    for _ in range(QUEUE_TURN_ATTEMPT_CAP - 1):
        _crash_one_attempt(queue, journal)
    session = Session(journal.restore())
    rail = Rail(queue, fail_acks=1)
    worker = _worker(rail, session, journal)
    assert worker.run_once() is True
    assert session.sent == []
    assert (len(queue.entries), queue.acks) == (1, [])
    _assert_dead_letter(journal)

    # A failed ack leaves a real redelivery; it cannot add another reply.
    redelivery = _worker(Rail(queue), Session(journal.restore()), journal)
    assert redelivery.run_once() is True
    assert redelivery.run_once() is False
    assert (len(_dead_letter_rows(journal)), queue.entries, queue.acks) == (1, [], ["q-a1"])


def test_a_dead_letter_ack_waits_for_a_healthy_mirror():
    queue = ServerQueue([_turn("q-a1", "poisoned")])
    journal = Journal()
    for _ in range(QUEUE_TURN_ATTEMPT_CAP - 1):
        _crash_one_attempt(queue, journal)
    store = DegradedStore(journal, failures=1)
    session = Session(journal.restore())
    worker = _worker_on(store, Rail(queue), session)
    assert worker.run_once() is False
    assert (queue.acks, len(queue.entries)) == ([], 1)
    assert _roles(journal) == [("user", "poisoned")]
    assert _dead_letter_rows(journal) == []
    assert worker.run_once() is True
    assert (queue.entries, queue.acks, len(_dead_letter_rows(journal)), session.sent) == (
        [],
        ["q-a1"],
        1,
        [],
    )


# ── legacy servers and the rail client ─────────────────────────────────────


def test_a_server_without_claim_falls_back_to_pop_without_dedup():
    class OldRail(Rail):
        def claim_queue(self):
            raise VenueRailError(404, "Not Found")

    queue = ServerQueue([_turn("q-1", "a"), _turn("q-1", "b")])
    journal = Journal()
    session = Session(journal.restore())
    worker = _worker(OldRail(queue), session, journal)
    while worker.run_once():
        pass
    # q-<n> ids repeat on an old server: they never key a skip.
    assert session.sent == ["a", "b"]
    assert worker._legacy_pop is True and queue.acks == []


def test_claim_unsupported_only_for_an_untyped_missing_route():
    assert claim_unsupported(VenueRailError(404, "Not Found"))
    assert claim_unsupported(VenueRailError(405, "Method Not Allowed"))
    typed = VenueRailError(404, "snapshot not found", code="companionsessions.not_found")
    assert not claim_unsupported(typed)
    assert not claim_unsupported(VenueRailError(401, "lease_revoked"))


def test_rail_client_claim_and_ack_paths_and_bodies():
    seen: list[tuple[str, bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, request.content))
        if request.url.path.endswith("/claim"):
            front = {"id": "q-a1", "content": "hi", "claim_id": "c-1"}
            return httpx.Response(200, json={"applied": True, "front": front, "queue": []})
        return httpx.Response(200, json={"applied": True, "outcome": "acked", "queue": []})

    rail = VenueRailClient(
        "http://egress:8081", "sess-1", "tok-1", transport=httpx.MockTransport(handler)
    )
    assert rail.claim_queue()["claim_id"] == "c-1"
    assert rail.ack_queue("q-a1", "c-1")["outcome"] == "acked"
    base = "/umrs/companion/sessions/sess-1/rail/queue"
    assert [path for path, _ in seen] == [f"{base}/claim", f"{base}/ack"]
    assert seen[1][1] == b'{"queue_id":"q-a1","claim_id":"c-1"}'


# ── ack only what the journal holds (review SH-J3, 2026-11-27) ─────────────


class DegradedStore(Store):
    """A store whose rail mirror fails ``failures`` times (save never raises)."""

    def __init__(self, journal: Journal, *, failures: int):
        super().__init__(journal)
        self.failures = failures
        self.mode = "unwired"

    def save(self, session):
        if self.failures:
            self.failures -= 1
            self.mode = "degraded"
            return
        super().save(session)
        self.mode = "mirrored"

    def sync_status(self):
        return {"mode": self.mode}


def _worker_on(store: Store, rail: Rail, session: Session) -> VenueWorker:
    worker = _worker(rail, session, store.journal)
    worker.store = store
    return worker


def test_a_turn_whose_reply_did_not_reach_the_journal_is_not_acked():
    queue = ServerQueue([_turn("q-a1", "keep me")])
    journal = Journal()
    store = DegradedStore(journal, failures=2)  # turn-start and post-turn saves fail
    worker = _worker_on(store, Rail(queue), Session(journal.restore()))
    assert worker.run_once() is False  # not acked: the loop backs off, not spins
    # Nothing was journaled, so the turn must stay queued for the next attempt.
    assert journal.messages == []
    assert [e["id"] for e in queue.entries] == ["q-a1"] and queue.acks == []


def test_an_unmirrored_reply_is_mirrored_before_the_redelivery_is_acked():
    queue = ServerQueue([_turn("q-a1", "keep me")])
    journal = Journal()
    store = DegradedStore(journal, failures=2)
    session = Session(journal.restore())
    worker = _worker_on(store, Rail(queue), session)
    worker.run_once()
    assert worker.run_once() is True  # the rail is back: mirror, then ack
    assert session.sent == ["keep me"]
    assert _roles(journal) == [("user", "keep me"), ("assistant", "re: keep me")]
    assert queue.entries == [] and queue.acks == ["q-a1"]


def test_a_post_turn_save_that_raises_leaves_the_turn_queued():
    class RaisingStore(Store):
        def save(self, session):
            raise RuntimeError("store unavailable")

    queue = ServerQueue([_turn("q-a1", "keep me")])
    journal = Journal()
    worker = _worker_on(RaisingStore(journal), Rail(queue), Session(journal.restore()))
    assert worker.run_once() is False
    assert queue.acks == [] and [e["id"] for e in queue.entries] == ["q-a1"]
