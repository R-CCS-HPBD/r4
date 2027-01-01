"""Asks for the native ``view_op`` emitter: tool approvals and questions.

An approval is a state of its tool block: the block goes ``waiting`` and
points at the Ask. The request names the tool but no call id, so it pairs
with the newest open call of that tool. A question has its own ``ask``
block; the ``ask_user`` tool call behind it gets no row of its own.

Port of ``packages/r4-console-core/src/project/asks.ts`` (lane UX-V1,
task v1-02).
"""

from __future__ import annotations

from r4.companion.ui.view_ops_state import (
    AskTrack,
    Projection,
    Rec,
    block_id,
    emit,
    first_line,
    js_json,
    newest_tool_named,
    rec,
    sync_run_state,
    text,
    wire_id,
)
from r4.companion.ui.view_ops_turn import ensure_turn


def _approval_label(option: str, tool: str) -> str:
    if option == "once":
        return "Yes, once"
    if option == "always":
        return f"Yes, always for {tool} this session"
    if option == "reject":
        return "No"
    return option


def _approval_options(options: object, tool: str) -> list[Rec]:
    ids: list[str] = []
    if isinstance(options, list):
        ids = [option for option in options if isinstance(option, str) and option]
    if not ids:
        ids = ["once", "reject"]
    return [{"id": option, "label": _approval_label(option, tool)} for option in ids]


def _preview_of(args: Rec) -> str:
    for key in ("command", "code", "path", "file_path", "url"):
        value = args.get(key)
        if isinstance(value, str) and value:
            return value
    return js_json(args) if args else ""


def _approval_reason(request: Rec) -> str:
    """The lines under an approval's preview (2026-12-25, parity row G05):
    who asks, when it is not the lead agent; why no answer covers the
    session, for a tool that is never approved for one; why this call is
    asked on its own, for a fenced one. Joined with ``" · "``."""
    agent = text(request.get("agent"))
    fence = text(request.get("fence_reason"))
    never = request.get("risk_tier") == "never_auto"
    parts = [
        f"asked by {agent}" if agent else "",
        "never approved for the session: you answer this one each time" if never else "",
        f"fenced: {fence} (this call only)" if fence else "",
    ]
    return " · ".join(part for part in parts if part != "")


def _approval_ask(p: Projection, request: Rec, ask_id: str, tool: str) -> Rec:
    args = p.approval_args.get(wire_id(request.get("id")), {})
    ask: Rec = {
        "id": ask_id,
        "kind": "approval",
        "prompt": text(request.get("description")) or f"Run {tool}?",
        "options": _approval_options(request.get("options"), tool),
        "allowNote": False,
    }
    # The canonical envelope carries edit arguments, not the legacy request's
    # server-computed unified diff; prefer that complete diff when it exists.
    # 2026-12-25: with neither, the description is all there is to read:
    # whole, because a card cuts a prompt to one line and pages a preview.
    preview = text(request.get("diff")) or _preview_of(args) or text(request.get("description"))
    if preview:
        ask["preview"] = preview
    reason = _approval_reason(request)
    if reason:
        ask["reason"] = reason
    return ask


def _question_options(options: object) -> list[Rec]:
    if not isinstance(options, list):
        return []
    return [{"id": label, "label": label} for label in options if isinstance(label, str) and label]


def approval_envelope(p: Projection, payload: Rec) -> None:
    """The ``approval_request`` control envelope comes first and is the only
    line with the arguments: remember ``rec(payload["arguments"])`` under
    ``wire_id(payload["request_id"])`` in ``p.approval_args``. Nothing when
    the id is empty. Emits no op."""
    request_id = wire_id(payload.get("request_id"))
    if request_id:
        p.approval_args[request_id] = rec(payload.get("arguments"))


def approval_request(p: Projection, at: int, request: Rec) -> None:
    """The ``approval_request`` line the console answers.

    Nothing when ``wire_id(request["id"])`` is empty. Else, in this order:

    1. Make sure the session's turn is open.
    2. ``ask.open`` with ``ask: {"id": "approval:<id>", "kind": "approval",
       "prompt", "options", "allowNote": False}`` plus ``preview``,
       ``reason`` and ``blockId`` when they exist.

       * ``prompt``: ``request["description"]``, or ``Run <tool>?``.
       * ``options``: one ``{"id", "label"}`` per non-empty string of
         ``request["options"]``; ``["once", "reject"]`` when there is none.
         Labels: ``once`` -> ``Yes, once``; ``always`` -> ``Yes, always for
         <tool> this session``; ``reject`` -> ``No``; any other id is its
         own label.
       * ``preview``: a non-empty string ``request["diff"]`` (the legacy
         server-computed unified diff), else from the arguments
         :func:`approval_envelope` kept for this id: the first non-empty string
         of ``command, code, path, file_path, url``; else the arguments as
         ``JSON.stringify`` prints them (``js_json``: compact, array-index keys
         first, ``30.0`` as ``30``) when there are any; else a
         non-empty ``request["description"]``, whole; else no preview.
       * ``reason``: the parts that apply, joined with ``" · "``: ``asked
         by <agent>`` for a non-empty string ``request["agent"]``; ``never
         approved for the session: you answer this one each time`` when
         ``request["risk_tier"] == "never_auto"``; ``fenced: <fence_reason>
         (this call only)`` for a non-empty string
         ``request["fence_reason"]``. No ``reason`` when none applies.
       * ``blockId``: the block of the newest open call of
         ``request["tool"]`` on the session's thread
         (``newest_tool_named``), when there is one.
    3. With such a block: ``block.patch`` with ``patch: {"state":
       "waiting", "ref": {"askId"}}``.
    4. ``p.asks[askId] = AskTrack(block_id or None, own=False)``; the kept
       arguments of this id are forgotten; the run state is synced.
    """
    request_id = wire_id(request.get("id"))
    if not request_id:
        return
    ask_id = f"approval:{request_id}"
    tool_name = text(request.get("tool"))
    ensure_turn(p, p.main, at)
    tool = newest_tool_named(p.main, tool_name)
    ask = _approval_ask(p, request, ask_id, tool_name)
    if tool is not None:
        ask["blockId"] = tool.block_id
    emit(p, at, "ask.open", {"ask": ask})
    if tool is not None:
        patch = {"state": "waiting", "ref": {"askId": ask_id}}
        emit(p, at, "block.patch", {"blockId": tool.block_id, "patch": patch})
    p.asks[ask_id] = AskTrack(tool.block_id if tool is not None else None, own=False)
    p.approval_args.pop(request_id, None)
    sync_run_state(p, at)


