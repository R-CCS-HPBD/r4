"""Turns and their plain blocks for the native ``view_op`` emitter.

Open and close, streamed text, thinking, the context line, notices and
error blocks. Every function takes the Thread it writes to, so the
session's stream and a sub-agent's event log go through the same code.
Port of ``packages/r4-console-core/src/project/turn.ts`` (lane UX-V1).
"""

from __future__ import annotations

from r4.companion.ui.view_ops_closing import ANSWER_KEEP, before_close, mark_token
from r4.companion.ui.view_ops_lib import file_chip_labels
from r4.companion.ui.view_ops_state import (
    Projection,
    Rec,
    Thread,
    block_id,
    emit,
    js_tail,
    new_turn_facts,
    sync_run_state,
)


def ensure_turn(p: Projection, thread: Thread, at: int) -> str:
    """The open turn's id; a turn is opened first when the wire named none
    (its id is made up from the thread's key, its user line is the pending one)."""
    if thread.turn_id is not None:
        return thread.turn_id
    return open_turn(p, thread, at, "", take_user(p, thread))


def take_user(p: Projection, thread: Thread) -> str:
    """The user line of the turn request that waits for its turn; it is
    taken once. ``""`` for a thread that is not the session's own."""
    if thread is not p.main:
        return ""
    user = p.pending_user or ""
    p.pending_user = None
    return user


def _reset_turn(thread: Thread, turn_id: str, at: int) -> None:
    thread.facts = new_turn_facts(at)
    thread.context_body = ""
    thread.turn_id = turn_id
    thread.next_block = 0
    thread.text_id = None
    thread.thinking_id = None
    thread.context_id = None
    thread.context_parts = {}
    thread.context_summary = ""
    thread.streamed = False
    thread.spoke = False
    thread.tools = []
    thread.usage = None


def open_turn(p: Projection, thread: Thread, at: int, turn_id: str, user: str) -> str:
    """Open a turn and return its id; ``turn_id`` ``""`` makes one up:
    ``<thread.key><n>``, ``n`` counting the thread's turns from 1.

    Emits ``turn.open`` with ``turn: {"id", "user"}`` plus ``taskId`` for a
    sub-agent's thread, and ``attachments`` when the user line names images
    or PDFs: their chip labels, ``["Image 1", "PDF 1"]`` (``file_chip_labels``;
    2026-12-25, parity row G37). The thread's turn facts start over at
    ``at``. For the session's own thread it also clears ``p.failed`` and
    syncs the run state (``session.patch`` ``working``).
    """
    thread.turn_no += 1
    opened = turn_id or f"{thread.key}{thread.turn_no}"
    _reset_turn(thread, opened, at)
    turn: Rec = {"id": opened, "user": user}
    if thread.task_id:
        turn["taskId"] = thread.task_id
    chips = file_chip_labels(user)
    if chips:
        turn["attachments"] = chips
    emit(p, at, "turn.open", {"turn": turn})
    if thread is p.main:
        p.failed = False
        sync_run_state(p, at)
    return opened


def _expire_asks(p: Projection, at: int) -> None:
    """An Ask cannot outlive the turn that asked; its block stops waiting."""
    for ask_id, track in p.asks.items():
        emit(p, at, "ask.resolve", {"askId": ask_id, "state": "expired"})
        if track.block_id:
            emit(p, at, "block.close", {"blockId": track.block_id, "state": "stopped"})
    p.asks = {}


def close_turn(
    p: Projection, thread: Thread, at: int, status: str, usage: Rec | None = None
) -> None:
    """Close the thread's open turn; nothing when none is open.

    For the session's own thread every open Ask expires first
    (``ask.resolve`` ``expired``, then ``block.close`` ``stopped`` for its
    block). Then what the turn still owes the view
    (``view_ops_closing.before_close``, 2026-12-25: the rows of the files it
    edited, its to-do list, and for the session's thread the ghost-update
    warning and the model line). Then ``turn.close`` with ``turnId``,
    ``status`` and ``usage`` when given. The thread forgets its turn, text
    block, thinking block and open tools. For the session's own thread
    ``p.failed`` becomes ``status == "failed"`` and the run state is synced.
    """
    if thread.turn_id is None:
        return
    main = thread is p.main
    if main:
        _expire_asks(p, at)
    before_close(p, thread, at, status)
    fields: Rec = {"turnId": thread.turn_id, "status": status}
    if usage:
        fields["usage"] = usage
    emit(p, at, "turn.close", fields)
    thread.turn_id = None
    thread.text_id = None
    thread.thinking_id = None
    thread.tools = []
    if not main:
        return
    p.failed = status == "failed"
    sync_run_state(p, at)


# -- Text and thinking -------------------------------------------------------


