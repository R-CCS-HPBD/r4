"""The dispatch, the emitter and the bridge mount of native view_op emission
(lane UX-V1). The handlers of the worker modules are replaced by recorders
here, so this file passes on the stubs; the real stream is checked in
test_bridge_view_ops_contract.py.
"""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from r4.companion.ui import bridge_server as bs
from r4.companion.ui import view_ops
from r4.companion.ui import view_ops_lines as lines_table
from r4.companion.ui.view_ops_state import (
    PendingRequest,
    Projection,
    WireEntry,
    create_projection,
    emit,
)
from r4.companion.ui.view_ops_turn import open_turn

REPO = Path(__file__).resolve().parents[2]
VIEW_SCHEMA = REPO / "contracts" / "view" / "v1" / "view.schema.json"
LINE_SCHEMA = REPO / "contracts" / "bridge" / "v1" / "lines" / "view_op.schema.json"
T = 1000


def line_validator() -> Draft202012Validator:
    """The validator of one ``{"view_op": ...}`` wire line."""
    view = json.loads(VIEW_SCHEMA.read_text(encoding="utf-8"))
    line = json.loads(LINE_SCHEMA.read_text(encoding="utf-8"))
    registry = Registry().with_resource(view["$id"], Resource.from_contents(view))
    return Draft202012Validator(line, registry=registry)


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, ...]]:
    """Every handler of a worker module, replaced by a recorder."""
    seen: list[tuple[Any, ...]] = []
    targets = {
        view_ops.asks: [
            "approval_envelope",
            "approval_request",
            "approval_response",
            "ask_user_request",
            "ask_user_response",
        ],
        view_ops.replies: ["turn_request", "turn_done", "turn_failed", "cost_envelope"],
        view_ops.session: ["session_reply"],
        view_ops.subagent: ["subagent_log"],
        view_ops.tools: ["tool_start"],
    }
    for module, names in targets.items():
        for name in names:
            monkeypatch.setattr(
                module, name, lambda *args, _name=name: seen.append((_name, *args[1:]))
            )
    return seen


def _p() -> Projection:
    p = create_projection()
    p.sid = "s1"
    return p


def _out(p: Projection, line: dict[str, Any]) -> list[dict[str, Any]]:
    return view_ops.project(p, WireEntry(at=T, dir="out", line=line))


def _in(p: Projection, line: dict[str, Any]) -> list[dict[str, Any]]:
    return view_ops.project(p, WireEntry(at=T, dir="in", line=line))


# -- project(): dispatch -----------------------------------------------------


def test_a_reply_is_named_by_the_request_it_answers(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "initialize", "params": {"a": 1}})
    assert p.pending == {"1": PendingRequest("initialize", {"a": 1})}
    _out(p, {"id": 1, "ok": True, "result": {"session": {"id": "s1"}}})
    assert calls == [("session_reply", T, {"session": {"id": "s1"}})]
    assert p.pending == {}


def test_a_failed_state_reply_is_the_callers_to_show(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "load_session"})
    _out(p, {"id": 1, "ok": False, "error": {"message": "no such session"}})
    _in(p, {"id": 2, "method": "inspect_subagent"})
    _out(p, {"id": 2, "ok": False, "error": {}})
    assert calls == []


def test_turn_methods_keep_the_user_line_and_end_the_turn(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "send_message", "params": {"text": "fit"}})
    _out(p, {"id": 1, "ok": True, "result": {"response": "done"}})
    _in(p, {"id": "r2", "method": "confirm_plan", "params": {}})
    _out(p, {"id": "r2", "ok": False, "error": {"message": "boom"}})
    assert calls == [
        ("turn_request", {"text": "fit"}),
        ("turn_done", T, {"response": "done"}),
        ("turn_request", {}),
        ("turn_failed", T, {"message": "boom"}),
    ]


