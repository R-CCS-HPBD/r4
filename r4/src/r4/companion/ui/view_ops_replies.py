"""Turn start and end for the native ``view_op`` emitter.

The user line is in the turn request, the turn id in ``turn_opened``, the
end in the request's reply; the ``cost`` envelope feeds the turn's usage.

Port of the turn half of
``packages/r4-console-core/src/project/session.ts`` (lane UX-V1, task v1-04).
"""

from __future__ import annotations

import math

from r4.companion.ui import view_ops_session as plan_session
from r4.companion.ui.view_ops_closing import timing_of
from r4.companion.ui.view_ops_edits import flush_edits
from r4.companion.ui.view_ops_errors import classify_error
from r4.companion.ui.view_ops_lib import RETRIEVED_SUFFIX, citation_body
from r4.companion.ui.view_ops_state import (
    Projection,
    Rec,
    UsageTrack,
    block_id,
    count,
    emit,
    first_line,
    patch_from_reply,
    patch_session,
    rec,
    records,
    text,
    usage_summary,
)
from r4.companion.ui.view_ops_turn import (
    add_error,
    append_text,
    close_turn,
    ensure_turn,
    open_turn,
    take_user,
)


def turn_request(p: Projection, params: Rec) -> None:
    """A turn request: keep its user line and clear the stopped flag."""
    p.pending_user = text(params.get("text")) or text(params.get("command"))
    p.stopped = False
    plan_session.plan_turn_requested(p, params)


def confirm_plan_request(p: Projection, at: int, params: Rec) -> None:
    """Close an accepted plan until a fresh explicit owner snapshot arrives."""
    turn_request(p, params)
    plan_session.suspend_plan_decision(p, at)


def turn_opened(p: Projection, at: int, data: Rec) -> None:
    """Legacy ``turn_opened``: open the session's turn with the id
    ``data["turn_id"]`` (``""`` makes one up) and the pending user line.
    Nothing when the session's turn is already open."""
    if p.main.turn_id is not None:
        return
    open_turn(p, p.main, at, text(data.get("turn_id")), take_user(p, p.main))


def _ctx_pct(payload: Rec) -> int | None:
    """The context gauge percentage, or None when its limit is not positive."""
    limit = count(payload.get("context_limit_tokens"))
    if limit <= 0:
        return None
    used = count(payload.get("context_used_tokens"))
    return math.floor(100 * used / limit + 0.5)


def cost_envelope(p: Projection, at: int, payload: Rec) -> None:
    """The ``cost`` control envelope (sent at every tool start and at the
    end of a turn).

    1. ``patch_session`` with ``ctxPct`` and ``model``. ``ctxPct`` is
       ``100 * context_used_tokens / context_limit_tokens`` rounded half up
       to an ``int`` (``math.floor(x + 0.5)``), or None when the limit is
       not above 0. ``model`` is ``payload["model"]``, or None when it is
       empty or not a string.
    2. Nothing more when the session's turn is not open.
    3. Else a non-empty ``model`` is kept as the turn's model
       (``p.main.facts.model``, 2026-12-25; a closing turn writes it under
       its context block), and the turn's usage is tracked in
       ``p.main.usage``. Only the session
       totals are safe to use. On the first envelope of a turn (``usage is
       None``) make ``UsageTrack(base_tokens = total_tokens - turn_tokens,
       base_cost = cost_usd_total - cost_usd_turn)``. On every envelope:
       ``tokens = total_tokens - base_tokens``, ``cost = cost_usd_total -
       base_cost``, ``priced = payload["price_known"] is True``.

    Read every number with ``count``.
    """
    model = text(payload.get("model"))
    patch_session(p, at, {"ctxPct": _ctx_pct(payload), "model": model or None})
    if p.main.turn_id is None:
        return
    if model:
        p.main.facts.model = model
    total = count(payload.get("total_tokens"))
    cost_total = count(payload.get("cost_usd_total"))
    track = p.main.usage
    if track is None:
        track = UsageTrack(
            base_tokens=total - count(payload.get("turn_tokens")),
            base_cost=cost_total - count(payload.get("cost_usd_turn")),
        )
        p.main.usage = track
    track.tokens = total - track.base_tokens
    track.cost = cost_total - track.base_cost
    track.priced = payload.get("price_known") is True


