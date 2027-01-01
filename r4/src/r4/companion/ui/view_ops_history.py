"""Earlier messages of a loaded session as closed turns, for the native
``view_op`` emitter (``load_session``, ``initialize``, a rewind).

Moved out of ``view_ops_session`` and completed on 2026-12-25, as
``packages/r4-console-core/src/project/history.ts`` was on 2026-12-24
(next-shell parity row G16):

* a turn starts at its user message's ``timestamp`` and ends at the last
  message of it, so the footer shows what the turn took; every turn used to
  start and end at the load;
* a ``system`` message is kept as a notice of its turn; it was dropped (a
  message of any other role, a tool's, still is);
* ``replay window: showing the last N of M messages`` is the first row when
  the bridge sent only a window of the journal;
* the messages the session had queued when it was saved are its last rows
  (:func:`queued_turn`).

The journal keeps no tool rows and no end state. What it does say
(2026-12-25): a stopped turn stores the stop marker as its reply, so that
turn is ``stopped``; every other one is ``done``, which means closed here,
not answered: a renderer draws no tick on a turn without a reply.
"""

from __future__ import annotations

from collections.abc import Callable

from r4.companion.cancellation import STOPPED_MESSAGE
from r4.companion.ui.view_ops_state import (
    Rec,
    count,
    first_line,
    js_count,
    js_trim,
    rec,
    records,
    text,
)
from r4.companion.ui.view_ops_subagent import row_time

QUEUED_NOT_SENT = "queued when the session was saved, not sent"
"""What a loaded session says of a message that was queued and never sent."""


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


def _text_block(turn: Rec, body: str, at: int) -> Rec:
    """One text block of a history turn; ``k`` counts its blocks from 1."""
    return {
        "id": f"{turn['id']}:b{len(turn['blocks']) + 1}",
        "kind": "text",
        "state": "ok",
        "body": body,
        "startedAt": at,
        "endedAt": at,
    }


def _notice_block(turn: Rec, body: str, at: int) -> Rec:
    """A system row: its first line is the notice, the rest its detail."""
    trimmed = js_trim(body)
    block: Rec = {
        "id": f"{turn['id']}:b{len(turn['blocks']) + 1}",
        "kind": "notice",
        "state": "ok",
        "summary": first_line(trimmed),
        "startedAt": at,
        "endedAt": at,
    }
    rest = js_trim("\n".join(trimmed.split("\n")[1:]))
    if rest != "":
        block["body"] = rest
    return block


def _last_turn(turns: list[Rec], at: int) -> Rec:
    """The turn a message that is not the user's belongs to; one with no
    user line when the history starts with it."""
    if not turns:
        turns.append(_history_turn("history-1", "", at))
    return turns[-1]


_BLOCK_OF: dict[str, Callable[[Rec, str, int], Rec]] = {
    "assistant": _text_block,
    "system": _notice_block,
}


def _status_of(role: str, body: str, before: str) -> str:
    """How the turn of a reply ended, as far as the journal says."""
    if role != "assistant":
        return before
    return "stopped" if js_trim(body).endswith(STOPPED_MESSAGE) else "done"


def _add_reply(turns: list[Rec], message: Rec, body: str, when: int) -> None:
    role = text(message.get("role"))
    make = _BLOCK_OF.get(role)
    if make is None or js_trim(body) == "":
        return
    turn = _last_turn(turns, when)
    turn["blocks"].append(make(turn, body, when))
    turn["status"] = _status_of(role, body, turn["status"])
    turn["endedAt"] = max(turn["endedAt"], when)


