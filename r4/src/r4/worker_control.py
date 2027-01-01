"""What reaches a running ``r4 worker`` turn from outside (ADR-134).

:class:`TurnControl` holds the turn's clock and what ``r4 worker tell`` and
``r4 worker stop`` wrote to the record's ``inbox.jsonl``. The command's main
thread feeds it; the agent loop asks it once per round, between model calls:
:meth:`notes` for new messages, :meth:`must_close` for whether the next answer
has to be the last one. No file or process is touched here.
"""

from __future__ import annotations

import json
import threading
import time
from typing import Any, Callable, Optional

#: How long the main thread sleeps between two looks at the inbox.
POLL_SEC = 1.0
#: After ``stop``: the closing answer is due, then the turn is cancelled.
STOP_CLOSE_SEC = 180.0
STOP_GRACE_SEC = 300.0
#: Shares of the time limit at which the turn hears about it.
_WARN, _LAST, _CLOSE = 0.7, 0.85, 0.95
_CLOSE_LEFT_SEC = 90.0
#: A shorter turn gets no notice; one below the second value is never closed early.
_NOTICE_FROM_SEC = 120.0
_CLOSE_FROM_SEC = 600.0
KINDS = ("tell", "stop", "stop_now")
MESSAGE_CHARS = 4000

_HAND_OVER = "end with the handoff block, saying what is done and what remains"


def _minutes(seconds: float) -> str:
    return f"{max(1, round(seconds / 60))} min"


def parse_inbox(text: str) -> list[dict[str, str]]:
    """The complete, readable lines of an inbox, in order."""
    found = []
    # Not splitlines(): that also cuts at U+2028 and others, inside a message.
    for line in text.split("\n"):
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict) and item.get("kind") in KINDS:
            found.append({key: str(item.get(key) or "") for key in ("at", "kind", "text")})
    return found


class TurnControl:
    """The clock and the inbox of one turn."""

    def __init__(self, limit_sec: float, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._limit = float(limit_sec)
        self._lock = threading.Lock()
        self._pending: list[tuple[str, dict[str, Any]]] = []
        self._stages: list[tuple[float, str]] = []
        self._close_at: Optional[float] = None
        self._closing_said = False
        self._deadline = clock() + self._limit
        self._wait_until = self._deadline
        #: Every message taken from the inbox, for the report. ``delivered``
        #: is False for one the turn ended without reading.
        self.received: list[dict[str, Any]] = []
        self.stopping = False
        #: The loop was told that its next answer is the last one.
        self.closed = False

    def start(self) -> None:
        """The turn starts now."""
        began, limit = self._clock(), self._limit
        with self._lock:
            self._deadline = began + limit
            self._wait_until = began + _CLOSE * limit
            if limit >= _NOTICE_FROM_SEC:
                self._stages = [
                    (began + _WARN * limit, "Start nothing new that cannot be finished in it."),
                    (began + _LAST * limit, f"Finish the edit in hand, then {_HAND_OVER}."),
                ]
            if limit >= _CLOSE_FROM_SEC:
                self._close_at = began + min(_CLOSE * limit, limit - _CLOSE_LEFT_SEC)

    # ── the main thread ─────────────────────────────────────────────────────

    def feed(self, items: list[dict[str, str]]) -> None:
        """Take the inbox as it is now; what was taken before is skipped."""
        with self._lock:
            for item in items[len(self.received) :]:
                row = {**item, "delivered": False}
                self.received.append(row)
                self._take(row)

    def note_late(self, items: list[dict[str, str]]) -> None:
        """What arrived after the turn ended: in the report, not acted on."""
        with self._lock:
            late = items[len(self.received) :]
            self.received += [{**item, "delivered": False} for item in late]

    def _take(self, item: dict[str, Any]) -> None:
        if item["kind"] == "tell":
            self._pending.append((f"[message from the orchestrator] {item['text']}", item))
            return
        now, at_once = self._clock(), item["kind"] == "stop_now"
        self.stopping = True
        self._stages = []
        self._deadline = min(self._deadline, now if at_once else now + STOP_GRACE_SEC)
        self._close_at = min(self._close_at or self._deadline, now + STOP_CLOSE_SEC)
        reason = f" Reason: {item['text']}" if item["text"] else ""
        said = (
            f"[message from the orchestrator] Stop this task now.{reason} "
            f"Leave the files in a consistent state, then {_HAND_OVER}."
        )
        self._pending.append((said, item))

    def expired(self) -> bool:
        with self._lock:
            return self._clock() >= self._deadline

    def wait_sec(self) -> float:
        with self._lock:
            return min(POLL_SEC, max(0.0, self._deadline - self._clock()))

    # ── the agent loop ──────────────────────────────────────────────────────

    def notes(self) -> list[str]:
        """What the turn has to hear before its next model call."""
        with self._lock:
            said, now = self._drain(), self._clock()
            due = [text for at, text in self._stages if at <= now]
            self._stages = [stage for stage in self._stages if stage[0] > now]
            closes = self._closes(now)
            if due and not closes:
                left = _minutes(self._deadline - now)
                said.append(f"[time] About {left} of this turn are left. {due[-1]}")
            if closes and not self._closing_said:
                self._closing_said = True
                said.append(
                    f"[time] The turn ends here: no more tool calls. Answer now and {_HAND_OVER}."
                )
            return said

    def _drain(self) -> list[str]:
        pending, self._pending = self._pending, []
        for _text, item in pending:
            item["delivered"] = True
        return [text for text, _item in pending]

    def must_close(self) -> bool:
        with self._lock:
            self.closed = self._closes(self._clock())
            return self.closed

    def may_wait(self) -> bool:
        """The turn may wait for a helper: nothing was said to it meanwhile,
        and :meth:`time_to_wait` holds."""
        with self._lock:
            return not self._pending and self._has_time()

    def time_to_wait(self) -> bool:
        """Time is left before the closing answer, and no ``stop`` came."""
        with self._lock:
            return self._has_time()

    def _has_time(self) -> bool:
        now = self._clock()
        return not self.stopping and not self._closes(now) and now < self._wait_until

    def wait_over(self) -> bool:
        """After a wait that brought no result: whether the turn goes on, for a
        message or its closing answer. If not (a turn too short for a closing
        answer, or one that already answered a ``stop``), it ends with the
        answer it already has."""
        with self._lock:
            closes = self._closes(self._clock()) and not self.stopping
            goes_on = bool(self._pending) or closes
            self.closed = self.closed or not goes_on
            return goes_on

    def _closes(self, now: float) -> bool:
        return self._close_at is not None and now >= self._close_at