def _split_of(p: Projection, result: Rec) -> Rec | None:
    """The positive token split between the previous and current state replies."""
    now = usage_summary(rec(result.get("state")))
    base = p.usage_base
    if now is not None:
        p.usage_base = now
    if now is None or base is None:
        return None
    split: Rec = {
        "tokIn": now["tokIn"] - base["tokIn"],
        "tokOut": now["tokOut"] - base["tokOut"],
    }
    return split if split["tokIn"] + split["tokOut"] > 0 else None


def _tracked_split(track: UsageTrack | None) -> Rec | None:
    """The cost envelope's total as an input-token split when it has tokens."""
    if track is None or track.tokens <= 0:
        return None
    return {"tokIn": track.tokens, "tokOut": 0}


def usage_of_turn(p: Projection, result: Rec, cited: int) -> Rec | None:
    """The usage of the session's turn that is ending, or None when the
    wire gave none.

    * The split: ``now = usage_summary(result["state"])``. When ``now``
      exists it becomes the new ``p.usage_base`` (always, also when no split
      comes out). With both ``now`` and the old base, the split is ``{"tokIn":
      now - base, "tokOut": now - base}``; it counts only when ``tokIn +
      tokOut > 0``.
    * Without a split, and with ``p.main.usage`` whose ``tokens > 0``: the
      whole count is ``tokIn`` (``{"tokIn": tokens, "tokOut": 0}``).
    * With neither: None.
    * The timing of ``view_ops_closing.timing_of`` joins the split:
      ``ttftMs`` and ``rounds``, each when the turn has it (2026-12-25).
    * ``cost`` is added only for a positive, authoritative charge. Free and
      unpriced turns keep the token split without a synthetic cost field.
    * ``cited`` is added when it is above 0.
    """
    split = _split_of(p, result)
    if split is None:
        split = _tracked_split(p.main.usage)
    if split is None:
        return None
    usage: Rec = {**split, **timing_of(p.main)}
    track = p.main.usage
    if track is not None and track.priced and track.cost > 0:
        usage["cost"] = math.floor(track.cost * 1e6 + 0.5) / 1e6
    if cited > 0:
        usage["cited"] = cited
    return usage


def _is_retrieved(cite: Rec) -> bool:
    """The passage was shown to the model and the answer did not cite it
    (wire ``Citation.kind``)."""
    return cite.get("kind") == "retrieved"


def _citation_body(cite: Rec) -> str:
    return citation_body(
        text(cite.get("preview")), text(cite.get("source_id")), text(cite.get("project_id"))
    )


def _add_citations(p: Projection, at: int, turn_id: str, citations: list[Rec]) -> None:
    """Pair each citation's registry Artifact with its semantic Thread block."""
    for cite in citations:
        sid = text(cite.get("sid"))
        artifact: Rec = {
            "id": f"cite:{text(cite.get('artifact_id')) or sid}",
            "kind": "citation",
            "title": text(cite.get("title")) or sid,
            "ref": sid,
            "producedBy": {"turnId": turn_id},
        }
        emit(p, at, "artifact.add", {"artifact": artifact})
        suffix = RETRIEVED_SUFFIX if _is_retrieved(cite) else ""
        block: Rec = {
            "id": block_id(p.main, "cite"),
            "turnId": turn_id,
            "kind": "artifact",
            "state": "ok",
            "summary": f"{artifact['title']}{suffix}",
            "ref": {"artifactId": artifact["id"]},
        }
        # Ci1, Ci3 (2026-12-25): the preview and the source id the wire gave
        # were dropped; they are the block's body (``view_ops_lib``).
        body = _citation_body(cite)
        if body != "":
            block["body"] = body
        emit(p, at, "block.add", {"block": block})


def _stop_confirmed(p: Projection, at: int, result: Rec) -> None:
    """Close a stopped turn without printing the reply's stop marker."""
    p.pending_user = None
    close_turn(p, p.main, at, "stopped")
    patch_from_reply(p, at, result)
    plan_session.settle_plan(p, at, result)