def append_text(p: Projection, thread: Thread, at: int, chunk: str, whole: bool = False) -> None:
    """Streamed text: a new text block (``block.add`` with ``body``), or more
    of the open one (``block.patch`` with ``append``). An empty chunk does
    nothing. An open thinking block is closed first; ``thread.spoke`` is set.

    The chunk joins the turn's kept answer (its last ``ANSWER_KEEP`` UTF-16
    units) and counts as a token of the turn (``mark_token``), unless
    ``whole``: the answer of a turn that streamed nothing, given with its
    reply, is text and not a first token (the time to it would be the whole
    turn)."""
    if chunk == "":
        return
    turn_id = ensure_turn(p, thread, at)
    end_thinking(p, thread, at)
    thread.spoke = True
    if not whole:
        mark_token(thread, at)
    thread.facts.answer = js_tail(f"{thread.facts.answer}{chunk}", ANSWER_KEEP)
    if thread.text_id is not None:
        emit(p, at, "block.patch", {"blockId": thread.text_id, "append": chunk})
        return
    thread.text_id = block_id(thread)
    block = {"id": thread.text_id, "turnId": turn_id, "kind": "text", "body": chunk}
    emit(p, at, "block.add", {"block": block})


def end_text(p: Projection, thread: Thread, at: int) -> None:
    """The text block is complete: ``block.close`` ``ok``. Nothing when none is open."""
    if thread.text_id is None:
        return
    emit(p, at, "block.close", {"blockId": thread.text_id, "state": "ok"})
    thread.text_id = None


def append_thinking(p: Projection, thread: Thread, at: int, chunk: str) -> None:
    """Streamed thinking: as :func:`append_text` for a ``thinking`` block; it
    neither closes the text block nor sets ``spoke``. It counts as a token
    of the turn (``mark_token``) and is no part of the kept answer."""
    if chunk == "":
        return
    turn_id = ensure_turn(p, thread, at)
    mark_token(thread, at)
    if thread.thinking_id is not None:
        emit(p, at, "block.patch", {"blockId": thread.thinking_id, "append": chunk})
        return
    thread.thinking_id = block_id(thread)
    block = {"id": thread.thinking_id, "turnId": turn_id, "kind": "thinking", "body": chunk}
    emit(p, at, "block.add", {"block": block})


def end_thinking(p: Projection, thread: Thread, at: int, summary: str = "") -> None:
    """``block.close`` ``ok`` for the open thinking block, with
    ``patch: {"summary"}`` when a summary is given. Nothing when none is open."""
    if thread.thinking_id is None:
        return
    fields: Rec = {"blockId": thread.thinking_id, "state": "ok"}
    if summary:
        fields["patch"] = {"summary": summary}
    emit(p, at, "block.close", fields)
    thread.thinking_id = None


# -- Context line, notices, errors -------------------------------------------

_CONTEXT_ORDER = ("passages", "skills", "tools")


def set_context(p: Projection, thread: Thread, at: int, parts: dict[str, str], body: str) -> None:
    """Set parts of the turn's context line (``3 passages · skills code ·
    31/125 tools``). One block per turn: added by the first part (state
    ``ok``), patched when a later record changes the line; nothing when the
    line did not change. The parts are joined with ``" · "`` in the order
    passages, skills, tools; an empty part is left out. ``body`` is carried
    when it is not empty, and is then kept in ``thread.context_body`` for
    the model line a closing turn adds under it."""
    turn_id = ensure_turn(p, thread, at)
    thread.context_parts.update(parts)
    shown = [thread.context_parts.get(key, "") for key in _CONTEXT_ORDER]
    summary = " · ".join(part for part in shown if part)
    if summary == thread.context_summary:
        return
    thread.context_summary = summary
    if body:
        thread.context_body = body
    fields: Rec = {"summary": summary, "body": body} if body else {"summary": summary}
    if thread.context_id is not None:
        emit(p, at, "block.patch", {"blockId": thread.context_id, "patch": fields})
        return
    thread.context_id = block_id(thread)
    block = {"id": thread.context_id, "turnId": turn_id, "kind": "context", "state": "ok", **fields}
    emit(p, at, "block.add", {"block": block})


def add_notice(p: Projection, thread: Thread, at: int, summary: str) -> None:
    """A conversation-relevant fact as one ``notice`` block, state ``ok``.
    Nothing for an empty summary."""
    if summary == "":
        return
    turn_id = ensure_turn(p, thread, at)
    block = {
        "id": block_id(thread),
        "turnId": turn_id,
        "kind": "notice",
        "state": "ok",
        "summary": summary,
    }
    emit(p, at, "block.add", {"block": block})


def add_error(
    p: Projection, thread: Thread, at: int, error: Rec, summary: str, hint: str = ""
) -> None:
    """A typed ``error`` block, state ``failed``; ``error`` is ``{"kind"}``
    with ``retryAfterS`` when known, ``hint`` (the server's recovery line)
    becomes the ``body`` when it is not empty."""
    turn_id = ensure_turn(p, thread, at)
    block: Rec = {
        "id": block_id(thread),
        "turnId": turn_id,
        "kind": "error",
        "state": "failed",
        "summary": summary,
        "error": error,
    }
    if hint:
        block["body"] = hint
    emit(p, at, "block.add", {"block": block})


def bridge_exit(p: Projection, at: int, code: int | None) -> None:
    """The bridge process ended. The open turn fails with a ``bridge_exit``
    error row (``R4 bridge exited`` plus `` (code N)`` when the code is
    known); with no turn open only the session state becomes ``error``."""
    main = p.main
    if main.turn_id is not None:
        how = "" if code is None else f" (code {code})"
        add_error(p, main, at, {"kind": "bridge_exit"}, f"R4 bridge exited{how}")
        close_turn(p, main, at, "failed")
        return
    p.failed = True
    sync_run_state(p, at)
