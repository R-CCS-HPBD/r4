"""The hub session of ``r4 web`` (lane UX-W3, the mount).

The bridge reader thread folds ops while SSE and list requests read the
fold from request threads; the fold is plain dicts, so the two must not
interleave.
"""

from __future__ import annotations

import threading
from typing import Any

from r4.web_local.hub import HubSession


def _snapshot_op(seq: int) -> dict[str, Any]:
    return {
        "v": 1,
        "sid": "s1",
        "seq": seq,
        "at": 0,
        "op": "session.snapshot",
        "session": {"id": "s1", "title": "t", "state": "idle"},
        "turns": [],
        "tasks": [],
        "asks": [],
        "artifacts": [],
    }


class _BlockingApply:
    """Stands in for ``fold.apply``: the first op blocks until released."""

    def __init__(self, real: Any) -> None:
        self.real = real
        self.calls = 0
        self.entered = threading.Event()
        self.release = threading.Event()

    def __call__(self, op: dict[str, Any]) -> None:
        self.calls += 1
        if self.calls == 1:
            self.entered.set()
            self.release.wait(5)
        self.real(op)


def _reader(session: HubSession, out: list[Any], done: threading.Event) -> threading.Thread:
    def read() -> None:
        out.append(session.initial(None))
        out.append(session.row())
        done.set()

    return threading.Thread(target=read, daemon=True)


def test_fold_reads_wait_for_a_publish_in_progress() -> None:
    session = HubSession(clock=lambda: 0)
    session.publish([_snapshot_op(1)])
    blocking = _BlockingApply(session.fold.apply)
    session.fold.apply = blocking  # type: ignore[method-assign]
    writer = threading.Thread(target=session.publish, args=([_snapshot_op(2)],), daemon=True)
    writer.start()
    assert blocking.entered.wait(5)
    out: list[Any] = []
    done = threading.Event()
    _reader(session, out, done).start()
    # While the fold is half-way through an op, a reader must not see it.
    assert not done.wait(0.3)
    blocking.release.set()
    writer.join(5)
    assert done.wait(5)
    assert out[0][0]["seq"] == 2
