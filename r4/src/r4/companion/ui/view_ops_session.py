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
    patch_session,
    rec,
    records,
    session_fields,
    sync_run_state,
    text,
    usage_summary,
)

_PLAN_OPTIONS = [
    {"id": "execute_auto", "label": "accept — switch to autopilot and run"},
    {"id": "execute_ask", "label": "accept — switch to chat (manual approval) and run"},
    {"id": "keep_planning", "label": "keep planning — revise with the next message"},
]


def _plan_memory(p: Projection) -> Rec:
    """Session-owned plan facts, outside the generic approval/question table."""
    memory = getattr(p, "plan_memory", None)
    if isinstance(memory, dict):
        return memory
    memory = {"ask": None, "open": False, "action": None}
    setattr(p, "plan_memory", memory)
    return memory


def _plan_ask(state: Rec, sid: str) -> Rec | None:
    """Only the server's pending-plan facts: no reconstructed steps or diff."""
    if state.get("plan_awaiting_confirmation") is not True:
        return None
    preview = text(state.get("plan_pending_request"))
    ask: Rec = {"id": f"plan:{sid}", "kind": "plan", "prompt": "Plan awaiting confirmation"}
    if preview:
        ask["preview"] = preview
    ask.update(options=_PLAN_OPTIONS, allowNote=False)
    return ask


def _plan_asks(state: Rec, sid: str) -> list[Rec]:
    ask = _plan_ask(state, sid)
    return [ask] if ask is not None else []


def _plan_action(params: Rec) -> str | None:
    action = text(params.get("action"))
    return action if action in {"execute_auto", "execute_ask", "keep_planning"} else None


def _is_execution(action: object) -> bool:
    return action in {"execute_auto", "execute_ask"}


def _sync_plan_state(p: Projection, at: int, decision_pending: bool = False) -> None:
    if _plan_memory(p)["open"]:
        patch_session(p, at, {"state": "needs_you"})
        return
    sync_run_state(p, at)
    if decision_pending and not p.asks:
        patch_session(p, at, {"state": "working"})


def _same_plan(before: object, ask: Rec) -> bool:
    return isinstance(before, dict) and text(before.get("preview")) == text(ask.get("preview"))


def _open_plan(p: Projection, at: int, ask: Rec) -> None:
    memory = _plan_memory(p)
    changed = not memory["open"] or not _same_plan(memory["ask"], ask)
    memory.update(ask=ask, open=True)
    if changed:
        emit(p, at, "ask.open", {"ask": ask})


def _close_plan(p: Projection, at: int) -> None:
    memory = _plan_memory(p)
    if not memory["open"] or p.sid is None:
        return
    fields: Rec = {"askId": f"plan:{p.sid}"}
    if memory["action"] is not None:
        fields["answer"] = memory["action"]
    else:
        fields["state"] = "expired"
    emit(p, at, "ask.resolve", fields)
    memory["open"] = False


def plan_turn_requested(p: Projection, params: Rec) -> None:
    """Remember the action whose owner reply is out; unknown actions close nothing."""
    _plan_memory(p)["action"] = _plan_action(params)


def suspend_plan_decision(p: Projection, at: int) -> None:
    """An accepted execution is not answerable again while its turn runs."""
    memory = _plan_memory(p)
    if not _is_execution(memory["action"]) or not memory["open"] or p.sid is None:
        return
    emit(p, at, "ask.resolve", {"askId": f"plan:{p.sid}", "answer": memory["action"]})
    memory["open"] = False
    _sync_plan_state(p, at, decision_pending=True)


def _plan_snapshot(p: Projection, result: Rec) -> Rec | None:
    session = result.get("session")
    state = session if isinstance(session, dict) else rec(rec(result.get("state")).get("session"))
    if p.sid is None or state.get("id") != p.sid or "plan_awaiting_confirmation" not in state:
        return None
    return state


def _reconcile_plan(p: Projection, at: int, result: Rec) -> bool:
    """Apply an explicit owner plan fact; an older partial reply changes nothing."""
    state = _plan_snapshot(p, result)
    if state is None or p.sid is None:
        return False
    ask = _plan_ask(state, p.sid)
    if ask is not None:
        _open_plan(p, at, ask)
    else:
        _close_plan(p, at)
        _plan_memory(p)["ask"] = None
    return True


def plan_execution_pending(p: Projection) -> bool:
    """Whether the unanswered owner request is an accepted plan execution."""
    return _is_execution(_plan_memory(p)["action"])


def settle_plan(p: Projection, at: int, result: Rec) -> None:
    """Settle from explicit owner evidence; failure never restores the old card."""
    memory = _plan_memory(p)
    _reconcile_plan(p, at, result)
    memory["action"] = None
    _sync_plan_state(p, at)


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
    _plan_memory(p).update(ask=None, open=False, action=None)


def session_reply(p: Projection, at: int, result: Rec) -> None:
    """The result of ``initialize`` or ``load_session``: one ``session.snapshot``.

    Nothing when ``result["session"]["id"]`` is not a non-empty string.
    Else, in this order:

    1. :func:`reset_for` that id.
    2. ``p.sent`` becomes ``SentSession(title, model, mode, ctxPct=0,
       state="needs_you" for a pending plan, else "idle")`` with the three
       fields of ``session_fields``.
    3. ``p.usage_base = usage_summary(result)``.
    4. ``session.snapshot`` with ``session: {"id", "project", "venue",
       "title", "model", "mode", "ctxPct": 0, "state", "detail"}``,
       ``turns: history_turns(result["messages"], at)``, empty ``tasks`` and
       ``artifacts``, and the one pending-plan Ask from :func:`_plan_asks`
       (or no Ask).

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
    asks = _plan_asks(state, sid)
    memory = _plan_memory(p)
    memory.update(ask=asks[0] if asks else None, open=bool(asks), action=None)
    p.sent = SentSession(
        title=text(fields.get("title")),
        model=text(fields.get("model")),
        mode=text(fields.get("mode")),
        ctxPct=0,
        state="needs_you" if memory["open"] else "idle",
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
        "state": p.sent.state,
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
            "asks": asks,
            "artifacts": [],
        },
    )
