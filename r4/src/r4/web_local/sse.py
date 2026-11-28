"""Server-sent events for ``r4 web`` (lane UX-W3, task w3-04).

One unnamed event per view op, its id ``<epoch>:<seq>``, so the browser's
``EventSource`` resumes with ``Last-Event-ID`` (plan UI-D5). The frames are
the hosted stream's (``umrs_r4.api.companion_view_events``;
``contracts/web/v1/routes.json``): ``event: reset`` before a snapshot a
client that held a view must apply whatever its seq, ``event: end`` when
the session is gone. A comment line every ``HEARTBEAT_S`` seconds keeps
idle connections open. Pure but for the
:class:`~r4.web_local.seam.EventSource` it reads.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator

from r4.web_local.seam import HEARTBEAT_S, RETRY_MS, EventSource, Op, json_text

RESET_FRAME = b'event: reset\ndata: {"reason":"resync"}\n\n'
"""Sent before a snapshot when the client named a last event id (the hosted frame)."""

END_FRAME = b'event: end\ndata: {"reason":"closed"}\n\n'
"""Sent once the session's ops end for good; the client stops reconnecting."""


def _seq_of(op: Op) -> int | None:
    """The op's ``seq`` when it is an int (a ``bool`` is not one), else None."""
    seq = op.get("seq")
    return seq if isinstance(seq, int) and not isinstance(seq, bool) else None


def frame(op: Op, epoch: str = "") -> bytes:
    """One SSE event, UTF-8::

        id: <epoch>:<op["seq"]>
        data: <op as compact JSON>
        <blank line>

    No ``event:`` line: an op is the default ``message`` event, which is
    what ``EventSource.onmessage`` hears. ``epoch`` empty: the id is the
    bare seq. JSON is ``seam.json_text(op)`` (a lone surrogate kept as a
    ``\\uXXXX`` escape; it never contains a raw newline). An op without an
    int ``seq`` gets no ``id:`` line. Lines end with ``\\n``; the frame ends
    with ``\\n\\n``.
    """
    seq = _seq_of(op)
    lines = []
    if seq is not None:
        lines.append(f"id: {epoch}:{seq}" if epoch else f"id: {seq}")
    lines.append("data: " + json_text(op))
    return ("\n".join(lines) + "\n\n").encode("utf-8")


def comment(text: str = "hb") -> bytes:
    """A comment frame ``: <text>\\n\\n``; CR and LF in ``text`` become spaces."""
    return (": " + text.replace("\r", " ").replace("\n", " ") + "\n\n").encode("utf-8")


def retry_frame(ms: int = RETRY_MS) -> bytes:
    """``retry: <ms>\\n\\n``; ``ms`` below 0 counts as 0."""
    return f"retry: {max(ms, 0)}\n\n".encode("utf-8")


def _cursor_after(initial: list[Op], last_event_id: int | None) -> int:
    """The cursor after step 2: the last initial op's int seq, else the
    client's last event id, else 0."""
    if initial:
        seq = _seq_of(initial[-1])
        if seq is not None:
            return seq
    return last_event_id if last_event_id is not None else 0


def _advance(ops: list[Op], cursor: int) -> int:
    """The greatest int seq of ``ops`` above ``cursor``; ``cursor`` when none."""
    seqs = [_seq_of(op) for op in ops]
    newer = [seq for seq in seqs if seq is not None and seq > cursor]
    return max(newer) if newer else cursor


def _starts_over(initial: list[Op], held: bool) -> bool:
    """True when a client that held a view gets a snapshot first."""
    return held and bool(initial) and initial[0].get("op") == "session.snapshot"


def stream_frames(
    source: EventSource,
    last_event_id: int | None,
    *,
    held: bool = False,
    epoch: str = "",
    heartbeat_s: float = HEARTBEAT_S,
    should_stop: Callable[[], bool] = lambda: False,
    retry_ms: int = RETRY_MS,
) -> Iterator[bytes]:
    """The frames of one connection, in order:

    1. :func:`retry_frame` of ``retry_ms``.
    2. ``initial = source.initial(last_event_id)``. When ``held`` (the
       client named a last event id) and ``initial`` starts with a
       ``session.snapshot``: :data:`RESET_FRAME`. Then :func:`frame` of
       each op of ``initial`` under ``epoch``.
    3. A loop. The cursor starts at the ``seq`` of the last op sent in
       step 2, else ``last_event_id``, else 0. Each round: when
       ``should_stop()`` is True, stop. Else ``ops =
       source.wait_after(cursor, heartbeat_s)``: frame each op and move the
       cursor to the greatest int ``seq`` sent; when ``ops`` is empty and
       ``source.closed`` is True, yield :data:`END_FRAME` and stop; when
       ``ops`` is empty otherwise, yield :func:`comment` ``hb``.

    An op whose int ``seq`` is not above the cursor is skipped in step 3
    (a repeat is never sent twice). The generator never raises on its own;
    the caller stops it by ``should_stop`` or by closing it.
    """
    yield retry_frame(retry_ms)
    initial = source.initial(last_event_id)
    if _starts_over(initial, held):
        yield RESET_FRAME
    for op in initial:
        yield frame(op, epoch)
    cursor = _cursor_after(initial, last_event_id)
    while not should_stop():
        ops = source.wait_after(cursor, heartbeat_s)
        if not ops:
            if source.closed:
                yield END_FRAME
                return
            yield comment("hb")
            continue
        for op in ops:
            seq = _seq_of(op)
            if seq is None or seq > cursor:
                yield frame(op, epoch)
        cursor = _advance(ops, cursor)