def approval_response(p: Projection, at: int, response: Rec) -> None:
    """The console's ``approval_response``. Nothing when the Ask
    ``approval:<id>`` is not open. Else the Ask leaves ``p.asks``;
    ``ask.resolve`` with ``answer: text(response["decision"])``; with a
    block, ``block.patch`` with ``patch: {"state": "running"}``; the run
    state is synced."""
    request_id = wire_id(response.get("id"))
    if not request_id:
        return
    ask_id = f"approval:{request_id}"
    track = p.asks.get(ask_id)
    if track is None:
        return
    del p.asks[ask_id]
    emit(p, at, "ask.resolve", {"askId": ask_id, "answer": text(response.get("decision"))})
    if track.block_id:
        emit(
            p,
            at,
            "block.patch",
            {"blockId": track.block_id, "patch": {"state": "running"}},
        )
    sync_run_state(p, at)


def ask_user_request(p: Projection, at: int, request: Rec) -> None:
    """``ask_user_request``: an ``ask`` block in the session's turn and an
    open question. Nothing when ``wire_id(request["id"])`` is empty. Else:

    1. Make sure the session's turn is open; the block id is
       ``block_id(p.main, "ask")``.
    2. ``block.add`` with ``{"id", "turnId", "kind": "ask", "state":
       "waiting", "summary": <first line of the question>, "ref": {"askId"}}``.
    3. ``ask.open`` with ``ask: {"id": "question:<id>", "kind": "question",
       "prompt": request["question"], "options", "allowNote": False,
       "blockId"}``; ``options`` is one ``{"id": label, "label": label}``
       per non-empty string of ``request["options"]``.
    4. ``p.asks[askId] = AskTrack(block_id, own=True)``; sync the run state.
    """
    request_id = wire_id(request.get("id"))
    if not request_id:
        return
    ask_id = f"question:{request_id}"
    prompt = text(request.get("question"))
    turn_id = ensure_turn(p, p.main, at)
    question_block_id = block_id(p.main, "ask")
    block = {
        "id": question_block_id,
        "turnId": turn_id,
        "kind": "ask",
        "state": "waiting",
        "summary": first_line(prompt),
        "ref": {"askId": ask_id},
    }
    emit(p, at, "block.add", {"block": block})
    ask = {
        "id": ask_id,
        "kind": "question",
        "prompt": prompt,
        "options": _question_options(request.get("options")),
        "allowNote": False,
        "blockId": question_block_id,
    }
    emit(p, at, "ask.open", {"ask": ask})
    p.asks[ask_id] = AskTrack(question_block_id, own=True)
    sync_run_state(p, at)


def ask_user_response(p: Projection, at: int, response: Rec) -> None:
    """The console's ``ask_user_response``. Nothing when the Ask
    ``question:<id>`` is not open. Else the Ask leaves ``p.asks`` and:

    * a string ``answer``: ``ask.resolve`` with ``answer``, then
      ``block.close`` ``ok`` with ``patch: {"body": answer}``;
    * any other ``answer`` (``None``: the question was dismissed):
      ``ask.resolve`` with ``state: "expired"`` and ``dismissed: True``
      (the user closed it; ``expired`` alone is an Ask that ran out), then
      ``block.close``
      ``stopped`` (no patch).

    Then the run state is synced.
    """
    request_id = wire_id(response.get("id"))
    if not request_id:
        return
    ask_id = f"question:{request_id}"
    track = p.asks.get(ask_id)
    if track is None:
        return
    del p.asks[ask_id]
    answer = response.get("answer")
    if isinstance(answer, str):
        emit(p, at, "ask.resolve", {"askId": ask_id, "answer": answer})
        close: Rec = {"state": "ok", "patch": {"body": answer}}
    else:
        emit(p, at, "ask.resolve", {"askId": ask_id, "state": "expired", "dismissed": True})
        close = {"state": "stopped"}
    emit(p, at, "block.close", {"blockId": track.block_id, **close})
    sync_run_state(p, at)
