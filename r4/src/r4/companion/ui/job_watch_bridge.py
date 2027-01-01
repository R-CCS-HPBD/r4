"""Idle job-completion notifications for the companion JSON-lines bridge.

This is deliberately a *view* of :class:`r4.companion.job_watch.JobWatch`,
not another consumer of the UMRS event feed.  The agent's ``drain()`` still
owns pending events and their ``<job-notification>`` note.  While the bridge
is idle this watcher polls the same watch through its non-consuming
``pending()`` seam and emits only small, deduplicated ``job_notification``
lines for the active top-level session.

No result bodies, job output, credentials, or durable state cross this
boundary.  A later TUI change can use the line to wake its agent; this module
never starts a turn itself (ADR-105 D-5 / ADR-104).
"""

from __future__ import annotations

import atexit
import logging
import threading
import time
from collections.abc import Callable
from typing import Any

from ..job_watch import job_watch_for

logger = logging.getLogger(__name__)

POLL_EVERY_SEC = 2.0
JOB_EVENT_KINDS = frozenset({"job.succeeded", "job.failed", "job.cancelled", "job.lost"})
MAX_BACKOFF_SEC = 30.0
MAX_EMITTED_KEYS = 256
MAX_ID_CHARS = 160
MAX_STATUS_CHARS = 32
_TERMINAL_STATUSES = frozenset({"succeeded", "failed", "cancelled", "lost", "completed"})