def _finish_done(p: Projection, at: int, result: Rec, response: str) -> None:
    """Finish a normal reply, including its text, citations and usage."""
    turn_id = ensure_turn(p, p.main, at)
    if not p.main.spoke:
        append_text(p, p.main, at, response, whole=True)
    citations = records(result.get("citations"))
    # The files the turn edited come before its sources (G01).
    flush_edits(p, p.main, at)
    _add_citations(p, at, turn_id, citations)
    # Ci2 (2026-12-25): ``cited`` counts what the answer cited, not what its
    # turn was shown; every row used to count.
    cited = sum(1 for cite in citations if not _is_retrieved(cite))
    close_turn(p, p.main, at, "done", usage_of_turn(p, result, cited))
    patch_from_reply(p, at, result)
    plan_session.settle_plan(p, at, result)


def turn_done(p: Projection, at: int, result: Rec) -> None:
    """A turn method answered ``ok: true``; ``result`` is its result.

    1. Stopped (``p.stopped`` or ``result["cancelled"] is True``):
       ``p.stopped = False``, ``p.pending_user = None``, close the session's
       turn as ``stopped`` (no usage; nothing when none is open), then
       ``patch_from_reply``. The reply never opens a turn and its
       ``response`` is not printed.
    2. No turn open and an empty ``response``: the method ran no turn.
       ``p.pending_user = None``, then ``patch_from_reply``.
    3. Else, in this order: make sure the session's turn is open; when the
       turn has no text block yet (``not p.main.spoke``) append
       ``result["response"]`` as text (``whole``: no first token); the rows
       of the files the turn edited (``view_ops_edits.flush_edits``); one
       ``artifact.add`` per object of
       ``result["citations"]``: ``{"id": "cite:<artifact_id or sid>",
       "kind": "citation", "title": <title or sid>, "ref": <sid>,
       "producedBy": {"turnId"}}``, immediately followed by its
       ``block.add`` Artifact row ``{"id": block_id(p.main, "cite"),
       "turnId", "kind": "artifact", "state": "ok", "summary": <title>,
       "ref": {"artifactId"}}``, whose summary ends with `` (retrieved, not
       cited)`` for a citation of ``kind`` ``retrieved`` and whose ``body``
       is ``citation_body(preview, source_id, project_id)`` when that is
       not empty; close the turn as ``done`` with ``usage_of_turn(p,
       result, <number of citations that are not retrieved>)``; then
       ``patch_from_reply``.
    """
    stopped = p.stopped or result.get("cancelled") is True
    p.stopped = False
    if stopped:
        _stop_confirmed(p, at, result)
        return
    response = text(result.get("response"))
    if p.main.turn_id is None and response == "":
        p.pending_user = None
        patch_from_reply(p, at, result)
        plan_session.settle_plan(p, at, result)
        return
    _finish_done(p, at, result, response)


def _plan_failure_hint(error: Rec) -> str:
    """Keep the server hint/detail and require owner resync after plan failure."""
    data = rec(error.get("data"))
    detail = " / ".join(part for part in (text(data.get("code")), text(data.get("stage"))) if part)
    uncertain = (
        "Plan state is uncertain after this failure. Reload the session before another "
        "plan decision; do not retry from the old plan card."
    )
    recovery = f"Server detail: {detail}. {uncertain}" if detail else uncertain
    return "\n".join(part for part in (text(error.get("hint")), recovery) if part)


def turn_failed(p: Projection, at: int, error: Rec) -> None:
    """A turn method answered ``ok: false``; ``error`` is its error object.

    After ``turn_stopped`` (``p.stopped``) the failure only confirms the
    stop: ``p.stopped = False`` and nothing else. Else: make sure the
    session's turn is open; add an error block with
    ``classify_error(error)``, the first line of ``error["message"]``
    (``the request failed`` when the message is empty) and the hint
    ``error["hint"]``; close the turn as ``failed`` with
    ``usage_of_turn(p, {}, 0)``. An accepted plan stays resolved on failure.
    """
    if p.stopped:
        p.stopped = False
        plan_session.settle_plan(p, at, {})
        return
    plan_failed = plan_session.plan_execution_pending(p)
    ensure_turn(p, p.main, at)
    message = text(error.get("message")) or "the request failed"
    hint = _plan_failure_hint(error) if plan_failed else text(error.get("hint"))
    add_error(p, p.main, at, classify_error(error), first_line(message), hint)
    close_turn(p, p.main, at, "failed", usage_of_turn(p, {}, 0))
    plan_session.settle_plan(p, at, {})
