"""The op ring of ``r4 web`` (lane UX-W3, task w3-02).

Resume with ``Last-Event-ID`` inside the ring; a snapshot is needed past
it (plan section 3.4). Waiters wake on append and on close.
"""

from __future__ import annotations

import threading
import time

import pytest

from r4.web_local.ring import OpRing
from r4.web_local.seam import RING_CAPACITY, RingRead


def _op(seq: object) -> dict[str, object]:
    return {"v": 1, "sid": "s1", "seq": seq, "at": 0, "op": "session.patch", "patch": {}}


def _seqs(ops: list[dict[str, object]]) -> list[object]:
    return [op["seq"] for op in ops]


def _ring(n: int, capacity: int = 5) -> OpRing:
    ring = OpRing(capacity)
    for seq in range(1, n + 1):
        assert ring.append(_op(seq))
    return ring


# -- construction -----------------------------------------------------------------


def test_default_capacity() -> None:
    assert OpRing().capacity == RING_CAPACITY


@pytest.mark.parametrize("capacity", [0, -1])
def test_capacity_below_one_is_refused(capacity: int) -> None:
    with pytest.raises(ValueError):
        OpRing(capacity)


def test_empty_ring() -> None:
    ring = OpRing(3)
    assert (ring.head_seq, ring.tail_seq, len(ring), ring.closed) == (0, 0, 0, False)


# -- append -----------------------------------------------------------------------


def test_append_keeps_order_and_moves_head() -> None:
    ring = _ring(3)
    assert (ring.head_seq, ring.tail_seq, len(ring)) == (3, 1, 3)


def test_append_evicts_the_oldest_past_capacity() -> None:
    ring = _ring(8, capacity=5)
    assert (ring.head_seq, ring.tail_seq, len(ring)) == (8, 4, 5)


def test_append_stores_the_same_dict() -> None:
    ring = OpRing(3)
    op = _op(1)
    ring.append(op)
    assert ring.since(0).ops[0] is op


@pytest.mark.parametrize("bad", [1, 0, -3, True, False, "4", 4.0, None])
def test_append_refuses_bad_or_stale_seq(bad: object) -> None:
    ring = _ring(1)
    assert ring.append(_op(bad)) is False
    assert (ring.head_seq, len(ring)) == (1, 1)


def test_append_refuses_non_dict_and_missing_seq() -> None:
    ring = OpRing(3)
    assert ring.append([1, 2]) is False  # type: ignore[arg-type]
    assert ring.append({"op": "x"}) is False
    assert len(ring) == 0


def test_append_accepts_a_skipped_seq() -> None:
    ring = _ring(2)
    assert ring.append(_op(7))
    assert ring.head_seq == 7
    assert _seqs(ring.since(2).ops) == [7]


def test_extend_counts_kept_ops() -> None:
    ring = OpRing(10)
    assert ring.extend([_op(1), _op(1), _op(2), _op("x"), _op(3)]) == 3
    assert ring.head_seq == 3


# -- since ------------------------------------------------------------------------


def test_since_none_needs_a_snapshot() -> None:
    assert _ring(3).since(None) == RingRead([], False)


def test_since_head_is_complete_and_empty() -> None:
    assert _ring(3).since(3) == RingRead([], True)


def test_since_zero_on_an_empty_ring_is_complete() -> None:
    assert OpRing(3).since(0) == RingRead([], True)


def test_since_inside_the_ring_returns_the_rest() -> None:
    read = _ring(4).since(1)
    assert read.complete
    assert _seqs(read.ops) == [2, 3, 4]


def test_since_zero_with_nothing_evicted_returns_everything() -> None:
    read = _ring(3).since(0)
    assert read.complete
    assert _seqs(read.ops) == [1, 2, 3]


def test_since_just_before_the_tail_is_complete() -> None:
    ring = _ring(8, capacity=5)  # keeps 4..8
    read = ring.since(3)
    assert read.complete
    assert _seqs(read.ops) == [4, 5, 6, 7, 8]


def test_since_past_the_ring_needs_a_snapshot() -> None:
    ring = _ring(8, capacity=5)
    assert ring.since(2) == RingRead([], False)
    assert ring.since(0) == RingRead([], False)


def test_since_an_id_of_another_run_needs_a_snapshot() -> None:
    assert _ring(3).since(99) == RingRead([], False)


def test_since_negative_needs_a_snapshot() -> None:
    assert _ring(3).since(-1) == RingRead([], False)


def test_since_returns_a_new_list() -> None:
    ring = _ring(3)
    first = ring.since(0).ops
    first.clear()
    assert len(ring.since(0).ops) == 3


# -- wait_after -------------------------------------------------------------------


def test_wait_after_returns_at_once_when_ops_exist() -> None:
    ring = _ring(3)
    started = time.monotonic()
    assert _seqs(ring.wait_after(1, 5.0)) == [2, 3]
    assert time.monotonic() - started < 1.0


def test_wait_after_times_out_empty() -> None:
    ring = _ring(2)
    started = time.monotonic()
    assert ring.wait_after(2, 0.05) == []
    assert time.monotonic() - started < 1.0


def test_wait_after_zero_timeout_does_not_wait() -> None:
    ring = _ring(2)
    started = time.monotonic()
    assert ring.wait_after(2, 0) == []
    assert time.monotonic() - started < 0.5


def test_wait_after_wakes_on_append() -> None:
    ring = _ring(1)
    got: list[list[dict[str, object]]] = []
    waiter = threading.Thread(target=lambda: got.append(ring.wait_after(1, 5.0)))
    waiter.start()
    time.sleep(0.05)
    started = time.monotonic()
    ring.append(_op(2))
    waiter.join(5.0)
    assert not waiter.is_alive()
    assert time.monotonic() - started < 2.0
    assert _seqs(got[0]) == [2]


def test_wait_after_wakes_on_close_with_nothing() -> None:
    ring = _ring(1)
    got: list[list[dict[str, object]]] = []
    waiter = threading.Thread(target=lambda: got.append(ring.wait_after(1, 5.0)))
    waiter.start()
    time.sleep(0.05)
    ring.close()
    waiter.join(5.0)
    assert not waiter.is_alive()
    assert got == [[]]


def test_wait_after_seq_older_than_tail_returns_kept_ops() -> None:
    ring = _ring(8, capacity=5)
    assert _seqs(ring.wait_after(0, 0.01)) == [4, 5, 6, 7, 8]


# -- close ------------------------------------------------------------------------


def test_close_refuses_appends_and_keeps_ops_readable() -> None:
    ring = _ring(2)
    ring.close()
    ring.close()
    assert ring.closed
    assert ring.append(_op(3)) is False
    assert _seqs(ring.since(0).ops) == [1, 2]
    assert _seqs(ring.wait_after(0, 0.01)) == [1, 2]


def test_concurrent_appends_and_reads_keep_order() -> None:
    ring = OpRing(50)
    seen: list[int] = []
    done = threading.Event()

    def reader() -> None:
        cursor = 0
        while not done.is_set() or cursor < 200:
            ops = ring.wait_after(cursor, 0.2)
            for op in ops:
                seq = op["seq"]
                assert isinstance(seq, int)
                if seq > cursor:
                    seen.append(seq)
                    cursor = seq
            if not ops and done.is_set():
                break

    thread = threading.Thread(target=reader)
    thread.start()
    for seq in range(1, 201):
        ring.append(_op(seq))
    done.set()
    thread.join(10.0)
    assert seen == sorted(seen)
    assert seen[-1] == 200