class JobWatchBridge:
    """Poll one active session's ``JobWatch`` without consuming its events.

    ``clock`` and ``wait`` are injectable so tests can drive the watcher with
    a fake clock and an event, never a real sleep.  ``tick()`` is public both
    for that deterministic driving and for embedders that already own a
    scheduler; the normal bridge uses :meth:`start` and its daemon thread.
    """

    def __init__(
        self,
        emit: Callable[[dict[str, Any]], Any],
        *,
        session_getter: Callable[[], Any] | None = None,
        idle: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
        wait: Callable[[float], Any] | None = None,
        poll_interval: float = POLL_EVERY_SEC,
        max_backoff: float = MAX_BACKOFF_SEC,
    ) -> None:
        self._emit = emit
        self._session_getter = session_getter or (lambda: self._session)
        self._idle = idle or (lambda: True)
        self._clock = clock
        self._wait = wait
        self._poll_interval = max(0.0, float(poll_interval))
        self._max_backoff = max(self._poll_interval, float(max_backoff))
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._session: Any = None
        self._session_id = ""
        self._watch: Any = None
        self._emitted: set[tuple[str, ...]] = set()
        self._failures = 0
        self._next_poll = 0.0
        self._backoff_until = 0.0
        self._detached = False

    def attach(self, session: Any) -> None:
        """Select the active top-level session, or ``None`` for no session."""
        sid = str(getattr(session, "session_id", "") or "")
        with self._lock:
            if sid != self._session_id:
                self._emitted.clear()
            self._session = session
            self._session_id = sid
            self._watch = None
            self._failures = 0
            self._next_poll = 0.0

    def start(self) -> None:
        """Start the idle watcher once; repeated starts are harmless."""
        with self._lock:
            if self._thread is not None:
                return
            self._detached = False
            self._stop.clear()
            thread = threading.Thread(
                target=self._run,
                daemon=True,
                name="r4-job-watch-bridge",
            )
            self._thread = thread
        thread.start()

    def detach(self) -> None:
        """Stop polling and prevent a late feed result from emitting a line."""
        with self._lock:
            self._detached = True
            self._session = None
            self._session_id = ""
            self._watch = None
            self._emitted.clear()
            self._stop.set()
            thread = self._thread
            self._thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def stop(self) -> None:
        """Alias for :meth:`detach` for owners with a stop-style lifecycle."""
        self.detach()

    def _run(self) -> None:
        while not self._stop.is_set():
            self.tick()
            if self._stop.is_set():
                return
            delay = max(0.0, self._next_poll - self._clock())
            waiter = self._wait or self._stop.wait
            waiter(delay)

    @staticmethod
    def _bounded(value: Any, limit: int) -> str:
        return str(value or "").strip()[:limit]

    def _schedule(self, delay: float) -> None:
        self._next_poll = self._clock() + max(0.0, delay)

    def _backoff(self) -> None:
        self._failures = min(self._failures + 1, 8)
        delay = min(self._max_backoff, self._poll_interval * (2 ** (self._failures - 1)))
        delay = max(self._poll_interval, delay)
        self._backoff_until = self._clock() + delay
        self._schedule(delay)

    def _current_session(self) -> Any:
        try:
            session = self._session_getter()
        except Exception as exc:  # a closing bridge must fail quiet
            logger.debug("job watch session lookup failed: %s", exc)
            return None
        with self._lock:
            if session is not self._session:
                sid = str(getattr(session, "session_id", "") or "")
                if sid != self._session_id:
                    self._emitted.clear()
                self._session = session
                self._session_id = sid
                self._watch = None
            return session

    def _watch_for(self, session: Any) -> Any:
        with self._lock:
            if self._watch is not None:
                return self._watch
        client = getattr(session, "client", None)
        if client is None:
            return None
        try:
            watch = job_watch_for(client)
        except Exception as exc:  # a partial client has no usable feed
            logger.debug("job watch setup failed: %s", exc)
            return None
        with self._lock:
            if self._detached or self._session is not session:
                return None
            self._watch = watch
            return watch

    def _idle_now(self) -> bool:
        try:
            return bool(self._idle())
        except Exception as exc:  # fail closed: never emit into a busy turn
            logger.debug("job watch idle check failed: %s", exc)
            return False

    @staticmethod
    def _event_parts(event: Any) -> tuple[str, dict[str, Any]] | None:
        if not isinstance(event, dict):
            return None
        kind = str(event.get("kind") or "")
        detail = event.get("detail")
        if kind not in JOB_EVENT_KINDS or not isinstance(detail, dict):
            return None
        return kind, detail

    def _watched_ids(self, detail: dict[str, Any], watched: set[str]) -> tuple[str, str]:
        job_id = self._bounded(detail.get("job_id"), MAX_ID_CHARS)
        execution_id = self._bounded(detail.get("execution_id"), MAX_ID_CHARS)
        return (
            job_id if job_id in watched else "",
            execution_id if execution_id in watched else "",
        )

    @staticmethod
    def _payload(sid: str, status: str, job_id: str, execution_id: str) -> dict[str, Any]:
        payload: dict[str, Any] = {"session_id": sid, "status": status}
        if job_id:
            payload["job_id"] = job_id
        if execution_id:
            payload["execution_id"] = execution_id
        return payload

    @classmethod
    def _with_cancel_state(cls, payload: dict[str, Any], detail: dict[str, Any]) -> dict[str, Any]:
        """Pass on how far a cancel got (ADR-139 D-5), as the event names it,
        so the console need not show a request as the end. No key when the
        event names no state (an older server, an event that is no cancel)."""
        cancel_state = cls._bounded(detail.get("cancel_state"), MAX_STATUS_CHARS)
        return {**payload, "cancel_state": cancel_state} if cancel_state else payload

    def _line_for(
        self,
        session: Any,
        event: Any,
        watched: set[str],
    ) -> tuple[dict[str, Any], tuple[str, ...]] | None:
        parts = self._event_parts(event)
        if parts is None:
            return None
        kind, detail = parts
        sid = self._bounded(getattr(session, "session_id", ""), MAX_ID_CHARS)
        event_session = self._bounded(detail.get("session_id"), MAX_ID_CHARS)
        if not sid or (event_session and event_session != sid):
            return None
        job_id, execution_id = self._watched_ids(detail, watched)
        if not job_id and not execution_id:
            return None
        status = self._bounded(detail.get("status"), MAX_STATUS_CHARS).lower()
        if status not in _TERMINAL_STATUSES:
            status = kind.rsplit(".", 1)[-1]
        payload = self._with_cancel_state(self._payload(sid, status, job_id, execution_id), detail)
        event_id = self._bounded(event.get("id"), MAX_ID_CHARS)
        key = (sid, event_id, job_id, execution_id, status)
        return {"job_notification": payload}, key

    def _emit_once(
        self,
        session: Any,
        line: dict[str, Any],
        key: tuple[str, ...],
    ) -> dict[str, Any] | None:
        with self._lock:
            if self._detached or self._session is not session or key in self._emitted:
                return None
            if not self._idle_now():
                return None
            if len(self._emitted) >= MAX_EMITTED_KEYS:
                self._emitted.pop()
            self._emitted.add(key)
        try:
            self._emit(line)
        except Exception as exc:  # a closed stdout must not kill the watcher
            logger.debug("job notification emit failed: %s", exc)
            return None
        return line

    def _pending(self, watch: Any) -> tuple[list[dict[str, Any]], set[str]] | None:
        try:
            with self._lock:
                session_id = self._session_id
            events = watch.pending(session_id or None)
            watched = watch.pending_watching(session_id or None)
        except Exception as exc:  # feed/transport failure: bounded backoff
            self._backoff()
            logger.debug("job watch idle poll failed: %s", exc)
            return None
        self._failures = 0
        self._backoff_until = 0.0
        return events or [], watched

    def _emit_events(
        self, session: Any, events: list[dict[str, Any]], watched: set[str]
    ) -> list[dict[str, Any]]:
        emitted = []
        for event in events:
            candidate = self._line_for(session, event, watched)
            if candidate is not None:
                line, key = candidate
                emitted_line = self._emit_once(session, line, key)
                if emitted_line is not None:
                    emitted.append(emitted_line)
        return emitted

    def tick(self) -> list[dict[str, Any]]:
        """Poll once if due and emit newly seen terminal watched events."""
        now = self._clock()
        if now < self._backoff_until:
            self._schedule(self._backoff_until - now)
            return []
        session = None
        if not self._stop.is_set() and not self._detached and self._idle_now():
            session = self._current_session()
        watch = self._watch_for(session) if session is not None else None
        pending = self._pending(watch) if watch is not None else None
        emitted = self._emit_events(session, *pending) if pending is not None else []
        if self._clock() < self._backoff_until:
            self._schedule(self._backoff_until - self._clock())
        else:
            self._schedule(self._poll_interval)
        return emitted


def start_job_watch_bridge(server: Any) -> JobWatchBridge:
    """Create and start the bridge's idle watcher from ``main()``."""
    attachment = JobWatchBridge(
        server._emit_line,
        session_getter=lambda: server.__dict__.get("_session"),
        idle=lambda: server.__dict__.get("_active_turn_cancel") is None,
    )
    server._job_watch_attachment = attachment
    session = server.__dict__.get("_session")
    if session is not None:
        attachment.attach(session)
    attachment.start()
    atexit.register(attachment.detach)
    return attachment


def attach_job_watch_session(server: Any, session: Any) -> None:
    """Point the watcher at a newly active top-level session."""
    attachment = server.__dict__.get("_job_watch_attachment")
    if attachment is not None:
        attachment.attach(session)


def detach_job_watch_bridge(server: Any) -> None:
    """Stop the watcher at bridge shutdown (idempotent)."""
    attachment = server.__dict__.pop("_job_watch_attachment", None)
    if attachment is not None:
        attachment.detach()
