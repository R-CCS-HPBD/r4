"""Fold one session's view ops into the state a snapshot carries (lane UX-W3, task w3-03).

A client that reconnects past the ring gets one ``session.snapshot`` built
here (plan section 3.4: "snapshot on gap"). The rules follow the reducer
of ``packages/r4-console-core/src/view/handlers.ts``, cut down to the ops
``r4 web``'s own projection emits, and every snapshot it builds validates
against ``contracts/view/v1/view.schema.json`` (``SessionSnapshotOp``).

Rows are kept with the contract's key names (``turnId``, ``startedAt``).
Field lists used below:

* SESSION_KEYS: ``project title venue model mode state ctxPct detail liveTok``
* TURN_KEYS (snapshot rows): ``taskId user attachments seq status startedAt
  endedAt usage``
* BLOCK_SET: ``summary body tool error ref runAt state``;
  BLOCK_FIELDS is BLOCK_SET without ``state``; a snapshot block row also
  takes ``startedAt endedAt``.
* TASK_KEYS: ``kind title state steerable parentId activity progress
  startedAt endedAt wakeAt askId external``; the optional eight are
  ``parentId activity progress startedAt endedAt wakeAt askId external``.
* ASK_KEYS: ``taskId blockId kind prompt preview reason`` (``ask.open``),
  plus ``state answer note dismissed openedAt`` in a snapshot row.
* ARTIFACT_KEYS: ``kind title ref producedBy``.

Values of the listed keys are copied as they are (the ops come from r4's
own projection; no type check beyond the closed lists), except that a
snapshot turn row's ``seq`` is used only when it is an int >= 1 (``bool``
is not). A value of None is never stored (a key whose value is None is skipped),
except that ``task.upsert`` removes an optional Task key whose value is
None. Values of the closed lists (``mode``, ``state``, ``status``,
``detail``) that are not in the schema's list are replaced by the default.
"""

from __future__ import annotations

import copy
from collections.abc import Callable

from r4.web_local.seam import Op, Rec

SESSION_KEYS = (
    "project",
    "title",
    "venue",
    "model",
    "mode",
    "state",
    "ctxPct",
    "detail",
    "liveTok",
)
TURN_OPEN_KEYS = ("taskId", "user", "attachments")
TURN_ROW_KEYS = (*TURN_OPEN_KEYS, "seq", "status", "startedAt", "endedAt", "usage")
BLOCK_FIELDS = ("summary", "body", "tool", "error", "ref", "runAt")
BLOCK_SET = (*BLOCK_FIELDS, "state")
BLOCK_ROW_KEYS = (*BLOCK_SET, "startedAt", "endedAt")
TASK_OPTIONAL = (
    "parentId",
    "activity",
    "progress",
    "startedAt",
    "endedAt",
    "wakeAt",
    "askId",
    "external",
)
TASK_KEYS = ("kind", "title", "state", "steerable", *TASK_OPTIONAL)
ASK_OPEN_KEYS = ("taskId", "blockId", "kind", "prompt", "preview", "reason")
ASK_ROW_KEYS = (*ASK_OPEN_KEYS, "state", "answer", "note", "dismissed", "openedAt")
ARTIFACT_KEYS = ("kind", "title", "ref", "producedBy")

# The schema's closed lists (contracts/view/v1/view.schema.json).
MODES = ("chat", "plan", "autopilot")
DETAILS = ("full", "limited")
SESSION_STATES = ("idle", "working", "needs_you", "error")
TURN_STATUSES = ("running", "done", "failed", "stopped")
TURN_ENDS = ("done", "failed", "stopped")
BLOCK_STATES = ("running", "ok", "failed", "blocked", "waiting", "stopped")
BLOCK_ENDS = ("ok", "failed", "blocked", "stopped")
TASK_STATES = ("queued", "running", "waiting", "sleeping", "done", "failed", "stopped")
ASK_STATES = ("open", "answered", "expired")
ASK_ENDS = ("answered", "expired")
ASK_KINDS = ("approval", "question", "plan")


def _pick(row: object, keys: tuple[str, ...]) -> Rec:
    """The ``keys`` of ``row`` whose value is not None (``{}`` for a non-dict)."""
    if not isinstance(row, dict):
        return {}
    return {key: row[key] for key in keys if row.get(key) is not None}


