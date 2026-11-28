"""A bounded ring of one session's view ops (lane UX-W3, task w3-02).

The ring keeps the newest ``capacity`` ops so a reconnecting SSE client
resumes with ``Last-Event-ID``; a client further behind gets a snapshot
(plan section 3.4). It is not a table and not a store: it lives in memory
for one ``r4 web`` run. Thread-safe: one writer (the bridge reader thread)
and any number of readers (SSE connections) share it.
"""

from __future__ import annotations

import threading
from collections import deque

from r4.web_local.seam import RING_CAPACITY, Op, RingRead


def _seq_of(op: Op) -> int | None:
    """The op's ``seq`` when it is a genuine ``int`` (never a ``bool``)."""
    seq = op.get("seq")
    if isinstance(seq, bool) or not isinstance(seq, int):
        return None
    return seq


class OpRing:
    """The newest ``capacity`` ops of one session, in ``seq`` order.

    An op is a dict with an integer ``seq`` >= 1 (``bool`` is not an
    integer here). The ring stores the dict itself (no copy); readers must
    not change it.
    """

    def __init__(self, capacity: int = RING_CAPACITY) -> None:
        """``capacity`` below 1 raises ``ValueError``."""
        if capacity < 1:
            raise ValueError(f"capacity must be >= 1, got {capacity}")
        self._capacity = capacity
        self._ops: deque[Op] = deque()
        self._head_seq = 0
        self._closed = False
        self._condition = threading.Condition()

    @property
    def capacity(self) -> int:
        return self._capacity

    @property
    def head_seq(self) -> int:
        """The ``seq`` of the newest op ever appended; 0 before the first."""
        with self._condition:
            return self._head_seq

    @property
    def tail_seq(self) -> int:
        """The ``seq`` of the oldest op still kept; 0 when the ring is empty."""
        with self._condition:
            return self._tail_seq_locked()

    def _tail_seq_locked(self) -> int:
        """The oldest kept seq; the caller holds the condition."""
        if not self._ops:
            return 0
        return _seq_of(self._ops[0]) or 0

    @property
    def closed(self) -> bool:
        with self._condition:
            return self._closed

    def __len__(self) -> int:
        """How many ops are kept (at most ``capacity``)."""
        with self._condition:
            return len(self._ops)

    def append(self, op: Op) -> bool:
        """Keep ``op``; True when kept.

        Refused (False, nothing changes): the ring is closed; ``op`` is not
        a dict; ``op["seq"]`` is missing, not an ``int``, a ``bool``, or not
        greater than :attr:`head_seq`. A seq may skip numbers. When the ring
        holds ``capacity`` ops, the oldest is dropped first. Wakes every
        :meth:`wait_after` caller.
        """
        with self._condition:
            if self._closed or not isinstance(op, dict):
                return False
            seq = _seq_of(op)
            if seq is None or seq <= self._head_seq:
                return False
            if len(self._ops) >= self._capacity:
                self._ops.popleft()
            self._ops.append(op)
            self._head_seq = seq
            self._condition.notify_all()
            return True

    def extend(self, ops: list[Op]) -> int:
        """:meth:`append` each op in order; how many were kept."""
        return sum(1 for op in ops if self.append(op))

    def since(self, last_id: int | None) -> RingRead:
        """The ops a client that last saw ``last_id`` needs, oldest first.

        * ``None``, a negative id, or an id above :attr:`head_seq` (an id
          of another run): ``RingRead([], False)``.
        * ``last_id == head_seq`` (0 for an empty ring): ``RingRead([], True)``.
        * The ring is not empty and ``last_id >= tail_seq - 1``: every kept
          op with ``seq > last_id``, ``complete`` True.
        * Else (ops after ``last_id`` were dropped): ``RingRead([], False)``.

        The list is new; the ops are the kept dicts.
        """
        with self._condition:
            if last_id is None or last_id < 0 or last_id > self._head_seq:
                return RingRead([], False)
            if last_id == self._head_seq:
                return RingRead([], True)
            if self._ops and last_id >= self._tail_seq_locked() - 1:
                return RingRead(self._after_locked(last_id), True)
            return RingRead([], False)

    def _after_locked(self, seq: int) -> list[Op]:
        """A new list of the kept ops above ``seq``; the caller holds the lock."""
        return [op for op in self._ops if (_seq_of(op) or 0) > seq]

    def wait_after(self, seq: int, timeout: float) -> list[Op]:
        """The kept ops with ``seq`` above ``seq``, oldest first.

        When there are none, waits until an op is appended, the ring is
        closed, or ``timeout`` seconds pass (``timeout`` <= 0 does not
        wait), then returns what is there then (``[]`` on timeout and on
        close). Never raises on a timeout.
        """
        with self._condition:
            ops = self._after_locked(seq)
            if ops or self._closed or timeout <= 0:
                return ops
            self._condition.wait(timeout)
            return self._after_locked(seq)

    def close(self) -> None:
        """No op is appended any more; wakes every waiter. Kept ops stay
        readable. Safe to call twice."""
        with self._condition:
            self._closed = True
            self._condition.notify_all()