def test_a_slash_command_that_cleared_answers_a_fresh_snapshot(
    calls: list[tuple[Any, ...]],
) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "dispatch_slash_command", "params": {"command": "/clear"}})
    state = {"session": {"id": "s1"}}
    _out(p, {"id": 1, "ok": True, "result": {"cleared": True, "state": state}})
    _in(p, {"id": 2, "method": "dispatch_slash_command", "params": {"command": "/status"}})
    _out(p, {"id": 2, "ok": True, "result": {"response": "ok"}})
    assert [call[0] for call in calls] == [
        "turn_request",
        "turn_done",
        "session_reply",
        "turn_request",
        "turn_done",
    ]
    assert calls[2] == ("session_reply", T, state)


def test_an_inspect_subagent_page_gets_the_event_table(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "inspect_subagent"})
    _out(p, {"id": 1, "ok": True, "result": {"session_id": "kid"}})
    assert calls == [("subagent_log", T, {"session_id": "kid"}, view_ops.EVENT_HANDLERS)]


def test_any_other_reply_only_keeps_the_session_fields_current(
    calls: list[tuple[Any, ...]],
) -> None:
    p = _p()
    _in(p, {"id": 1, "method": "session.rename"})
    ops = _out(p, {"id": 1, "ok": True, "result": {"session": {"id": "s1", "name": "new"}}})
    assert [(op["op"], op["patch"]) for op in ops] == [("session.patch", {"title": "new"})]
    assert _out(p, {"id": 77, "ok": True, "result": {"session": {"id": "s1", "name": "x"}}})[0][
        "patch"
    ] == {"title": "x"}
    assert calls == [] and p.unknown == {}


