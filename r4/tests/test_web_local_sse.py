"""SSE framing and the frame stream of ``r4 web`` (lane UX-W3, task w3-04).

One unnamed event per op with ``<epoch>:<seq>`` as the id
(``Last-Event-ID`` resume, plan UI-D5; the hosted stream's frames,
contracts/web/v1), a heartbeat comment when idle, ``event: reset`` before
a snapshot a client that held a view gets, and ``event: end`` when the
source closes.
"""

from __future__ import annotations

import json
from typing import Any

from r4.web_local import sse
from r4.web_local.seam import HEARTBEAT_S, RETRY_MS


def _op(seq: Any, **extra: Any) -> dict[str, Any]:
    return {"v": 1, "sid": "s1", "seq": seq, "at": 5, "op": "session.patch", "patch": {}, **extra}


class FakeSource:
    """An EventSource whose answers are scripted. ``batches`` are returned
    by successive ``wait_after`` calls; once they run out, the source is
    closed and returns ``[]``."""

    def __init__(
        self,
        initial: list[dict[str, Any]],
        batches: list[list[dict[str, Any]]],
        close_when_done: bool = True,
    ) -> None:
        self._initial = initial
        self._batches = list(batches)
        self._close_when_done = close_when_done
        self.initial_calls: list[int | None] = []
        self.wait_calls: list[tuple[int, float]] = []

    @property
    def closed(self) -> bool:
        return self._close_when_done and not self._batches

    def initial(self, last_event_id: int | None) -> list[dict[str, Any]]:
        self.initial_calls.append(last_event_id)
        return list(self._initial)

    def wait_after(self, seq: int, timeout: float) -> list[dict[str, Any]]:
        self.wait_calls.append((seq, timeout))
        return self._batches.pop(0) if self._batches else []


def _is_op(chunk: bytes) -> bool:
    return not chunk.startswith((b":", b"event: ", b"retry: "))


def _parse(chunk: bytes) -> dict[str, str]:
    text = chunk.decode("utf-8")
    assert text.endswith("\n\n")
    fields: dict[str, str] = {}
    for line in text[:-2].split("\n"):
        key, _, value = line.partition(": ")
        fields[key] = value
    return fields


# -- frame / comment / retry -----------------------------------------------------


def test_frame_exact_bytes() -> None:
    op = _op(7)
    data = json.dumps(op, separators=(",", ":"), ensure_ascii=False)
    assert sse.frame(op, "e1") == f"id: e1:7\ndata: {data}\n\n".encode("utf-8")
    # No epoch: the bare seq. Never an ``event:`` line (onmessage hears only
    # the default event; ``event: op`` went unheard by the browser client).
    assert sse.frame(op) == f"id: 7\ndata: {data}\n\n".encode("utf-8")


def test_frame_keeps_newlines_escaped_and_unicode_raw() -> None:
    op = _op(3, patch={"title": "a\nb\r\nc ✓"})
    chunk = sse.frame(op)
    fields = _parse(chunk)
    assert fields["id"] == "3"
    assert json.loads(fields["data"]) == op
    assert "✓".encode() in chunk
    assert chunk.count(b"\n") == 3


def test_frame_keeps_a_lone_surrogate_as_a_json_escape() -> None:
    # A browser's JSON.stringify sends a lone surrogate as a \\ud83d escape;
    # json.loads gives a str that strict UTF-8 refuses. The frame must not raise
    # (it would end the stream on every reconnect) and must round-trip.
    chunk = sse.frame(_op(4, patch={"title": "cut \ud83d"}))
    data = _parse(chunk)["data"]
    assert "\\ud83d" in data
    assert json.loads(data)["patch"]["title"] == "cut \ud83d"


def test_frame_without_int_seq_has_no_id_line() -> None:
    for seq in (None, "4", True):
        text = sse.frame(_op(seq)).decode()
        assert not text.startswith("id:")
        assert text.startswith("data: ")


def test_comment_and_retry() -> None:
    assert sse.comment() == b": hb\n\n"
    assert sse.comment("a\nb\rc") == b": a b c\n\n"
    assert sse.retry_frame() == f"retry: {RETRY_MS}\n\n".encode()
    assert sse.retry_frame(1500) == b"retry: 1500\n\n"
    assert sse.retry_frame(-5) == b"retry: 0\n\n"


# -- stream_frames ----------------------------------------------------------------


