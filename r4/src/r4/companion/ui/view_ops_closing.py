"""What ``project()`` adds as a turn closes, for the native ``view_op``
emitter (2026-12-25): the rows of the files it edited (G01), the state of
its to-do list (G15), the ghost-update warning (G14), the model that
answered (G23) and the timing of its usage (G06). Every fact travels in a
field the view contract already has.

Port of ``packages/r4-console-core/src/project/closing.ts`` (2026-12-24,
next-shell parity).
"""

from __future__ import annotations

from r4.companion.ui.view_ops_edits import flush_edits
from r4.companion.ui.view_ops_lib import is_canned_reply, text_claims_change
from r4.companion.ui.view_ops_state import (
    Projection,
    Rec,
    RoundTrack,
    Thread,
    TurnFacts,
    block_id,
    emit,
)
from r4.companion.ui.view_ops_todos import settle_todos

GHOST_WARNING = (
    "the answer reports a change, but no tool that changes anything ran in this turn: "
    "ask it to verify before you rely on it"
)
"""The words of the ghost-update warning. The block is a ``notice`` in
state ``blocked``: the renderer draws that as a warning row."""

ANSWER_KEEP = 20_000
"""The answer text kept for the ghost gate (UTF-16 units): its tail is what
claims."""


def _ghost_notice(p: Projection, thread: Thread, at: int, status: str) -> None:
    facts = thread.facts
    if status != "done" or facts.changed or thread.turn_id is None:
        return
    if is_canned_reply(facts.answer) or not text_claims_change(facts.answer):
        return
    block = {
        "id": block_id(thread, "warn"),
        "turnId": thread.turn_id,
        "kind": "notice",
        "state": "blocked",
        "summary": GHOST_WARNING,
    }
    emit(p, at, "block.add", {"block": block})


def model_line(model: str) -> str:
    """``model: <name>``: the line the renderer reads the turn's model from."""
    return f"model: {model}"


def _model_facts(p: Projection, thread: Thread, at: int) -> None:
    """The model that answered (the one its ``cost`` lines named): the last
    line of the turn's context block. A turn with no context block, or no
    ``cost`` line, has no model line."""
    model = thread.facts.model
    if model == "" or thread.context_id is None:
        return
    body = "\n".join(part for part in (thread.context_body, model_line(model)) if part != "")
    emit(p, at, "block.patch", {"blockId": thread.context_id, "patch": {"body": body}})


def before_close(p: Projection, thread: Thread, at: int, status: str) -> None:
    """Everything a closing turn still owes the view, before its
    ``turn.close``, in this order:

    1. :func:`~r4.companion.ui.view_ops_edits.flush_edits`: the rows of the
       files it edited (none when the reply already added them).
    2. :func:`~r4.companion.ui.view_ops_todos.settle_todos`.

    and for the session's own thread only:

    3. the ghost-update warning: ``block.add`` with ``{"id":
       block_id(thread, "warn"), "turnId", "kind": "notice", "state":
       "blocked", "summary": GHOST_WARNING}`` when ``status`` is ``done``,
       no state-changing tool ran, and the answer is not a canned reply and
       claims a change;
    4. the model line: ``block.patch`` of the context block with ``patch:
       {"body": "<context body>\\nmodel: <name>"}`` (the model line alone
       when the context block had no body), when a ``cost`` envelope named
       a model and the turn has a context block.
    """
    flush_edits(p, thread, at)
    settle_todos(p, thread, at)
    if thread is not p.main:
        return
    _ghost_notice(p, thread, at, status)
    _model_facts(p, thread, at)


# -- Timing ------------------------------------------------------------------


def mark_token(thread: Thread, at: int) -> None:
    """The turn saw a token (text or thinking) at ``at``: the first one of
    the turn, and of its newest round, is kept."""
    facts = thread.facts
    if facts.first_token_at is None:
        facts.first_token_at = at
    if facts.rounds and facts.rounds[-1].first_at is None:
        facts.rounds[-1].first_at = at


def start_round(thread: Thread, at: int) -> None:
    """A model round began (``response_start``)."""
    tokens = thread.usage.tokens if thread.usage is not None else 0
    thread.facts.rounds.append(RoundTrack(started_at=at, tokens_at_start=tokens))


def _round_usage(track: RoundTrack, end: float) -> Rec:
    usage: Rec = {"tokIn": max(0, end - track.tokens_at_start), "tokOut": 0}
    if track.first_at is not None and track.first_at > track.started_at:
        usage["ttftMs"] = track.first_at - track.started_at
    return usage


def _rounds_of(facts: TurnFacts, tokens: float) -> list[Rec]:
    ends = [*(track.tokens_at_start for track in facts.rounds[1:]), tokens]
    return [_round_usage(track, end) for track, end in zip(facts.rounds, ends, strict=True)]


def timing_of(thread: Thread) -> Rec:
    """The timing a turn's usage carries: ``ttftMs``, the time to its first
    token, when that is above 0 (a first token at the turn's own instant is
    a clock that did not move, not a measure); and ``rounds``, one
    ``{"tokIn", "tokOut": 0}`` per model round, with the round's own
    ``ttftMs`` when above 0. The tokens of a round are the session total's
    change over it (never below 0), all counted as ``tokIn``: the wire has
    no split per round. ``{}`` for a turn with neither."""
    facts = thread.facts
    out: Rec = {}
    if facts.first_token_at is not None and facts.first_token_at > facts.opened_at:
        out["ttftMs"] = facts.first_token_at - facts.opened_at
    if facts.rounds:
        tokens = thread.usage.tokens if thread.usage is not None else 0
        out["rounds"] = _rounds_of(facts, tokens)
    return out