def test_envelopes_channels_and_answers_reach_their_module(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    _out(p, {"type": "cost", "payload": {"model": "m"}})
    _out(p, {"type": "approval_request", "payload": {"request_id": 1}})
    _out(p, {"type": "tool_call_start", "payload": {"tool_call_id": "c1", "name": "grep"}})
    _out(p, {"type": "tool_call_start", "payload": {"name": "grep", "args_summary": "x"}})
    _out(p, {"approval_request": {"id": 1, "tool": "grep"}})
    _out(p, {"ask_user_request": {"id": 2}})
    _in(p, {"approval_response": {"id": 1, "decision": "once"}})
    _in(p, {"ask_user_response": {"id": 2, "answer": "a"}})
    assert calls == [
        ("cost_envelope", T, {"model": "m"}),
        ("approval_envelope", {"request_id": 1}),
        ("tool_start", p.main, T, "c1", "grep", ""),
        ("approval_request", T, {"id": 1, "tool": "grep"}),
        ("ask_user_request", T, {"id": 2}),
        ("approval_response", T, {"id": 1, "decision": "once"}),
        ("ask_user_response", T, {"id": 2, "answer": "a"}),
    ]


def test_thinking_envelopes_and_legacy_events_use_the_session_thread() -> None:
    p = _p()
    ops = _out(p, {"type": "thinking_delta", "payload": {"text": "hm", "partial": True}})
    ops += _out(p, {"type": "thinking_delta", "payload": {"text": " ok", "partial": False}})
    ops += _out(p, {"type": "thinking_delta", "payload": {"text": "again"}})
    ops += _out(p, {"type": "thinking_done", "payload": {"summary_hint": "planned"}})
    ops += _out(p, {"event": {"type": "response_chunk", "message": "hello", "data": {}}})
    assert [op["op"] for op in ops] == [
        "turn.open",
        "session.patch",
        "block.add",
        "block.patch",
        "block.close",
        "block.add",
        "block.close",
        "block.add",
    ]
    assert ops[6]["patch"] == {"summary": "planned"}
    assert [op["seq"] for op in ops] == list(range(1, 9))


def test_turn_stopped_twice_closes_once_and_remembers_the_stop() -> None:
    p = _p()
    open_turn(p, p.main, T, "t1", "hi")
    ops = _out(p, {"turn_stopped": {"ok": True}})
    assert [(op["op"], op.get("status")) for op in ops] == [
        ("turn.close", "stopped"),
        ("session.patch", None),
    ]
    assert p.stopped is True
    assert _out(p, {"turn_stopped": {"ok": True}}) == []
    assert p.stopped is True


def test_turn_stopped_with_nothing_to_stop_remembers_nothing() -> None:
    idle = _p()
    _out(idle, {"turn_stopped": {"ok": True}})
    assert idle.stopped is False
    idle.pending_user = "queued"
    _out(idle, {"turn_stopped": {"ok": True}})
    assert (idle.stopped, idle.pending_user) == (True, None)


def test_a_session_title_of_this_session_patches_the_title() -> None:
    p = _p()
    assert _out(p, {"session_title": {"session_id": "other", "name": "x"}}) == []
    ops = _out(p, {"session_title": {"session_id": "s1", "name": "Residual fit"}})
    assert ops[0]["patch"] == {"title": "Residual fit"}


def test_dropped_lines_emit_nothing(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    dropped = [
        _out(p, {"team_event": {"run": 1}}),
        _out(p, {"type": "tool_call_end", "payload": {}}),
        _in(p, {"cancel_turn": True}),
        _in(p, {"id": 9, "method": "list_jobs"}),
    ]
    assert dropped == [[], [], [], []]
    assert p.unknown == {}
    assert calls == []


def test_unknown_lines_emit_nothing_and_are_counted(calls: list[tuple[Any, ...]]) -> None:
    p = _p()
    unknown = [
        _out(p, {"event": {"type": "brand_new"}}),
        _out(p, {"event": {"type": "brand_new"}}),
        _out(p, {"hello": 1}),
    ]
    assert unknown == [[], [], []]
    assert p.unknown == {"event:brand_new": 2, "unknown:hello": 1}
    assert calls == []


def test_every_ops_row_has_a_handler_and_every_handler_a_row() -> None:
    rows = sorted(key for key, row in view_ops.BRIDGE_LINES.items() if "ops" in row)
    # PORT_PENDING: ops rows only the TypeScript projection handles so far
    # (shell2 parity, 2026-12-04); every one of them is an ops row, none has
    # a handler here, and the set only shrinks.
    pending = lines_table.PORT_PENDING
    assert pending <= set(rows)
    assert len(pending) <= 8
    assert view_ops.handled_keys() == sorted(set(rows) - pending)
    assert view_ops.is_mapped("event", "tool_call") is True
    assert view_ops.is_mapped("channel", "team_event") is False
    assert view_ops.is_mapped("event", "brand_new") is None


def test_project_bridge_exit() -> None:
    p = _p()
    open_turn(p, p.main, T, "t1", "hi")
    ops = view_ops.project_bridge_exit(p, T + 1, 137)
    assert [op["op"] for op in ops] == ["block.add", "turn.close", "session.patch"]
    assert ops[0]["block"]["error"] == {"kind": "bridge_exit"}


# -- the emitter -------------------------------------------------------------


def _fake_projector(p: Projection, entry: WireEntry) -> list[dict[str, Any]]:
    """One ``session.patch`` per line; a ``boom`` line fails after its first op."""
    p.out = []
    p.sid = "s1"
    emit(p, entry.at, "session.patch", {"patch": {"title": f"{entry.dir}:{entry.line.get('n')}"}})
    if entry.line.get("boom"):
        raise RuntimeError("projection failed")
    if entry.line.get("twice"):
        emit(p, entry.at, "session.patch", {"patch": {"model": "m"}})
    return p.out


def _emitter(lines: list[str], **more: Any) -> view_ops.ViewOpEmitter:
    return view_ops.ViewOpEmitter(
        lines.append, clock=lambda: 4242, projector=_fake_projector, **more
    )


def test_the_emitter_writes_one_view_op_line_per_op() -> None:
    lines: list[str] = []
    emitter = _emitter(lines)
    written = [emitter.observe("out", {"n": 1, "twice": True}), emitter.observe("in", '{"n": 2}')]
    assert written == [2, 1]
    decoded = [json.loads(line) for line in lines]
    assert decoded[0] == {
        "view_op": {
            "v": 1,
            "sid": "s1",
            "seq": 1,
            "at": 4242,
            "op": "session.patch",
            "patch": {"title": "out:1"},
        }
    }
    assert [(list(line), line["view_op"]["seq"]) for line in decoded] == [
        (["view_op"], 1),
        (["view_op"], 2),
        (["view_op"], 3),
    ]
    assert decoded[2]["view_op"]["patch"] == {"title": "in:2"}
    assert (emitter.written, emitter.errors) == (3, 0)
    assert "\n" not in "".join(lines)


def test_every_line_the_emitter_writes_is_valid() -> None:
    lines: list[str] = []
    _emitter(lines).observe("out", {"n": 1, "twice": True})
    validator = line_validator()
    for line in lines:
        assert list(validator.iter_errors(json.loads(line))) == []
    assert list(validator.iter_errors({"view_op": {"v": 1}})) != []
    assert list(validator.iter_errors({"view_op": json.loads(lines[0])["view_op"], "id": 1})) != []


@pytest.mark.parametrize(
    "line",
    ["", "not json", "[1, 2]", "7", None, 7, ["x"], {"view_op": {"seq": 1}}, '{"view_op": {}}'],
)
def test_the_emitter_ignores_what_is_not_a_wire_object_and_its_own_lines(line: object) -> None:
    lines: list[str] = []
    emitter = _emitter(lines)
    assert emitter.observe("out", line) == 0
    assert lines == [] and emitter.errors == 0 and emitter.projection.seq == 0


def test_the_emitter_ignores_an_unknown_direction() -> None:
    lines: list[str] = []
    assert _emitter(lines).observe("sideways", {"n": 1}) == 0
    assert lines == []


def test_a_failing_projection_never_raises_and_leaves_no_hole_in_seq() -> None:
    lines: list[str] = []
    emitter = _emitter(lines)
    assert emitter.observe("out", {"n": 1, "boom": True}) == 1
    assert emitter.observe("out", {"n": 2}) == 1
    assert emitter.errors == 1
    assert [json.loads(line)["view_op"]["seq"] for line in lines] == [1, 2]


def test_a_failing_writer_never_raises() -> None:
    def closed(_line: str) -> None:
        raise BrokenPipeError

    emitter = view_ops.ViewOpEmitter(closed, clock=lambda: 1, projector=_fake_projector)
    assert emitter.observe("out", {"n": 1, "twice": True}) == 0
    assert emitter.errors == 1 and emitter.written == 0


def _run(threads: list[threading.Thread]) -> None:
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


def test_ops_of_two_threads_never_interleave() -> None:
    lines: list[str] = []
    emitter = _emitter(lines)

    def burst(name: int) -> None:
        for _ in range(200):
            emitter.observe("out", {"n": name, "twice": True})

    threads = [threading.Thread(target=burst, args=(n,)) for n in range(4)]
    _run(threads)
    ops = [json.loads(line)["view_op"] for line in lines]
    assert [op["seq"] for op in ops] == list(range(1, 1601))
    assert [sorted(op["patch"]) for op in ops] == [["title"], ["model"]] * 800


def test_the_default_clock_is_whole_epoch_milliseconds() -> None:
    now = view_ops.now_ms()
    assert isinstance(now, int) and now > 1_700_000_000_000


@pytest.mark.parametrize(
    ("environ", "on"),
    [({}, False), ({"R4_BRIDGE_VIEW_OPS": "0"}, False), ({"R4_BRIDGE_VIEW_OPS": "true"}, False)]
    + [({"R4_BRIDGE_VIEW_OPS": "1"}, True), ({"R4_BRIDGE_VIEW_OPS": " 1 "}, True)],
)
def test_emission_is_off_unless_the_environment_asks(environ: dict[str, str], on: bool) -> None:
    emitter = view_ops.emitter_from_env(lambda _line: None, environ)
    assert (emitter is not None) is on


# -- the bridge mount --------------------------------------------------------


def _server() -> tuple[bs.CompanionBridgeServer, io.StringIO]:
    server = bs.CompanionBridgeServer.__new__(bs.CompanionBridgeServer)
    wire = io.StringIO()
    server._output_lock = threading.Lock()
    server._wire = wire
    return server, wire


def _wire_lines(wire: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(raw) for raw in wire.getvalue().splitlines()]


def test_the_bridge_writes_no_view_op_line_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("R4_BRIDGE_VIEW_OPS", raising=False)
    server, wire = _server()
    mux = bs.StdinMultiplexer()
    assert server._mount_view_ops(mux) is False
    assert mux.on_line is None and "_view_ops" not in server.__dict__
    server._emit_line({"id": 1, "ok": True, "result": {"session": {"id": "s1"}}})
    mux._route('{"id": 2, "method": "get_state"}\n')
    assert _wire_lines(wire) == [{"id": 1, "ok": True, "result": {"session": {"id": "s1"}}}]
    assert mux.get(timeout=0) == '{"id": 2, "method": "get_state"}\n'


def test_a_mounted_bridge_writes_ops_after_the_line_they_come_from(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_BRIDGE_VIEW_OPS", "1")
    server, wire = _server()
    mux = bs.StdinMultiplexer()
    server._mount_view_ops(mux)
    emitter = server.__dict__["_view_ops"]
    emitter._projector = _fake_projector
    emitter._clock = lambda: 4242
    mux._route('{"id": 1, "method": "initialize", "n": "req"}\n')
    server._emit_line({"id": 1, "ok": True, "n": "reply", "twice": True})
    mux._route('{"approval_response": {"id": 3}, "n": "answer"}\n')
    lines = _wire_lines(wire)
    assert [next(iter(line)) for line in lines] == [
        "view_op",
        "id",
        "view_op",
        "view_op",
        "view_op",
    ]
    ops = [line["view_op"] for line in lines if "view_op" in line]
    assert [(op["seq"], op["patch"].get("title")) for op in ops] == [
        (1, "in:req"),
        (2, "out:reply"),
        (3, None),
        (4, "in:answer"),
    ]
    assert mux.get(timeout=0) == '{"id": 1, "method": "initialize", "n": "req"}\n'
    assert mux._approval_queue.get_nowait().startswith('{"approval_response"')


def test_the_emitter_sees_the_line_as_it_is_on_the_wire(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_BRIDGE_VIEW_OPS", "1")
    server, wire = _server()
    server._mount_view_ops(None)
    seen: list[tuple[str, Any]] = []
    server.__dict__["_view_ops"] = type(
        "Spy", (), {"observe": lambda _self, direction, line: seen.append((direction, line))}
    )()
    server._emit_line({"id": 1, "result": {"path": Path("a/b")}})
    assert seen == [("out", wire.getvalue().rstrip("\n"))]
    assert json.loads(seen[0][1])["result"]["path"] == "a/b"


def test_lines_of_two_threads_reach_the_emitter_in_wire_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A second thread that emits between the write of a line and its
    observation must wait: the emitter sees the lines in wire order."""
    monkeypatch.setenv("R4_BRIDGE_VIEW_OPS", "1")
    server, wire = _server()
    server._mount_view_ops(None)
    seen: list[Any] = []
    server.__dict__["_view_ops"] = type(
        "Spy", (), {"observe": lambda _self, _direction, line: seen.append(json.loads(line)["n"])}
    )()
    write = server._write_wire
    second = threading.Thread(target=server._emit_line, args=({"n": "second"},))

    def write_then_let_the_other_thread_in(encoded: str) -> None:
        write(encoded)
        if json.loads(encoded)["n"] == "first":
            second.start()
            second.join(timeout=0.3)

    server.__dict__["_write_wire"] = write_then_let_the_other_thread_in
    server._emit_line({"n": "first"})
    second.join(timeout=5)
    assert [line["n"] for line in _wire_lines(wire)] == ["first", "second"]
    assert seen == ["first", "second"]


def test_a_broken_emitter_or_observer_never_loses_a_line(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_args: Any) -> None:
        raise RuntimeError("observer failed")

    server, wire = _server()
    server.__dict__["_view_ops"] = type("Broken", (), {"observe": broken})()
    server._emit_line({"id": 1, "ok": True})
    assert _wire_lines(wire) == [{"id": 1, "ok": True}]
    mux = bs.StdinMultiplexer()
    mux.on_line = broken
    mux._route('{"id": 2, "method": "get_state"}\n')
    assert mux.get(timeout=0) == '{"id": 2, "method": "get_state"}\n'


def test_end_of_input_is_not_shown_to_the_observer() -> None:
    seen: list[str] = []
    mux = bs.StdinMultiplexer()
    mux.on_line = seen.append
    mux._route("")
    assert seen == [] and mux.closed
