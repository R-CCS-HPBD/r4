"""The snapshot fold of ``r4 web`` (lane UX-W3, task w3-03).

A client that reconnects past the ring gets one ``session.snapshot`` built
from the folded ops (plan section 3.4). Every snapshot validates against
``contracts/view/v1/view.schema.json``; a recorded bridge stream, projected
by the native emitter of lane UX-V1, folds to a valid snapshot.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from r4.companion.ui.view_ops import create_projection, project
from r4.companion.ui.view_ops_state import WireEntry
from r4.web_local.fold import SnapshotFold

REPO = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((REPO / "contracts" / "view" / "v1" / "view.schema.json").read_text())
RECORDINGS = (
    REPO / "packages" / "r4-tui-v3" / "tests" / "pty-live" / "fixture-bridge" / "recordings"
)
SID = "s1"


def _validate_snapshot(op: dict[str, Any]) -> None:
    schema = {"$ref": "#/$defs/SessionSnapshotOp", "$defs": SCHEMA["$defs"]}
    jsonschema.Draft202012Validator(schema).validate(op)


class Ops:
    """Builds ops of one session with consecutive seq numbers."""

    def __init__(self, sid: str = SID) -> None:
        self.sid = sid
        self.seq = 0

    def __call__(self, name: str, at: int = 1000, **fields: Any) -> dict[str, Any]:
        self.seq += 1
        return {"v": 1, "sid": self.sid, "seq": self.seq, "at": at, "op": name, **fields}

    def snapshot(self, at: int = 1000, **fields: Any) -> dict[str, Any]:
        base: dict[str, Any] = {
            "session": {
                "id": self.sid,
                "title": "t",
                "venue": "local",
                "model": "m",
                "mode": "chat",
            },
            "turns": [],
            "tasks": [],
            "asks": [],
            "artifacts": [],
        }
        base.update(fields)
        return self("session.snapshot", at, **base)


def _started(*more: dict[str, Any]) -> tuple[SnapshotFold, Ops]:
    fold = SnapshotFold()
    ops = Ops()
    assert fold.apply(ops.snapshot())
    for op in more:
        fold.apply(op)
    return fold, ops


def _turn(fold: SnapshotFold, index: int = 0) -> dict[str, Any]:
    snap = fold.snapshot(5000)
    assert snap is not None
    turn: dict[str, Any] = snap["turns"][index]
    return turn


def _open_turn(fold: SnapshotFold, ops: Ops, turn_id: str = "t1", at: int = 1100) -> None:
    assert fold.apply(ops("turn.open", at, turn={"id": turn_id, "user": "hi"}))


def _add_block(
    fold: SnapshotFold, ops: Ops, block_id: str, kind: str = "text", **extra: Any
) -> None:
    block = {"id": block_id, "turnId": "t1", "kind": kind, **extra}
    assert fold.apply(ops("block.add", 1200, block=block))


# -- start and envelope -------------------------------------------------------------


def test_nothing_before_the_first_snapshot() -> None:
    fold = SnapshotFold()
    ops = Ops()
    assert fold.apply(ops("turn.open", turn={"id": "t1"})) is False
    assert (fold.sid, fold.last_seq, fold.snapshot(1), fold.session()) == (None, 0, None, None)
    assert fold.open_asks() == []
    assert fold.running() is False


def test_snapshot_starts_the_session_with_defaults() -> None:
    fold = SnapshotFold()
    op = {
        "v": 1,
        "sid": SID,
        "seq": 4,
        "at": 10,
        "op": "session.snapshot",
        "session": {"id": SID},
        "turns": [],
        "tasks": [],
        "asks": [],
        "artifacts": [],
    }
    assert fold.apply(op)
    assert fold.sid == SID
    assert fold.last_seq == 4
    assert fold.session() == {
        "id": SID,
        "project": "",
        "title": "",
        "venue": "",
        "model": "",
        "mode": "chat",
        "state": "idle",
        "ctxPct": 0,
        "detail": "full",
    }


@pytest.mark.parametrize(
    "change",
    [
        {"v": 2},
        {"seq": 1},
        {"seq": 0},
        {"seq": True},
        {"seq": "9"},
        {"sid": ""},
        {"sid": 5},
    ],
)
def test_bad_envelopes_are_ignored(change: dict[str, Any]) -> None:
    fold, ops = _started()
    op = ops("session.patch", patch={"title": "new"})
    op.update(change)
    assert fold.apply(op) is False
    assert fold.session()["title"] == "t"  # type: ignore[index]
    assert fold.last_seq == 1


def test_non_dict_is_ignored() -> None:
    fold, _ = _started()
    assert fold.apply([1, 2]) is False  # type: ignore[arg-type]


def test_an_op_of_another_session_is_ignored() -> None:
    fold, ops = _started()
    other = Ops("s2")
    other.seq = 5
    assert fold.apply(other("session.patch", patch={"title": "x"})) is False
    assert fold.session()["title"] == "t"  # type: ignore[index]


def test_unknown_op_is_consumed_without_change() -> None:
    fold, ops = _started()
    before = fold.snapshot(1)
    assert fold.apply(ops("session.rewind", turnId="t1"))
    assert fold.last_seq == 2
    after = fold.snapshot(1)
    assert after is not None and before is not None
    assert {**after, "seq": 0} == {**before, "seq": 0}


def test_later_snapshot_replaces_everything() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    assert fold.apply(ops.snapshot(session={"id": SID, "title": "fresh"}))
    snap = fold.snapshot(9)
    assert snap is not None
    assert snap["turns"] == []
    assert snap["session"]["title"] == "fresh"


def test_snapshot_without_session_dict_is_ignored() -> None:
    fold, ops = _started()
    bad = ops("session.snapshot", session="x", turns=[], tasks=[], asks=[], artifacts=[])
    assert fold.apply(bad) is False
    assert fold.session()["title"] == "t"  # type: ignore[index]


# -- session.patch ------------------------------------------------------------------


def test_session_patch_sets_listed_keys_only() -> None:
    fold, ops = _started()
    patch = {
        "title": "T2",
        "ctxPct": 42,
        "state": "working",
        "liveTok": 7,
        "bogus": 1,
        "model": None,
    }
    assert fold.apply(ops("session.patch", patch=patch))
    session = fold.session()
    assert session is not None
    assert (session["title"], session["ctxPct"], session["state"], session["liveTok"]) == (
        "T2",
        42,
        "working",
        7,
    )
    assert "bogus" not in session
    assert session["model"] == "m"


def test_session_closed_list_values_fall_back_to_defaults() -> None:
    fold = SnapshotFold()
    ops = Ops()
    fold.apply(ops.snapshot(session={"id": SID, "mode": "", "state": "busy", "detail": "x"}))
    session = fold.session()
    assert session is not None
    assert (session["mode"], session["state"], session["detail"]) == ("chat", "idle", "full")


def test_session_copy_does_not_leak() -> None:
    fold, _ = _started()
    session = fold.session()
    assert session is not None
    session["title"] = "changed"
    assert fold.session()["title"] == "t"  # type: ignore[index]


# -- turns --------------------------------------------------------------------------


def test_turn_open_defaults() -> None:
    fold, ops = _started()
    _open_turn(fold, ops, at=1100)
    assert _turn(fold) == {
        "id": "t1",
        "sessionId": SID,
        "seq": 2,
        "user": "hi",
        "blocks": [],
        "status": "running",
        "startedAt": 1100,
    }
    assert fold.running()


def test_turn_open_twice_keeps_the_first() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    assert fold.apply(ops("turn.open", turn={"id": "t1", "user": "again"}))
    snap = fold.snapshot(1)
    assert snap is not None
    assert len(snap["turns"]) == 1
    assert snap["turns"][0]["user"] == "hi"


def test_turn_close_settles_running_blocks_but_not_tasks() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1")
    _add_block(fold, ops, "b2", "task")
    _add_block(fold, ops, "b3", "tool", state="failed")
    usage = {"tokIn": 10, "tokOut": 5}
    assert fold.apply(ops("turn.close", 2000, turnId="t1", status="done", usage=usage))
    turn = _turn(fold)
    assert (turn["status"], turn["endedAt"], turn["usage"]) == ("done", 2000, usage)
    states = {block["id"]: (block["state"], block.get("endedAt")) for block in turn["blocks"]}
    assert states == {"b1": ("ok", 2000), "b2": ("running", None), "b3": ("failed", None)}
    assert not fold.running()


def test_turn_close_stopped_settles_blocks_as_stopped() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1")
    fold.apply(ops("turn.close", 2000, turnId="t1", status="failed"))
    assert _turn(fold)["blocks"][0]["state"] == "stopped"


def test_turn_close_ignores_bad_status_unknown_turn_and_closed_turn() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    assert fold.apply(ops("turn.close", turnId="t1", status="running"))
    assert fold.apply(ops("turn.close", turnId="nope", status="done"))
    assert _turn(fold)["status"] == "running"
    fold.apply(ops("turn.close", 2000, turnId="t1", status="stopped"))
    fold.apply(ops("turn.close", 3000, turnId="t1", status="done"))
    assert (_turn(fold)["status"], _turn(fold)["endedAt"]) == ("stopped", 2000)


# -- blocks -------------------------------------------------------------------------


def test_block_add_defaults_and_unknown_turn() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1", summary="s")
    assert fold.apply(ops("block.add", block={"id": "b9", "turnId": "nope", "kind": "text"}))
    assert _turn(fold)["blocks"] == [
        {
            "id": "b1",
            "turnId": "t1",
            "kind": "text",
            "state": "running",
            "startedAt": 1200,
            "summary": "s",
        }
    ]


def test_block_add_repeated_id_is_kept_once() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1", summary="first")
    _add_block(fold, ops, "b1", summary="second")
    blocks = _turn(fold)["blocks"]
    assert [(b["id"], b["summary"]) for b in blocks] == [("b1", "first")]


def test_block_add_without_kind_is_skipped() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    assert fold.apply(ops("block.add", block={"id": "b1", "turnId": "t1"}))
    assert _turn(fold)["blocks"] == []


def test_block_patch_appends_and_sets_fields() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1")
    fold.apply(ops("block.patch", blockId="b1", append="Hel"))
    fold.apply(ops("block.patch", blockId="b1", append="lo"))
    fold.apply(
        ops("block.patch", blockId="b1", patch={"state": "waiting", "ref": {"askId": "a1"}, "x": 1})
    )
    block = _turn(fold)["blocks"][0]
    assert (block["body"], block["state"], block["ref"]) == ("Hello", "waiting", {"askId": "a1"})
    assert "x" not in block


def test_block_patch_body_then_append() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1", body="old")
    fold.apply(ops("block.patch", blockId="b1", patch={"body": "new "}, append="tail"))
    assert _turn(fold)["blocks"][0]["body"] == "new tail"


def test_block_close_sets_final_state_and_patch() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1", "tool")
    fold.apply(
        ops(
            "block.close",
            1500,
            blockId="b1",
            state="blocked",
            patch={"summary": "no", "state": "ok"},
        )
    )
    block = _turn(fold)["blocks"][0]
    assert (block["state"], block["endedAt"], block["summary"]) == ("blocked", 1500, "no")


def test_block_close_bad_state_or_unknown_block_changes_nothing() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1")
    assert fold.apply(ops("block.close", blockId="b1", state="running"))
    assert fold.apply(ops("block.close", blockId="zz", state="ok"))
    assert _turn(fold)["blocks"][0]["state"] == "running"
    assert "endedAt" not in _turn(fold)["blocks"][0]


# -- tasks, asks, artifacts ---------------------------------------------------------


def test_task_upsert_creates_merges_and_clears() -> None:
    fold, ops = _started()
    fold.apply(ops("task.upsert", task={"id": "k1"}))
    fold.apply(
        ops("task.upsert", task={"id": "k1", "kind": "agent", "title": "A", "activity": "x"})
    )
    fold.apply(ops("task.upsert", task={"id": "k1", "state": "running", "activity": None}))
    snap = fold.snapshot(1)
    assert snap is not None
    assert snap["tasks"] == [
        {
            "id": "k1",
            "sessionId": SID,
            "kind": "agent",
            "title": "A",
            "state": "running",
            "steerable": False,
        }
    ]


def test_ask_open_resolve_and_open_asks() -> None:
    fold, ops = _started()
    ask = {
        "id": "q1",
        "kind": "question",
        "prompt": "Which?",
        "options": [{"id": "a", "label": "A"}, 5],
        "allowNote": False,
    }
    fold.apply(ops("ask.open", 1300, ask=ask))
    fold.apply(ops("ask.open", 1400, ask={"id": "q2", "options": "nope"}))
    assert [a["id"] for a in fold.open_asks()] == ["q1"]
    row = fold.open_asks()[0]
    assert row == {
        "id": "q1",
        "sessionId": SID,
        "kind": "question",
        "prompt": "Which?",
        "state": "open",
        "openedAt": 1300,
        "options": [{"id": "a", "label": "A"}],
        "allowNote": False,
    }
    fold.apply(ops("ask.resolve", askId="q1", answer="a", note="n"))
    assert fold.open_asks() == []
    snap = fold.snapshot(1)
    assert snap is not None
    assert (snap["asks"][0]["state"], snap["asks"][0]["answer"], snap["asks"][0]["note"]) == (
        "answered",
        "a",
        "n",
    )


def test_ask_resolve_expired_and_bad_state() -> None:
    fold, ops = _started()
    fold.apply(
        ops(
            "ask.open",
            ask={
                "id": "q1",
                "kind": "approval",
                "prompt": "Run?",
                "options": [],
                "allowNote": True,
            },
        )
    )
    fold.apply(ops("ask.resolve", askId="q1", state="open"))
    assert fold.open_asks()[0]["state"] == "open"
    assert fold.open_asks()[0]["allowNote"] is True
    fold.apply(ops("ask.resolve", askId="q1", state="expired"))
    fold.apply(ops("ask.resolve", askId="q1", answer="late"))
    snap = fold.snapshot(1)
    assert snap is not None
    assert snap["asks"][0]["state"] == "expired"
    assert "answer" not in snap["asks"][0]


def test_ask_resolve_keeps_that_the_user_dismissed_it() -> None:
    """UX review 2026-12-30, web-next-rubric-12: a dismissed question stays
    told apart from one that ran out, in a snapshot too."""
    fold, ops = _started()
    for ask_id in ("q1", "q2"):
        ask = {"id": ask_id, "kind": "question", "prompt": "Which?", "options": []}
        fold.apply(ops("ask.open", ask=ask))
    fold.apply(ops("ask.resolve", askId="q1", state="expired", dismissed=True))
    fold.apply(ops("ask.resolve", askId="q2", state="expired"))
    snap = fold.snapshot(1)
    assert snap is not None
    _validate_snapshot(snap)
    by_id = {ask["id"]: ask for ask in snap["asks"]}
    assert by_id["q1"]["state"] == "expired" and by_id["q1"]["dismissed"] is True
    assert "dismissed" not in by_id["q2"]


def test_artifact_add_defaults_and_replace() -> None:
    fold, ops = _started()
    fold.apply(ops("artifact.add", artifact={"id": "f1"}))
    fold.apply(ops("artifact.add", artifact={"id": "f2", "kind": "diff", "title": "D", "ref": "r"}))
    fold.apply(ops("artifact.add", artifact={"id": "f1", "title": "F", "ref": "x"}))
    snap = fold.snapshot(1)
    assert snap is not None
    assert snap["artifacts"] == [
        {"id": "f1", "sessionId": SID, "kind": "file", "title": "F", "ref": "x"},
        {"id": "f2", "sessionId": SID, "kind": "diff", "title": "D", "ref": "r"},
    ]


# -- snapshot output ----------------------------------------------------------------


def test_snapshot_envelope_and_deep_copy() -> None:
    fold, ops = _started()
    _open_turn(fold, ops)
    _add_block(fold, ops, "b1", body="x")
    snap = fold.snapshot(777)
    assert snap is not None
    assert (snap["v"], snap["sid"], snap["seq"], snap["at"], snap["op"]) == (
        1,
        SID,
        3,
        777,
        "session.snapshot",
    )
    snap["turns"][0]["blocks"][0]["body"] = "changed"
    snap["session"]["title"] = "changed"
    again = fold.snapshot(777)
    assert again is not None
    assert again["turns"][0]["blocks"][0]["body"] == "x"
    assert again["session"]["title"] == "t"
    _validate_snapshot(again)


def test_snapshot_rows_are_normalized() -> None:
    """A native history snapshot has turns without ``sessionId``/``seq`` and
    blocks without ``turnId``/``summary``; the fold fills them."""
    fold = SnapshotFold()
    ops = Ops()
    turns = [
        {
            "id": "h1",
            "user": "q",
            "status": "done",
            "startedAt": 5,
            "endedAt": 5,
            "blocks": [
                {
                    "id": "h1:b1",
                    "kind": "text",
                    "state": "ok",
                    "body": "a",
                    "startedAt": 5,
                    "endedAt": 5,
                },
                {"id": "nokind"},
            ],
        },
        {"id": "h2", "user": "q2", "status": "weird", "blocks": []},
        {"user": "no id"},
    ]
    fold.apply(ops.snapshot(at=50, turns=turns))
    snap = fold.snapshot(60)
    assert snap is not None
    _validate_snapshot(snap)
    first, second = snap["turns"]
    assert (first["sessionId"], first["seq"], second["seq"], second["status"]) == (
        SID,
        1,
        2,
        "running",
    )
    assert first["blocks"] == [
        {
            "id": "h1:b1",
            "turnId": "h1",
            "kind": "text",
            "state": "ok",
            "body": "a",
            "startedAt": 5,
            "endedAt": 5,
            "summary": "",
        }
    ]
    assert second["startedAt"] == 50


def test_snapshot_turn_seq_uses_a_valid_row_seq() -> None:
    fold = SnapshotFold()
    ops = Ops()
    fold.apply(
        ops.snapshot(turns=[{"id": "a", "seq": 7}, {"id": "b", "seq": True}, {"id": "c", "seq": 0}])
    )
    snap = fold.snapshot(1)
    assert snap is not None
    assert [t["seq"] for t in snap["turns"]] == [7, 2, 3]


def test_snapshot_repeated_ids_keep_last_row_in_first_place() -> None:
    fold = SnapshotFold()
    ops = Ops()
    tasks = [{"id": "k1", "title": "one"}, {"id": "k2"}, {"id": "k1", "title": "two"}]
    fold.apply(ops.snapshot(tasks=tasks))
    snap = fold.snapshot(1)
    assert snap is not None
    assert [(t["id"], t["title"]) for t in snap["tasks"]] == [("k1", "two"), ("k2", "k2")]


def _recorded_ops(name: str) -> list[dict[str, Any]]:
    projection = create_projection()
    out: list[dict[str, Any]] = []
    for raw in (RECORDINGS / f"{name}.jsonl").read_text().splitlines():
        entry = json.loads(raw)
        out.extend(
            project(
                projection,
                WireEntry(at=1_000 + int(entry["t"]), dir=entry["dir"], line=entry["line"]),
            )
        )
    return out


@pytest.mark.parametrize("name", ["fx-rich", "fx-work", "fx-fail", "fx-quota"])
def test_recorded_stream_folds_to_a_valid_snapshot(name: str) -> None:
    ops = _recorded_ops(name)
    fold = SnapshotFold()
    for op in ops:
        fold.apply(op)
    assert fold.last_seq == max(op["seq"] for op in ops if op["sid"] == fold.sid)
    snap = fold.snapshot(99_999)
    assert snap is not None
    _validate_snapshot(snap)
    # Folding the snapshot again gives the same snapshot (replay-safe).
    again = SnapshotFold()
    again.apply(copy.deepcopy(snap))
    assert again.snapshot(99_999) == snap


def _rich_fold() -> SnapshotFold:
    fold = SnapshotFold()
    for op in _recorded_ops("fx-rich"):
        fold.apply(op)
    return fold


def _main_statuses(snap: dict[str, Any]) -> list[str]:
    return [turn["status"] for turn in snap["turns"] if "taskId" not in turn]


def test_rich_stream_closes_its_main_turn() -> None:
    fold = _rich_fold()
    snap = fold.snapshot(1)
    assert snap is not None
    assert _main_statuses(snap)[-1:] == ["done"]
    assert fold.running() is False


def test_rich_stream_resolves_its_asks() -> None:
    fold = _rich_fold()
    snap = fold.snapshot(1)
    assert snap is not None
    states = {ask["id"]: ask["state"] for ask in snap["asks"]}
    assert states == {"approval:1": "answered", "question:1": "answered"}
    assert fold.open_asks() == []
