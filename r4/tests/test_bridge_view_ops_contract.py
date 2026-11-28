"""Contract test of native view_op emission (lane UX-V1, the plan's
acceptance): the recorded bridge streams, replayed through the Python
projection, give the ops the TypeScript ``project()`` gives for them.

``contracts/view/v1/fixtures/fx-*.ops.jsonl`` are the ops of ``project()``
for the four recordings (the core package's contract-v1 test holds that), so
equal ops here means equal reducer state on both sides.

The bridge tests at the end mount the real projector on a bridge (no fake):
with ``R4_BRIDGE_VIEW_OPS`` unset the wire is exactly the recorded lines,
and with it set the same lines are there, in order, plus the ops.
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
from r4.companion.ui.view_ops_state import WireEntry

REPO = Path(__file__).resolve().parents[2]
RECORDINGS = (
    REPO / "packages" / "r4-tui-v3" / "tests" / "pty-live" / "fixture-bridge" / "recordings"
)
VIEW = REPO / "contracts" / "view" / "v1"
LINE_SCHEMA = REPO / "contracts" / "bridge" / "v1" / "lines" / "view_op.schema.json"
NAMES = ["fx-rich", "fx-fail", "fx-quota", "fx-work"]
# The recorder's frozen clock: 2026-11-24T00:00:00.000Z.
T0 = 1_795_478_400_000


def _jsonl(path: Path) -> list[dict[str, Any]]:
    text = path.read_text(encoding="utf-8")
    return [json.loads(raw) for raw in text.splitlines() if raw.strip()]


def _recording(name: str) -> list[dict[str, Any]]:
    return _jsonl(RECORDINGS / f"{name}.jsonl")


def _expected(name: str) -> list[dict[str, Any]]:
    return _jsonl(VIEW / "fixtures" / f"{name}.ops.jsonl")


def _replay(name: str) -> tuple[list[dict[str, Any]], view_ops.Projection]:
    projection = view_ops.create_projection()
    ops: list[dict[str, Any]] = []
    for row in _recording(name):
        entry = WireEntry(at=T0 + row["t"], dir=row["dir"], line=row["line"])
        ops.extend(view_ops.project(projection, entry))
    return ops, projection


def _op_validator() -> Draft202012Validator:
    return Draft202012Validator(json.loads((VIEW / "view.schema.json").read_text(encoding="utf-8")))


def _line_validator() -> Draft202012Validator:
    view = json.loads((VIEW / "view.schema.json").read_text(encoding="utf-8"))
    line = json.loads(LINE_SCHEMA.read_text(encoding="utf-8"))
    registry = Registry().with_resource(view["$id"], Resource.from_contents(view))
    return Draft202012Validator(line, registry=registry)


@pytest.mark.parametrize("name", NAMES)
def test_native_emission_gives_the_ops_of_project(name: str) -> None:
    ops, projection = _replay(name)
    expected = _expected(name)
    assert [op["op"] for op in ops] == [op["op"] for op in expected]
    for index, (mine, theirs) in enumerate(zip(ops, expected, strict=True)):
        assert mine == theirs, f"{name}: op {index + 1} differs"
    assert projection.unknown == {}


@pytest.mark.parametrize("name", NAMES)
def test_every_native_op_is_valid_and_seq_has_no_hole(name: str) -> None:
    ops, _ = _replay(name)
    validator = _op_validator()
    for op in ops:
        assert list(validator.iter_errors(op)) == [], op
    assert [op["seq"] for op in ops] == list(range(1, len(ops) + 1))


@pytest.mark.parametrize("name", NAMES)
def test_the_emitter_writes_the_same_ops_as_valid_wire_lines(name: str) -> None:
    lines: list[str] = []
    clock = {"at": T0}
    emitter = view_ops.ViewOpEmitter(lines.append, clock=lambda: clock["at"])
    for row in _recording(name):
        clock["at"] = T0 + row["t"]
        emitter.observe(row["dir"], json.dumps(row["line"]))
    assert emitter.errors == 0
    decoded = [json.loads(line) for line in lines]
    validator = _line_validator()
    for line in decoded:
        assert list(validator.iter_errors(line)) == []
    assert [line["view_op"] for line in decoded] == _expected(name)


# -- the real projector mounted on a bridge ----------------------------------


def _bridge(monkeypatch: pytest.MonkeyPatch, flag: bool) -> tuple[Any, Any, io.StringIO]:
    if flag:
        monkeypatch.setenv("R4_BRIDGE_VIEW_OPS", "1")
    else:
        monkeypatch.delenv("R4_BRIDGE_VIEW_OPS", raising=False)
    server = bs.CompanionBridgeServer.__new__(bs.CompanionBridgeServer)
    wire = io.StringIO()
    server._output_lock = threading.Lock()
    server._wire = wire
    mux = bs.StdinMultiplexer()
    assert server._mount_view_ops(mux) is flag
    return server, mux, wire


def _drive(server: Any, mux: Any, name: str) -> None:
    """The recording through the bridge: out-lines as the bridge writes
    them, in-lines as stdin hands them to the multiplexer."""
    clock = {"at": T0}
    emitter = server.__dict__.get("_view_ops")
    if emitter is not None:
        emitter._clock = lambda: clock["at"]
    for row in _recording(name):
        clock["at"] = T0 + row["t"]
        if row["dir"] == "out":
            server._emit_line(row["line"])
        else:
            mux._route(json.dumps(row["line"]) + "\n")


def _out_lines(name: str) -> list[dict[str, Any]]:
    return [row["line"] for row in _recording(name) if row["dir"] == "out"]


@pytest.mark.parametrize("name", NAMES)
def test_old_clients_are_unaffected_when_emission_is_off(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """No flag: the bridge writes the recorded lines and nothing else."""
    server, mux, wire = _bridge(monkeypatch, flag=False)
    _drive(server, mux, name)
    written = [json.loads(raw) for raw in wire.getvalue().splitlines()]
    assert written == _out_lines(name)


@pytest.mark.parametrize("name", NAMES)
def test_a_mounted_bridge_adds_the_ops_and_changes_no_other_line(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """The flag on, with the real projector: the recorded lines are all
    there, unchanged and in order, and the added lines are the ops of
    ``project()``."""
    server, mux, wire = _bridge(monkeypatch, flag=True)
    _drive(server, mux, name)
    written = [json.loads(raw) for raw in wire.getvalue().splitlines()]
    assert [line for line in written if "view_op" not in line] == _out_lines(name)
    assert [line["view_op"] for line in written if "view_op" in line] == _expected(name)
    assert server.__dict__["_view_ops"].errors == 0


def test_loading_the_session_again_keeps_counting() -> None:
    projection = view_ops.create_projection()
    rows = _recording("fx-fail")
    ops: list[dict[str, Any]] = []
    for row in [*rows, *rows[:2]]:
        entry = WireEntry(at=T0 + row["t"], dir=row["dir"], line=row["line"])
        ops.extend(view_ops.project(projection, entry))
    assert ops[-1]["op"] == "session.snapshot"
    assert [op["seq"] for op in ops] == list(range(1, len(ops) + 1))
