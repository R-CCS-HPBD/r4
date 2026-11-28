"""The bridge link of ``r4 web`` (lane UX-W3, task w3-05).

The link writes the TUI's own bridge lines, projects both directions with
the native emitter of lane UX-V1, queues messages while a turn runs, and
answers Asks by the id the bridge sent. A recorded bridge stream driven
through the link gives the same ops as projecting the recording directly.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from r4.companion.ui.view_ops import create_projection, project
from r4.companion.ui.view_ops_state import Projection, WireEntry
from r4.web_local.link import BridgeLink

REPO = Path(__file__).resolve().parents[2]
RECORDINGS = (
    REPO / "packages" / "r4-tui-v3" / "tests" / "pty-live" / "fixture-bridge" / "recordings"
)


class FakeChannel:
    def __init__(self) -> None:
        self.lines: list[dict[str, Any]] = []
        self.raw: list[str] = []
        self.fail = False
        self.closed = False

    def write_line(self, line: str) -> None:
        if self.fail:
            raise OSError("pipe closed")
        assert "\n" not in line
        self.raw.append(line)
        self.lines.append(json.loads(line))

    def close(self) -> None:
        self.closed = True


class Harness:
    def __init__(self, projector: Any = None, exit_projector: Any = None) -> None:
        self.channel = FakeChannel()
        self.batches: list[list[dict[str, Any]]] = []
        self.seen: list[tuple[str, dict[str, Any]]] = []
        kwargs: dict[str, Any] = {"clock": lambda: 0}
        kwargs["projector"] = projector or self._spy
        if exit_projector is not None:
            kwargs["exit_projector"] = exit_projector
        self.link = BridgeLink(self.channel, self.batches.append, **kwargs)

    def _spy(self, p: Projection, entry: WireEntry) -> list[dict[str, Any]]:
        self.seen.append((entry.dir, entry.line))
        return project(p, entry)

    @property
    def ops(self) -> list[dict[str, Any]]:
        return [op for batch in self.batches for op in batch]

    def started(self) -> Harness:
        self.link.start({})
        self.link.on_line(
            _reply(1, {"session": {"id": "s1", "name": "n"}, "config": {}, "messages": []})
        )
        return self


def _reply(request_id: int, result: dict[str, Any]) -> str:
    return json.dumps({"id": request_id, "ok": True, "result": result})


def _approval(request_id: Any = 1) -> dict[str, Any]:
    return {
        "approval_request": {
            "id": request_id,
            "tool": "shell_exec",
            "description": "Run it",
            "options": ["once", "always", "reject"],
        }
    }


def _question(request_id: Any = 1) -> dict[str, Any]:
    return {"ask_user_request": {"id": request_id, "question": "Which?", "options": ["a", "b"]}}


# -- start ------------------------------------------------------------------------


def test_start_writes_initialize_and_is_busy_until_reply() -> None:
    h = Harness()
    h.link.start({"model": "m1"})
    initialize = {"id": 1, "method": "initialize", "params": {"model": "m1"}}
    assert h.channel.lines == [initialize]
    assert h.seen[0] == ("in", initialize)
    assert (h.link.busy, h.link.ready.is_set(), h.link.sid) == (True, False, None)


def test_initialize_reply_makes_the_link_ready() -> None:
    h = Harness()
    h.link.start({})
    h.link.on_line(_reply(1, {"session": {"id": "s1"}, "config": {}, "messages": []}))
    assert h.link.ready.is_set()
    assert (h.link.sid, h.link.busy, h.link.error, h.link.closed) == ("s1", False, "", False)
    assert [op["op"] for op in h.ops] == ["session.snapshot"]


def test_start_twice_raises() -> None:
    h = Harness()
    h.link.start({})
    with pytest.raises(RuntimeError):
        h.link.start({})


def test_initialize_failure_closes_the_link() -> None:
    h = Harness()
    h.link.start({})
    assert h.link.send_text("early") == "queued"
    h.link.on_line(json.dumps({"id": 1, "ok": False, "error": {"message": "no model"}}))
    assert h.link.ready.is_set()
    assert (h.link.error, h.link.closed, h.link.queued, h.link.sid) == ("no model", True, 0, None)
    assert h.link.send_text("x") == "closed"
    assert len(h.channel.lines) == 1


def test_initialize_failure_without_message() -> None:
    h = Harness()
    h.link.start({})
    h.link.on_line(json.dumps({"id": 1, "ok": False}))
    assert h.link.error == "initialize failed"


# -- messages and queue -----------------------------------------------------------


def test_message_queued_during_initialize_is_sent_after_it() -> None:
    h = Harness()
    h.link.start({})
    assert h.link.send_text("  hello  ") == "queued"
    h.link.on_line(_reply(1, {"session": {"id": "s1"}, "config": {}, "messages": []}))
    assert h.channel.lines[-1] == {"id": 2, "method": "send_message", "params": {"text": "hello"}}
    assert h.link.busy and h.link.queued == 0


def test_send_queue_and_drain_in_order() -> None:
    h = Harness().started()
    assert h.link.send_text("one") == "sent"
    assert h.link.send_text("two") == "queued"
    assert h.link.send_text("three") == "queued"
    assert h.link.queued == 2
    h.link.on_line(_reply(2, {"response": "ok"}))
    assert h.channel.lines[-1] == {"id": 3, "method": "send_message", "params": {"text": "two"}}
    h.link.on_line(_reply(3, {"response": "ok"}))
    assert h.channel.lines[-1]["params"] == {"text": "three"}
    h.link.on_line(_reply(4, {"response": "ok"}))
    assert not h.link.busy and h.link.queued == 0


def test_reply_to_another_id_does_not_end_the_turn() -> None:
    h = Harness().started()
    h.link.send_text("one")
    h.link.on_line(_reply(99, {}))
    assert h.link.busy


def test_send_text_rejects_empty() -> None:
    h = Harness().started()
    with pytest.raises(ValueError):
        h.link.send_text("   ")


def test_clear_queue() -> None:
    h = Harness().started()
    h.link.send_text("one")
    h.link.send_text("two")
    h.link.send_text("three")
    assert h.link.clear_queue() == 2
    assert h.link.clear_queue() == 0
    h.link.on_line(_reply(2, {}))
    assert not h.link.busy


def test_write_failure_closes_the_link() -> None:
    h = Harness().started()
    h.channel.fail = True
    assert h.link.send_text("one") == "closed"
    assert h.link.closed
    assert h.link.send_text("two") == "closed"


# -- asks ---------------------------------------------------------------------------


def test_answer_approval_uses_the_wire_id_as_sent() -> None:
    h = Harness().started()
    h.link.send_text("go")
    h.link.on_line(json.dumps(_approval(1)))
    assert h.link.answer_approval("1", "once") is True
    assert h.channel.lines[-1] == {"approval_response": {"id": 1, "decision": "once"}}
    assert ("in", {"approval_response": {"id": 1, "decision": "once"}}) in h.seen
    assert any(op["op"] == "ask.resolve" and op["askId"] == "approval:1" for op in h.ops)
    assert h.link.answer_approval("1", "once") is False


def test_answer_approval_string_id() -> None:
    h = Harness().started()
    h.link.on_line(_approval("ap-7"))
    assert h.link.answer_approval("ap-7", "reject")
    assert h.channel.lines[-1] == {"approval_response": {"id": "ap-7", "decision": "reject"}}


@pytest.mark.parametrize(("aid", "decision"), [("1", "maybe"), ("1", ""), ("2", "once")])
def test_answer_approval_refusals_write_nothing(aid: str, decision: str) -> None:
    h = Harness().started()
    h.link.on_line(json.dumps(_approval(1)))
    count = len(h.channel.lines)
    assert h.link.answer_approval(aid, decision) is False
    assert len(h.channel.lines) == count


def test_answer_question_and_dismiss() -> None:
    h = Harness().started()
    h.link.on_line(json.dumps(_question(4)))
    h.link.on_line(json.dumps(_question(5)))
    assert h.link.answer_question("4", "a") is True
    assert h.channel.lines[-1] == {"ask_user_response": {"id": 4, "answer": "a"}}
    assert h.link.answer_question("5", None) is True
    assert h.channel.lines[-1] == {"ask_user_response": {"id": 5, "answer": None}}
    assert h.link.answer_question("4", "again") is False


def test_answer_question_rejects_non_string_answer() -> None:
    h = Harness().started()
    h.link.on_line(json.dumps(_question(4)))
    assert h.link.answer_question("4", 3) is False  # type: ignore[arg-type]
    assert h.link.answer_question("4", "ok") is True


# -- cancel ---------------------------------------------------------------------------


def test_cancel_only_while_a_turn_runs() -> None:
    h = Harness()
    h.link.start({})
    assert h.link.cancel() is False
    h.link.on_line(_reply(1, {"session": {"id": "s1"}, "config": {}, "messages": []}))
    assert h.link.cancel() is False
    h.link.send_text("go")
    assert h.link.cancel() is True
    assert h.channel.lines[-1] == {"cancel_turn": True}
    assert h.link.busy


# -- lines ignored ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw", ["", "not json", "[1,2]", json.dumps({"view_op": {"seq": 1}}), None, 5]
)
def test_ignored_lines_are_not_projected(raw: Any) -> None:
    h = Harness().started()
    before = len(h.seen)
    h.link.on_line(raw)
    assert len(h.seen) == before


def test_bytes_and_dict_lines_are_accepted() -> None:
    h = Harness()
    h.link.start({})
    h.link.on_line(_reply(1, {"session": {"id": "s1"}, "config": {}, "messages": []}).encode())
    assert h.link.sid == "s1"
    h.link.on_line({"session_title": {"session_id": "s1", "name": "T"}})
    assert h.ops[-1]["op"] == "session.patch"


def test_sink_is_not_called_for_lines_without_ops() -> None:
    h = Harness()
    h.link.start({})
    assert h.batches == []


def test_projector_error_is_counted_and_bookkeeping_runs() -> None:
    def broken(p: Projection, entry: WireEntry) -> list[dict[str, Any]]:
        raise RuntimeError("boom")

    h = Harness(projector=broken)
    h.link.start({})
    h.link.on_line(_reply(1, {"session": {"id": "s1"}}))
    assert h.link.ready.is_set()
    assert h.link.projection_errors == 2
    h.link.on_line(json.dumps(_approval(2)))
    assert h.link.answer_approval("2", "once")


# -- exit -----------------------------------------------------------------------------


def test_exit_before_initialize_sets_error_and_ready() -> None:
    calls: list[tuple[int, Any]] = []

    def exit_projector(p: Projection, at: int, code: Any) -> list[dict[str, Any]]:
        calls.append((at, code))
        return []

    h = Harness(exit_projector=exit_projector)
    h.link.start({})
    h.link.on_exit(1)
    h.link.on_exit(2)
    assert calls == [(0, 1)]
    assert h.link.ready.is_set() and h.link.closed
    assert h.link.error == "bridge exited (code 1)"


def test_exit_code_none_prints_question_mark() -> None:
    h = Harness()
    h.link.start({})
    h.link.on_exit(None)
    assert h.link.error == "bridge exited (code ?)"


def test_exit_after_start_emits_bridge_exit_ops_and_drops_state() -> None:
    h = Harness().started()
    h.link.send_text("go")
    h.link.send_text("later")
    h.link.on_line(json.dumps(_approval(1)))
    h.link.on_exit(137)
    assert h.link.error == ""
    assert h.link.closed and h.link.queued == 0
    assert any(op["op"] == "turn.close" for op in h.ops)
    assert h.link.answer_approval("1", "once") is False
    assert h.link.send_text("x") == "closed"


# -- recorded stream ------------------------------------------------------------------


def _recording(name: str) -> list[dict[str, Any]]:
    return [json.loads(raw) for raw in (RECORDINGS / f"{name}.jsonl").read_text().splitlines()]


def _expected_ops(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    projection = create_projection()
    out: list[dict[str, Any]] = []
    for entry in entries:
        out.extend(project(projection, WireEntry(at=0, dir=entry["dir"], line=entry["line"])))
    return out


def _drive(link: BridgeLink, entry: dict[str, Any]) -> None:
    line = entry["line"]
    if entry["dir"] == "out":
        link.on_line(json.dumps(line))
    elif line.get("method") == "initialize":
        link.start(line["params"])
    elif line.get("method") == "send_message":
        assert link.send_text(line["params"]["text"]) == "sent"
    elif "approval_response" in line:
        assert link.answer_approval(
            str(line["approval_response"]["id"]), line["approval_response"]["decision"]
        )
    elif "ask_user_response" in line:
        assert link.answer_question(
            str(line["ask_user_response"]["id"]), line["ask_user_response"]["answer"]
        )


def _rich_entries() -> list[dict[str, Any]]:
    """fx-rich without the ``inspect_subagent`` exchange (id 3): the link never sends it."""
    return [entry for entry in _recording("fx-rich") if entry["line"].get("id") != 3]


def _written_by_console(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [entry["line"] for entry in entries if entry["dir"] == "in"]


def test_recorded_rich_stream_through_the_link_gives_the_native_ops() -> None:
    entries = _rich_entries()
    h = Harness(projector=project)
    for entry in entries:
        _drive(h.link, entry)
    assert h.ops == _expected_ops(entries)
    assert h.channel.lines == _written_by_console(entries)
    assert (h.link.sid, h.link.busy) == ("fx-frozen", False)


class StrictChannel(FakeChannel):
    """Writes as a text pipe with strict UTF-8 does (``process.BridgeProcess``)."""

    def write_line(self, line: str) -> None:
        line.encode("utf-8")
        super().write_line(line)


def test_a_lone_surrogate_in_a_message_does_not_close_the_link() -> None:
    # json.loads of a browser body can give a lone surrogate; a strict UTF-8
    # pipe raised UnicodeEncodeError (a ValueError), which closed the session.
    harness = Harness()
    harness.channel = StrictChannel()
    harness.link = BridgeLink(harness.channel, harness.batches.append, clock=lambda: 0)
    harness.started()
    assert harness.link.send_text("half \ud83d") == "sent"
    assert not harness.link.closed
    assert harness.channel.lines[-1]["params"]["text"] == "half \ud83d"
