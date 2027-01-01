"""The sessions of one ``r4 web`` (lane UX-W3; the mount).

A session is one bridge process (a :class:`~r4.web_local.link.BridgeLink`),
the ring of its ops and their fold. The hub only wires them; every rule
lives in those modules.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone

from r4.web_local.fold import SnapshotFold
from r4.web_local.link import BridgeLink
from r4.web_local.ring import OpRing
from r4.web_local.seam import (
    ARCHIVE_TIMEOUT_S,
    CREATE_TIMEOUT_S,
    RING_CAPACITY,
    BridgeChannel,
    CreateParams,
    HubError,
    LocalSession,
    Op,
    Rec,
)

LineSink = Callable[[object], None]
ExitSink = Callable[["int | None"], None]
Spawn = Callable[[LineSink, ExitSink], BridgeChannel]
"""``spawn(on_line, on_exit)`` starts a bridge whose output lines go to
``on_line`` (from a reader thread) and whose end calls ``on_exit(code)``."""

_STATE_OF_RUN = {"working": "ongoing", "needs_you": "ongoing", "error": "error"}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat()


class HubSession:
    """One session: link, ring and fold. Implements ``seam.LocalSession``."""

    def __init__(self, clock: Callable[[], int], capacity: int = RING_CAPACITY) -> None:
        self.ring = OpRing(capacity)
        self.fold = SnapshotFold()
        self.link: BridgeLink | None = None
        self._clock = clock
        self._sid = ""
        self._archived_at = ""
        # One bridge run's ops: a client's id of an earlier run never resumes.
        self._epoch = secrets.token_hex(6)
        self.updated_at = clock()
        # The bridge reader thread writes the fold; request threads read it.
        self._fold_lock = threading.Lock()

    # -- the link's sink ------------------------------------------------------

    def publish(self, ops: list[Op]) -> None:
        """Ops of the link: folded, then kept in the ring. Ops of another
        session id than the first snapshot's are dropped. Holds the fold
        lock, so a reader never sees the fold half-way through an op."""
        with self._fold_lock:
            for op in ops:
                self._keep(op)
            self.updated_at = self._clock()

    def _keep(self, op: Op) -> None:
        """Fold and keep one op of this session; the caller holds the fold lock."""
        if not self._sid and op.get("op") == "session.snapshot":
            self._sid = str(op.get("sid") or "")
        if op.get("sid") != self._sid:
            return
        self.fold.apply(op)
        self.ring.append(op)

    def _require_link(self) -> BridgeLink:
        if self.link is None:
            raise HubError(409, "session_closed", "the session has no bridge")
        return self.link

    # -- LocalSession ---------------------------------------------------------

    @property
    def sid(self) -> str:
        return self._sid

    @property
    def epoch(self) -> str:
        return self._epoch

    @property
    def closed(self) -> bool:
        return self.ring.closed

    def initial(self, last_event_id: int | None) -> list[Op]:
        with self._fold_lock:
            read = self.ring.since(last_event_id)
            if read.complete:
                return read.ops
            snapshot = self.fold.snapshot(self._clock())
        return [snapshot] if snapshot is not None else []

    def wait_after(self, seq: int, timeout: float) -> list[Op]:
        return self.ring.wait_after(seq, timeout)

    def row(self) -> Rec:
        with self._fold_lock:
            session = self.fold.session() or {}
            archived_at = self._archived_at
        run = str(session.get("state") or "idle")
        state = "stopped" if self.closed else _STATE_OF_RUN.get(run, "ongoing")
        return {
            "session_id": self._sid,
            "name": str(session.get("title") or ""),
            "updated_at": _iso(self.updated_at),
            "venue": "local",
            "state": state,
            "archived_at": archived_at,
            "revision": 0,
        }

    def send_text(self, text: str) -> str:
        return self._require_link().send_text(text)

    def clear_queue(self) -> int:
        return self._require_link().clear_queue()

    def answer_approval(self, approval_id: str, decision: str) -> bool:
        return self._require_link().answer_approval(approval_id, decision)

    def answer_question(self, question_id: str, answer: str | None) -> bool:
        return self._require_link().answer_question(question_id, answer)

    def cancel(self) -> bool:
        return self._require_link().cancel()

    def archive(self, timeout: float = ARCHIVE_TIMEOUT_S) -> Rec:
        result = self._require_link().archive(self._sid, timeout=timeout)
        if result.get("archived") is not True:
            raise HubError(502, "archive_failed", "bridge did not archive the session")
        with self._fold_lock:
            archived_at = self._clock()
            self._archived_at = _iso(archived_at)
            self.updated_at = archived_at
        return result


class LocalHub:
    """Sessions by id. Implements ``seam.SessionHub``."""

    def __init__(
        self,
        spawn: Spawn,
        *,
        clock: Callable[[], int] = _now_ms,
        create_timeout: float = CREATE_TIMEOUT_S,
        capacity: int = RING_CAPACITY,
    ) -> None:
        self._spawn = spawn
        self._clock = clock
        self._timeout = create_timeout
        self._capacity = capacity
        self._lock = threading.Lock()
        self._sessions: dict[str, HubSession] = {}
        self._channels: dict[str, BridgeChannel] = {}

    def _exit_sink(self, session: HubSession) -> ExitSink:
        def on_exit(code: int | None) -> None:
            if session.link is not None:
                session.link.on_exit(code)
            session.ring.close()

        return on_exit

    def _start(self, params: CreateParams) -> tuple[HubSession, BridgeChannel]:
        session = HubSession(self._clock, self._capacity)
        holder: list[BridgeLink] = []

        def on_line(raw: object) -> None:
            if holder:
                holder[0].on_line(raw)

        channel = self._spawn(on_line, self._exit_sink(session))
        link = BridgeLink(channel, session.publish, clock=self._clock)
        holder.append(link)
        session.link = link
        init: Rec = {key: value for key, value in vars(params).items() if value}
        link.start(init)
        return session, channel

    def create(self, params: CreateParams) -> LocalSession:
        try:
            session, channel = self._start(params)
        except OSError as exc:
            raise HubError(503, "bridge_unavailable", f"cannot start the bridge: {exc}") from exc
        link = session.link
        assert link is not None
        if not link.ready.wait(self._timeout) or not link.sid:
            channel.close()
            message = link.error or "the bridge did not answer initialize in time"
            raise HubError(503, "bridge_unavailable", message)
        with self._lock:
            self._sessions[session.sid] = session
            self._channels[session.sid] = channel
        return session

    def get(self, sid: str) -> LocalSession | None:
        with self._lock:
            return self._sessions.get(sid)

    def sessions(self) -> list[LocalSession]:
        with self._lock:
            rows = list(self._sessions.values())
        rows.sort(key=lambda s: s.updated_at, reverse=True)
        return list(rows)

    def close(self, sid: str) -> bool:
        with self._lock:
            session = self._sessions.pop(sid, None)
            channel = self._channels.pop(sid, None)
        if session is None:
            return False
        if channel is not None:
            channel.close()
        session.ring.close()
        return True

    def close_all(self) -> None:
        with self._lock:
            sids = list(self._sessions)
        for sid in sids:
            self.close(sid)