def history_turns(messages: object, at: int) -> list[Rec]:
    """Earlier messages as closed turns, in order.

    ``messages`` is the reply's message list; anything that is not a list
    gives ``[]`` and an item that is not an object is skipped. ``when`` is
    the message's own time: its ISO 8601 ``timestamp`` in epoch
    milliseconds (read as ``row_time`` reads a log row's), else ``at``.

    * ``role == "user"`` starts a turn ``{"id", "user": <content>, "status":
      "done", "startedAt": when, "endedAt": when, "blocks": []}``. Its id is
      ``message["metadata"]["turn_id"]`` when that is a non-empty string,
      else ``history-<n>`` with ``n`` = the number of turns so far plus one.
    * ``role == "assistant"`` with a non-blank string ``content`` appends a
      block to the last turn: ``{"id": "<turnId>:b<k>", "kind": "text",
      "state": "ok", "body": <content>, "startedAt": when, "endedAt":
      when}``, ``k`` counting the turn's blocks from 1. The turn is then
      ``stopped`` when the reply ends with ``STOPPED_MESSAGE``, else ``done``.
    * ``role == "system"`` with a non-blank string ``content`` appends a
      notice the same way: ``{"id", "kind": "notice", "state": "ok",
      "summary": <first line of the trimmed content>, "startedAt",
      "endedAt"}`` plus ``body``, the trimmed rest, when there is one.
    * Either moves the turn's ``endedAt`` to ``when`` when that is later.
      When no turn exists yet, a turn ``history-1`` with user ``""`` is made
      first.
    * Any other role, and a blank message, is skipped. ``content`` that is
      not a string counts as ``""``.
    """
    turns: list[Rec] = []
    for message in records(messages):
        body = text(message.get("content"))
        when = row_time(message, at)
        if message.get("role") == "user":
            turn_id = text(rec(message.get("metadata")).get("turn_id"))
            turns.append(_history_turn(turn_id or f"history-{len(turns) + 1}", body, when))
        else:
            _add_reply(turns, message, body, when)
    return turns


def replay_window_text(result: Rec) -> str:
    """``replay window: showing the last 200 of 1240 messages``, from the
    reply's ``message_window`` and ``total_messages``; ``""`` when the reply
    holds the whole journal (the total is not above the window, or the
    window is not above 0)."""
    total = count(result.get("total_messages"))
    window = count(result.get("message_window"))
    if not (total > window and window > 0):
        return ""
    return f"replay window: showing the last {js_count(window)} of {js_count(total)} messages"


def replay_window_turn(result: Rec, turns: list[Rec], at: int) -> list[Rec]:
    """The replay-window note as the first turn of a snapshot: a turn
    ``history-window`` with user ``""`` and one notice ``history-window:n1``;
    ``[]`` when the whole journal came. It carries the time of the oldest
    message shown (``at`` without one)."""
    summary = replay_window_text(result)
    if summary == "":
        return []
    when = turns[0]["startedAt"] if turns else at
    turn = _history_turn("history-window", "", when)
    turn["blocks"].append(
        {
            "id": "history-window:n1",
            "kind": "notice",
            "state": "ok",
            "summary": summary,
            "startedAt": when,
            "endedAt": when,
        }
    )
    return [turn]


def saved_queue(session: Rec) -> list[str]:
    """``session["chat_queue"]``: the messages that were queued when the
    session was saved (its non-blank strings)."""
    queue = session.get("chat_queue")
    if not isinstance(queue, list):
        return []
    return [item for item in queue if isinstance(item, str) and js_trim(item) != ""]


def _queued_block(body: str, index: int, at: int) -> Rec:
    """``queued …, not sent: <first line>``; a longer message is the detail."""
    trimmed = js_trim(body)
    block: Rec = {
        "id": f"history-queue:n{index + 1}",
        "kind": "notice",
        "state": "ok",
        "summary": f"{QUEUED_NOT_SENT}: {first_line(trimmed)}",
        "startedAt": at,
        "endedAt": at,
    }
    if "\n" in trimmed:
        block["body"] = trimmed
    return block


def queued_turn(session: Rec, at: int) -> list[Rec]:
    """The saved queue as the last rows of a snapshot: a turn
    ``history-queue`` with user ``""`` and one notice per message, its text
    under it; ``[]`` for an empty queue. They are shown, not sent: the
    server keeps its copy until a client pops it, so a client that took
    them would send them again after every snapshot."""
    queue = saved_queue(session)
    if not queue:
        return []
    turn = _history_turn("history-queue", "", at)
    turn["blocks"] = [_queued_block(body, index, at) for index, body in enumerate(queue)]
    return [turn]