def _closed(row: Rec, key: str, allowed: tuple[str, ...], default: str) -> None:
    """Replace ``row[key]`` by ``default`` when it is not one of ``allowed``."""
    if row.get(key) not in allowed:
        row[key] = default


def _is_seq(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _has_id(row: object) -> bool:
    return isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"] != ""


def _rows(value: object) -> list[Rec]:
    """The rows of a snapshot list that have a string id."""
    if not isinstance(value, list):
        return []
    return [row for row in value if _has_id(row)]


def _str_key(op: Op, key: str) -> str:
    value = op.get(key)
    return value if isinstance(value, str) else ""


def _normalize_session(row: Rec) -> None:
    _closed(row, "mode", MODES, "chat")
    _closed(row, "detail", DETAILS, "full")
    _closed(row, "state", SESSION_STATES, "idle")


def _session_row(row: object, sid: str) -> Rec:
    out: Rec = {
        "id": sid,
        "project": "",
        "title": "",
        "venue": "",
        "model": "",
        "mode": "chat",
        "state": "idle",
        "ctxPct": 0,
        "detail": "full",
    }
    out.update(_pick(row, SESSION_KEYS))
    _normalize_session(out)
    return out


def _block_row(row: object, turn_id: str, at: object, keys: tuple[str, ...]) -> Rec | None:
    """A block row, or None when ``row`` has no string ``id`` or ``kind``."""
    if not _has_id(row) or not isinstance(row, dict) or not isinstance(row.get("kind"), str):
        return None
    out: Rec = {
        "id": row["id"],
        "turnId": turn_id,
        "kind": row["kind"],
        "state": "running",
        "startedAt": at,
        "summary": "",
    }
    out.update(_pick(row, keys))
    _closed(out, "state", BLOCK_STATES, "running")
    return out


def _turn_row(row: Rec, sid: str, seq: int, at: object, keys: tuple[str, ...]) -> Rec:
    out: Rec = {
        "id": row["id"],
        "sessionId": sid,
        "seq": seq,
        "user": "",
        "blocks": [],
        "status": "running",
        "startedAt": at,
    }
    out.update(_pick(row, keys))
    out["seq"] = seq
    _closed(out, "status", TURN_STATUSES, "running")
    return out


def _task_row(row: Rec, sid: str, base: Rec | None, clear: bool) -> Rec:
    """``row`` over ``base`` (or the defaults); ``clear`` removes optional None keys."""
    out: Rec = (
        dict(base)
        if base
        else {
            "id": row["id"],
            "sessionId": sid,
            "kind": "unknown",
            "title": row["id"],
            "state": "queued",
            "steerable": False,
        }
    )
    out.update(_pick(row, TASK_KEYS))
    if clear:
        for key in TASK_OPTIONAL:
            if key in row and row[key] is None:
                out.pop(key, None)
    _closed(out, "state", TASK_STATES, "queued")
    return out


def _option(item: object) -> Rec | None:
    if not isinstance(item, dict):
        return None
    if not isinstance(item.get("id"), str) or not isinstance(item.get("label"), str):
        return None
    return {"id": item["id"], "label": item["label"]}


def _options(value: object) -> list[Rec] | None:
    """The valid ``{"id", "label"}`` items; None when ``value`` is not a list."""
    if not isinstance(value, list):
        return None
    return [option for option in map(_option, value) if option is not None]


def _ask_row(row: Rec, sid: str, at: object, keys: tuple[str, ...]) -> Rec | None:
    options = _options(row.get("options"))
    if options is None:
        return None
    out: Rec = {
        "id": row["id"],
        "sessionId": sid,
        "kind": "question",
        "prompt": "",
        "state": "open",
        "openedAt": at,
    }
    out.update(_pick(row, keys))
    out["options"] = options
    out["allowNote"] = row.get("allowNote") is True
    _closed(out, "kind", ASK_KINDS, "question")
    _closed(out, "state", ASK_STATES, "open")
    return out


def _artifact_row(row: Rec, sid: str) -> Rec:
    out: Rec = {"id": row["id"], "sessionId": sid, "kind": "file", "title": row["id"], "ref": ""}
    out.update(_pick(row, ARTIFACT_KEYS))
    return out


def _settle_blocks(turn: Rec, status: str, at: object) -> None:
    """Running non-task blocks of a closed turn: ``ok`` when done, else ``stopped``."""
    settled = "ok" if status == "done" else "stopped"
    for block in turn["blocks"]:
        if block["state"] == "running" and block["kind"] != "task":
            block["state"] = settled
            block["endedAt"] = at


class SnapshotFold:
    """The folded state of one session.

    Nothing applies before the first ``session.snapshot``. Defaults when a
    row lacks a required field (as the TypeScript builders):

    * session: ``project title venue model`` ``""``, ``mode`` ``chat``,
      ``state`` ``idle``, ``ctxPct`` 0, ``detail`` ``full``; ``id`` is the
      op's ``sid``.
    * turn: ``sessionId`` the op's ``sid``; ``seq`` the op's ``seq`` for a
      ``turn.open``, the row's position (from 1) for a snapshot row;
      ``user`` ``""``; ``blocks`` ``[]``; ``status`` ``running``;
      ``startedAt`` the op's ``at``.
    * block: ``turnId`` the turn it is in; ``state`` ``running``;
      ``startedAt`` the op's ``at``; ``summary`` ``""``. A row without a
      string ``id`` or a string ``kind`` is skipped.
    * task: ``sessionId`` the ``sid``; ``kind`` ``unknown``; ``title`` its
      id; ``state`` ``queued``; ``steerable`` False.
    * ask: ``sessionId`` the ``sid``; ``kind`` ``question``; ``prompt``
      ``""``; ``state`` ``open``; ``openedAt`` the op's ``at``;
      ``allowNote`` True only when the row has ``True``; ``options`` the
      row's list of ``{"id", "label"}`` objects (an ask whose ``options``
      is not a list is skipped; items that are not objects with string
      ``id`` and ``label`` are dropped).
    * artifact: ``sessionId`` the ``sid``; ``kind`` ``file``; ``title``
      its id; ``ref`` ``""``.

    Turns, tasks, asks and artifacts keep the order they first appeared in.
    """

    def __init__(self) -> None:
        self._sid: str | None = None
        self._seq = 0
        self._session: Rec = {}
        self._turns: dict[str, Rec] = {}
        self._block_turn: dict[str, str] = {}
        self._tasks: dict[str, Rec] = {}
        self._asks: dict[str, Rec] = {}
        self._artifacts: dict[str, Rec] = {}
        self._handlers: dict[str, Callable[[Op], None]] = {
            "session.patch": self._session_patch,
            "turn.open": self._turn_open,
            "turn.close": self._turn_close,
            "block.add": self._block_add,
            "block.patch": self._block_patch,
            "block.close": self._block_close,
            "task.upsert": self._task_upsert,
            "ask.open": self._ask_open,
            "ask.resolve": self._ask_resolve,
            "artifact.add": self._artifact_add,
        }

    @property
    def sid(self) -> str | None:
        """The session id of the last snapshot applied; None before."""
        return self._sid

    @property
    def last_seq(self) -> int:
        """The ``seq`` of the last op consumed; 0 before the first."""
        return self._seq

    def apply(self, op: Op) -> bool:
        """Fold one op; True when it was consumed.

        Ignored (False, nothing changes): ``op`` is not a dict; its ``v`` is
        not 1; ``seq`` is not an int (``bool`` is not) or not above
        :attr:`last_seq`; ``sid`` is not a non-empty string; no snapshot
        was applied yet and the op is not ``session.snapshot``; a snapshot
        was applied and ``sid`` differs from :attr:`sid` while the op is
        not ``session.snapshot``.

        Consumed (True; :attr:`last_seq` becomes ``op["seq"]``) otherwise,
        even when the op names an unknown turn, block or ask (then nothing
        else changes) or is an op name nobody knows. Per op:

        * ``session.snapshot``: replaces everything; ``op["session"]``
          (a dict, else the op is ignored) gives the session row, and the
          lists ``turns`` (each with its ``blocks``), ``tasks``, ``asks``,
          ``artifacts`` give the rows; a row without a string ``id`` is
          skipped; a repeated id keeps the last row in the first row's place.
        * ``session.patch``: SESSION_KEYS of ``op["patch"]`` replace the
          session's.
        * ``turn.open``: adds the turn ``op["turn"]`` (``taskId user
          attachments``) unless its id exists.
        * ``turn.close``: on a ``running`` turn: ``status`` (one of ``done
          failed stopped``, else the op is consumed with no change),
          ``endedAt`` the op's ``at``, ``usage`` when the op has a dict;
          every ``running`` block that is not of kind ``task`` becomes
          ``ok`` (status ``done``) or ``stopped`` (any other) with
          ``endedAt`` the op's ``at``.
        * ``block.add``: appends ``op["block"]`` (BLOCK_SET) to the turn its
          ``turnId`` names, unless a block with that id exists anywhere.
        * ``block.patch``: BLOCK_SET keys of ``op["patch"]`` replace the
          block's; then a non-empty string ``op["append"]`` is added to the
          end of ``body`` (``""`` when there was none).
        * ``block.close``: BLOCK_FIELDS keys of ``op["patch"]``, then
          ``state`` ``op["state"]`` (``ok failed blocked stopped``, else
          no change) and ``endedAt`` the op's ``at``.
        * ``task.upsert``: creates or updates ``op["task"]`` by id with
          TASK_KEYS; a None optional key is removed.
        * ``ask.open``: adds ``op["ask"]`` unless its id exists.
        * ``ask.resolve``: on an ``open`` ask: ``state`` ``op["state"]``
          (default ``answered``; ``answered`` or ``expired``, else no
          change), ``answer`` / ``note`` when they are strings and
          ``dismissed`` when it is True (the user closed the Ask).
        * ``artifact.add``: adds or replaces ``op["artifact"]`` by id.
        """
        if not self._accepts(op):
            return False
        if op["op"] == "session.snapshot":
            self._from_snapshot(op)
        else:
            handler = self._handlers.get(str(op.get("op")))
            if handler is not None:
                handler(op)
        self._seq = op["seq"]
        return True

    # -- the guard ------------------------------------------------------------

    def _envelope_ok(self, op: object) -> bool:
        if not isinstance(op, dict) or op.get("v") != 1:
            return False
        if not _is_seq(op.get("seq")) or op["seq"] <= self._seq:
            return False
        sid = op.get("sid")
        return isinstance(sid, str) and sid != ""

    def _accepts(self, op: object) -> bool:
        if not isinstance(op, dict) or not self._envelope_ok(op):
            return False
        if op.get("op") == "session.snapshot":
            return isinstance(op.get("session"), dict)
        return self._sid is not None and op["sid"] == self._sid

    # -- session.snapshot -----------------------------------------------------

    def _from_snapshot(self, op: Op) -> None:
        sid = str(op["sid"])
        at = op.get("at", 0)
        self._sid = sid
        self._session = _session_row(op["session"], sid)
        self._turns = {}
        self._block_turn = {}
        for index, row in enumerate(_rows(op.get("turns")), start=1):
            self._snapshot_turn(row, index, at)
        self._tasks = {
            row["id"]: _task_row(row, sid, None, False) for row in _rows(op.get("tasks"))
        }
        self._asks = {}
        for row in _rows(op.get("asks")):
            ask = _ask_row(row, sid, at, ASK_ROW_KEYS)
            if ask is not None:
                self._asks[ask["id"]] = ask
        self._artifacts = {row["id"]: _artifact_row(row, sid) for row in _rows(op.get("artifacts"))}

    def _snapshot_turn(self, row: Rec, index: int, at: object) -> None:
        seq = row["seq"] if _is_seq(row.get("seq")) else index
        turn = _turn_row(row, self._sid or "", seq, at, TURN_ROW_KEYS)
        blocks = row.get("blocks")
        items = blocks if isinstance(blocks, list) else []
        built = [_block_row(item, turn["id"], at, BLOCK_ROW_KEYS) for item in items]
        turn["blocks"] = [block for block in built if block is not None]
        self._turns[turn["id"]] = turn
        for block in turn["blocks"]:
            self._block_turn[block["id"]] = turn["id"]

    # -- one method per op ----------------------------------------------------

    def _session_patch(self, op: Op) -> None:
        self._session.update(_pick(op.get("patch"), SESSION_KEYS))
        _normalize_session(self._session)

    def _turn_open(self, op: Op) -> None:
        row = op.get("turn")
        if not isinstance(row, dict) or not _has_id(row) or row["id"] in self._turns:
            return
        self._turns[row["id"]] = _turn_row(row, op["sid"], op["seq"], op.get("at"), TURN_OPEN_KEYS)

    def _turn_close(self, op: Op) -> None:
        turn = self._turns.get(_str_key(op, "turnId"))
        status = op.get("status")
        if turn is None or turn["status"] != "running" or status not in TURN_ENDS:
            return
        turn["status"] = status
        turn["endedAt"] = op.get("at")
        if isinstance(op.get("usage"), dict):
            turn["usage"] = op["usage"]
        _settle_blocks(turn, str(status), op.get("at"))

    def _block_add(self, op: Op) -> None:
        row = op.get("block")
        turn_id = row.get("turnId") if isinstance(row, dict) else None
        turn = self._turns.get(turn_id) if isinstance(turn_id, str) else None
        block = _block_row(row, turn["id"], op.get("at"), BLOCK_SET) if turn else None
        if turn is None or block is None or block["id"] in self._block_turn:
            return
        turn["blocks"].append(block)
        self._block_turn[block["id"]] = turn["id"]

    def _find_block(self, block_id: str) -> Rec | None:
        turn = self._turns.get(self._block_turn.get(block_id, ""))
        if turn is None:
            return None
        return next((block for block in turn["blocks"] if block["id"] == block_id), None)

    def _block_patch(self, op: Op) -> None:
        block = self._find_block(_str_key(op, "blockId"))
        if block is None:
            return
        block.update(_pick(op.get("patch"), BLOCK_SET))
        _closed(block, "state", BLOCK_STATES, "running")
        append = op.get("append")
        if isinstance(append, str) and append:
            block["body"] = str(block.get("body", "")) + append

    def _block_close(self, op: Op) -> None:
        block = self._find_block(_str_key(op, "blockId"))
        if block is None or op.get("state") not in BLOCK_ENDS:
            return
        block.update(_pick(op.get("patch"), BLOCK_FIELDS))
        block["state"] = op["state"]
        block["endedAt"] = op.get("at")

    def _task_upsert(self, op: Op) -> None:
        row = op.get("task")
        if isinstance(row, dict) and _has_id(row):
            self._tasks[row["id"]] = _task_row(row, op["sid"], self._tasks.get(row["id"]), True)

    def _ask_open(self, op: Op) -> None:
        row = op.get("ask")
        if not isinstance(row, dict) or not _has_id(row) or row["id"] in self._asks:
            return
        ask = _ask_row(row, op["sid"], op.get("at"), ASK_OPEN_KEYS)
        if ask is not None:
            self._asks[ask["id"]] = ask

    def _ask_resolve(self, op: Op) -> None:
        ask = self._asks.get(_str_key(op, "askId"))
        state = op.get("state", "answered")
        if ask is None or ask["state"] != "open" or state not in ASK_ENDS:
            return
        ask["state"] = state
        for key in ("answer", "note"):
            if isinstance(op.get(key), str):
                ask[key] = op[key]
        if op.get("dismissed") is True:
            ask["dismissed"] = True

    def _artifact_add(self, op: Op) -> None:
        row = op.get("artifact")
        if isinstance(row, dict) and _has_id(row):
            self._artifacts[row["id"]] = _artifact_row(row, op["sid"])

    # -- reads ----------------------------------------------------------------

    def snapshot(self, at: int) -> Op | None:
        """``{"v": 1, "sid", "seq": last_seq, "at": at, "op":
        "session.snapshot", "session", "turns", "tasks", "asks",
        "artifacts"}`` of the folded state; deep copies (changing the
        result never changes the fold). None before the first snapshot."""
        if self._sid is None:
            return None
        return copy.deepcopy(
            {
                "v": 1,
                "sid": self._sid,
                "seq": self._seq,
                "at": at,
                "op": "session.snapshot",
                "session": self._session,
                "turns": list(self._turns.values()),
                "tasks": list(self._tasks.values()),
                "asks": list(self._asks.values()),
                "artifacts": list(self._artifacts.values()),
            }
        )

    def session(self) -> Rec | None:
        """A copy of the session row (``id`` included); None before the first snapshot."""
        return copy.deepcopy(self._session) if self._sid is not None else None

    def open_asks(self) -> list[Rec]:
        """Copies of the asks whose ``state`` is ``open``, oldest first."""
        return [copy.deepcopy(ask) for ask in self._asks.values() if ask["state"] == "open"]

    def running(self) -> bool:
        """True when a turn's ``status`` is ``running``."""
        return any(turn["status"] == "running" for turn in self._turns.values())
