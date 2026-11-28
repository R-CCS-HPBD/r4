"""The session snapshot for the native ``view_op`` emitter.

``initialize`` and ``load_session`` answer the whole session state: one
``session.snapshot``. Earlier messages become closed turns.

Port of the snapshot half of
``packages/r4-console-core/src/project/session.ts`` (lane UX-V1, task v1-03).
"""

from __future__ import annotations

from r4.companion.ui.view_ops_state import (
    MAIN_KEY,
    Projection,
    Rec,
    SentSession,
    Thread,
    emit,
    rec,
    records,
    session_fields,
    text,
    usage_summary,
)


def _history_turn(turn_id: str, user: str, at: int) -> Rec:
    """One closed turn of the history, with no blocks yet."""
    return {
        "id": turn_id,
        "user": user,
        "status": "done",
        "startedAt": at,
        "endedAt": at,
        "blocks": [],
    }


def _history_block(turn: Rec, body: str, at: int) -> Rec:
    """One text block of a history turn; ``k`` counts its blocks from 1."""
    blocks = turn["blocks"]
    return {
        "id": f"{turn['id']}:b{len(blocks) + 1}",
        "kind": "text",
        "state": "ok",
        "body": body,
        "startedAt": at,
        "endedAt": at,
    }


def _last_turn(turns: list[Rec], at: int) -> Rec:
    """The turn an assistant message belongs to; one with no user line when
    the history starts with the assistant."""
    if not turns:
        turns.append(_history_turn("history-1", "", at))
    return turns[-1]


def history_turns(messages: object, at: int) -> list[Rec]:
    """Earlier messages as closed turns, in order.

    ``messages`` is the reply's message list; anything that is not a list
    gives ``[]`` and an item that is not an object is skipped.

    * ``role == "user"`` starts a turn ``{"id", "user": <content>, "status":
      "done", "startedAt": at, "endedAt": at, "blocks": []}``. Its id is
      ``message["metadata"]["turn_id"]`` when that is a non-empty string,
      else ``history-<n>`` with ``n`` = the number of turns so far plus one.
    * ``role == "assistant"`` with a non-empty string ``content`` appends a
      block to the last turn: ``{"id": "<turnId>:b<k>", "kind": "text",
      "state": "ok", "body": <content>, "startedAt": at, "endedAt": at}``,
      ``k`` counting the turn's blocks from 1. When no turn exists yet, a
      turn ``history-1`` with user ``""`` is made first.
    * Any other role, and an assistant message with no text, is skipped.
      ``content`` that is not a string counts as ``""``.
    """
    turns: list[Rec] = []
    for message in records(messages):
        body = text(message.get("content"))
        role = message.get("role")
        if role == "user":
            turn_id = text(rec(message.get("metadata")).get("turn_id"))
            turns.append(_history_turn(turn_id or f"history-{len(turns) + 1}", body, at))
        elif role == "assistant" and body:
            turn = _last_turn(turns, at)
            turn["blocks"].append(_history_block(turn, body, at))
    return turns


def reset_for(p: Projection, sid: str) -> None:
    """Forget every pairing fact: the bridge now speaks for session ``sid``.

    The ``seq`` of the session it spoke for is kept in ``p.seq_by_sid``
    (when there was one); ``p.seq`` becomes the kept ``seq`` of ``sid``, or
    0 the first time. So a session id counts its ops from 1 the first time
    and keeps counting when it is loaded again. Then: ``p.sid = sid``, a
    new ``p.main`` (``Thread(MAIN_KEY)``), empty ``children``,
    ``task_of_child``, ``tasks``, ``asks`` and ``approval_args``,
    ``pending_user = None``, ``stopped = False``, ``failed = False``.
    ``p.pending``, ``p.out`` and ``p.unknown`` are left alone.
    """
    if p.sid is not None:
        p.seq_by_sid[p.sid] = p.seq
    p.seq = p.seq_by_sid.get(sid, 0)
    p.sid = sid
    p.main = Thread(MAIN_KEY)
    p.children = {}
    p.task_of_child = {}
    p.tasks = {}
    p.asks = {}
    p.approval_args = {}
    p.pending_user = None
    p.stopped = False
    p.failed = False


def session_reply(p: Projection, at: int, result: Rec) -> None:
    """The result of ``initialize`` or ``load_session``: one ``session.snapshot``.

    Nothing when ``result["session"]["id"]`` is not a non-empty string.
    Else, in this order:

    1. :func:`reset_for` that id.
    2. ``p.sent`` becomes ``SentSession(title, model, mode, ctxPct=0,
       state="idle")`` with the three fields of ``session_fields``.
    3. ``p.usage_base = usage_summary(result)``.
    4. ``session.snapshot`` with ``session: {"id", "project", "venue",
       "title", "model", "mode", "ctxPct": 0, "state": "idle", "detail"}``,
       ``turns: history_turns(result["messages"], at)`` and empty lists for
       ``tasks``, ``asks`` and ``artifacts``.

       * ``project``: ``result["config"]["project_id"]`` (a string, else ``""``).
       * ``venue``: ``session["venue"]`` when it is a non-empty string,
         else ``local``.
       * ``detail``: ``full`` for the venue ``local``, else ``limited``.
    """
    state = rec(result.get("session"))
    sid = state.get("id")
    if not isinstance(sid, str) or not sid:
        return
    reset_for(p, sid)
    fields = session_fields(state)
    p.sent = SentSession(
        title=text(fields.get("title")),
        model=text(fields.get("model")),
        mode=text(fields.get("mode")),
        ctxPct=0,
        state="idle",
    )
    p.usage_base = usage_summary(result)
    venue = text(state.get("venue")) or "local"
    session = {
        "id": sid,
        "project": text(rec(result.get("config")).get("project_id")),
        "venue": venue,
        "title": p.sent.title,
        "model": p.sent.model,
        "mode": p.sent.mode,
        "ctxPct": 0,
        "state": "idle",
        "detail": "full" if venue == "local" else "limited",
    }
    emit(
        p,
        at,
        "session.snapshot",
        {
            "session": session,
            "turns": history_turns(result.get("messages"), at),
            "tasks": [],
            "asks": [],
            "artifacts": [],
        },
    )