def _event_ids(frames: list[bytes]) -> list[str | None]:
    return [_parse(f).get("id") for f in frames[1:] if _is_op(f)]


def test_stream_sends_retry_then_initial_then_batches_then_ends_on_close() -> None:
    source = FakeSource([_op(1), _op(2)], [[_op(3)], [], [_op(4), _op(5)]])
    frames = list(sse.stream_frames(source, None, heartbeat_s=0.5))
    assert frames[0] == sse.retry_frame()
    assert _event_ids(frames) == ["1", "2", "3", "4", "5"]
    assert sse.comment("hb") in frames
    assert frames[-1] == sse.END_FRAME


def test_stream_waits_from_the_last_seq_sent() -> None:
    source = FakeSource([_op(1), _op(2)], [[_op(3)], [], [_op(4), _op(5)]])
    list(sse.stream_frames(source, None, heartbeat_s=0.5))
    assert source.initial_calls == [None]
    assert source.wait_calls[:2] == [(2, 0.5), (3, 0.5)]
    assert source.wait_calls[-1][0] == 5


def test_stream_cursor_starts_at_last_event_id_when_initial_is_empty() -> None:
    source = FakeSource([], [[_op(10)]])
    list(sse.stream_frames(source, 9, heartbeat_s=0.1))
    assert source.initial_calls == [9]
    assert source.wait_calls[0] == (9, 0.1)


def test_stream_cursor_starts_at_zero_without_anything() -> None:
    source = FakeSource([], [])
    frames = list(sse.stream_frames(source, None))
    assert frames == [sse.retry_frame(), sse.END_FRAME]
    assert source.wait_calls == [(0, HEARTBEAT_S)]


def test_stream_after_a_snapshot_continues_from_its_seq() -> None:
    snapshot = {"v": 1, "sid": "s1", "seq": 40, "at": 1, "op": "session.snapshot"}
    source = FakeSource([snapshot], [[_op(41)]])
    frames = list(sse.stream_frames(source, 3, heartbeat_s=0.1, epoch="e1"))
    assert _event_ids(frames) == ["e1:40", "e1:41"]
    assert source.wait_calls[0] == (40, 0.1)


def test_stream_resets_before_a_snapshot_a_holding_client_gets() -> None:
    snapshot = {"v": 1, "sid": "s1", "seq": 2, "at": 1, "op": "session.snapshot"}
    held = list(sse.stream_frames(FakeSource([snapshot], []), None, held=True, epoch="e2"))
    assert held[:3] == [sse.retry_frame(), sse.RESET_FRAME, sse.frame(snapshot, "e2")]
    fresh = list(sse.stream_frames(FakeSource([snapshot], []), None, epoch="e2"))
    assert sse.RESET_FRAME not in fresh


def test_stream_resume_inside_the_ring_sends_no_reset() -> None:
    frames = list(sse.stream_frames(FakeSource([_op(5)], []), 4, held=True, epoch="e1"))
    assert sse.RESET_FRAME not in frames
    assert _event_ids(frames) == ["e1:5"]


def test_stream_skips_repeats_not_above_the_cursor() -> None:
    source = FakeSource([_op(5)], [[_op(4), _op(5), _op(6)], [_op(6)]])
    frames = list(sse.stream_frames(source, None, heartbeat_s=0.1))
    assert _event_ids(frames) == ["5", "6"]


def test_stream_heartbeats_while_idle_and_stops_on_request() -> None:
    source = FakeSource([], [[], [], []], close_when_done=False)
    rounds = {"n": 0}

    def stop() -> bool:
        rounds["n"] += 1
        return rounds["n"] > 3

    frames = list(sse.stream_frames(source, 0, heartbeat_s=0.01, should_stop=stop))
    assert frames == [sse.retry_frame(), b": hb\n\n", b": hb\n\n", b": hb\n\n"]


def test_stream_stop_before_the_first_wait() -> None:
    source = FakeSource([_op(1)], [[_op(2)]])
    frames = list(sse.stream_frames(source, None, should_stop=lambda: True, retry_ms=10))
    assert frames == [b"retry: 10\n\n", sse.frame(_op(1))]
    assert source.wait_calls == []


def test_stream_is_lazy() -> None:
    source = FakeSource([_op(1)], [])
    gen = sse.stream_frames(source, None)
    assert source.initial_calls == []
    next(gen)
    gen.close()
