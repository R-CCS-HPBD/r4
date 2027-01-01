"""What the native view_op emitter gained on 2026-12-25: the port of the
next-shell parity wave of ``project()`` (2026-12-24, lane chat). Edited
files, the to-do list, the timing and the price of a turn, the ghost-update
warning, the model that answered, the chips of a prompt, what a citation
carries, a resumed session's own times and rows, the reason of an approval.

The cases and their expected values are those of
``packages/r4-console-core/tests/project/parity-chat.test.ts``; the three
recordings the fixtures hold (``test_bridge_view_ops_contract.py``) do not
reach them. Each wire goes through ``project()``, every op is checked
against the view contract, and the ops are folded by ``r4 web``'s own
reducer (``r4.web_local.fold``), which stands in for the TypeScript one.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from r4.companion.cancellation import STOPPED_MESSAGE
from r4.companion.ui import view_ops_history as history
from r4.companion.ui import view_ops_lib as lib
from r4.companion.ui import view_ops_todos as todos
from r4.companion.ui.view_ops import create_projection, project
from r4.companion.ui.view_ops_closing import ANSWER_KEEP, GHOST_WARNING
from r4.companion.ui.view_ops_edits import flush_edits, record_edit
from r4.companion.ui.view_ops_state import (
    OpenTool,
    Thread,
    WireEntry,
    first_line,
    js_count,
    js_one_line,
    js_tail,
    js_trim,
)
from r4.companion.ui.view_ops_todos import TodoItem
from r4.companion.ui.view_ops_turn import append_text, close_turn, open_turn
from r4.web_local.fold import SnapshotFold

REPO = Path(__file__).resolve().parents[2]
CORE = REPO / "packages" / "r4-console-core" / "src"
SCHEMA = json.loads((REPO / "contracts" / "view" / "v1" / "view.schema.json").read_text("utf-8"))
SID = "fx-frozen"
# The clock of the TypeScript test wire: 2026-11-24T00:00:00.000Z.
T0 = 1_795_478_400_000

Line = dict[str, Any]

DIFF = "\n".join(
    [
        "--- a/src/fit.py",
        "+++ b/src/fit.py",
        "@@ -1,3 +1,3 @@",
        " import numpy",
        "-rms = 0",
        "+rms = fit(picks)",
        " print(rms)",
    ]
)


class Wire:
    """Wire entries with a clock that moves 10 ms a line: the builder of
    ``packages/r4-console-core/tests/project/helpers.ts``."""

    def __init__(self) -> None:
        self.at = T0
        self.last_id = 0
        self.entries: list[WireEntry] = []

    def _push(self, direction: Any, line: Line) -> None:
        self.at += 10
        self.entries.append(WireEntry(at=self.at, dir=direction, line=line))

    def out(self, line: Line) -> None:
        self._push("out", line)

    def event(self, type_name: str, message: str = "", data: Line | None = None) -> None:
        self.out({"event": {"type": type_name, "message": message, "data": data or {}}})

    def envelope(self, type_name: str, payload: Line) -> None:
        self.out({"type": type_name, "payload": {"version": 1, "session_id": SID, **payload}})

    def request(self, method: str, params: Line | None = None) -> int:
        self.last_id += 1
        self._push("in", {"id": self.last_id, "method": method, "params": params or {}})
        return self.last_id

    def ok(self, request_id: int, result: Line | None = None) -> None:
        self.out({"id": request_id, "ok": True, "result": result or {}})

    def fail(self, request_id: int, error: Line) -> None:
        self.out({"id": request_id, "ok": False, "error": error})

    def init(self, session: Line | None = None, result: Line | None = None) -> None:
        """``initialize`` answered for the fixture session."""
        state = {
            "id": SID,
            "name": "fixture session",
            "model": "fixture-model",
            "interaction_mode": "chat",
            "venue": "local",
            **(session or {}),
        }
        base = {"session": state, "config": {"project_id": "example"}, "messages": []}
        self.ok(self.request("initialize"), {**base, **(result or {})})

    def turn(self, user: str, turn_id: str = "t1") -> int:
        """``send_message`` sent and its turn opened; the request id."""
        request_id = self.request("send_message", {"text": user})
        self.event("turn_opened", "", {"turn_id": turn_id})
        return request_id

    def call(self, call_id: str, name: str, args: Line, result: str) -> None:
        """A tool call announced by its legacy line, and its result."""
        announced = {"name": name, "arguments": json.dumps(args), "tool_call_id": call_id}
        self.event("tool_call", "", announced)
        self.event("tool_result", result, {"name": name, "result": result, "tool_call_id": call_id})

    def failed_call(self, call_id: str, name: str, arguments: str, error: str) -> None:
        self.event("tool_call", "", {"name": name, "arguments": arguments, "tool_call_id": call_id})
        failed = {"name": name, "tool_call_id": call_id, "status": "error", "result": error}
        self.event("tool_result", error, failed)

    def cost(self, turn: int, total: int, priced: bool = True) -> None:
        price = 0.002 if priced else 0
        self.envelope(
            "cost",
            {
                "model": "fx-model-b",
                "turn_tokens": turn,
                "total_tokens": total,
                "cost_usd_turn": price,
                "cost_usd_total": price,
                "price_known": priced,
                "context_used_tokens": 10,
                "context_limit_tokens": 100,
            },
        )


def _started(prompt: str = "go") -> tuple[Wire, int]:
    wire = Wire()
    wire.init()
    return wire, wire.turn(prompt)


def _is_contract_row(op: Line) -> bool:
    """A snapshot's history rows are the reducer's input, not contract rows:
    they have no ``sessionId``, ``seq``, ``turnId`` (the TypeScript ones
    neither; a reducer fills them in)."""
    return op["op"] != "session.snapshot" or not op["turns"]


def _ops(wire: Wire) -> list[Line]:
    """The ops of the wire, each one valid for the view contract."""
    projection = create_projection()
    validator = Draft202012Validator(SCHEMA)
    ops: list[Line] = []
    for entry in wire.entries:
        ops.extend(project(projection, entry))
    errors = [error for op in filter(_is_contract_row, ops) for error in validator.iter_errors(op)]
    assert errors == []
    assert [op["seq"] for op in ops] == list(range(1, len(ops) + 1))
    assert projection.unknown == {}
    return ops


def _view(wire: Wire) -> Line:
    """The session the ops fold to: a ``session.snapshot`` of it."""
    fold = SnapshotFold()
    for op in _ops(wire):
        assert fold.apply(op) is True
    view = fold.snapshot(T0)
    assert view is not None
    return view


def _turns(wire: Wire) -> list[Line]:
    return _view(wire)["turns"]


def _turn(wire: Wire, turn_id: str = "t1") -> Line:
    return next(turn for turn in _turns(wire) if turn["id"] == turn_id)


def _blocks(wire: Wire, turn_id: str = "t1") -> list[Line]:
    return _turn(wire, turn_id)["blocks"]


def _row(block: Line) -> str:
    what = block["tool"]["name"] if "tool" in block else block["summary"]
    return f"{block['kind']} {block['state']} {what}"


def _rows(wire: Wire) -> list[str]:
    return [_row(block) for block in _blocks(wire)]


def _ms(stamp: str) -> int:
    parsed = datetime.fromisoformat(stamp).replace(tzinfo=timezone.utc)
    return int(parsed.timestamp() * 1000)


def _ts_constant(path: str, name: str) -> str:
    """A string constant of the TypeScript projection, read from its source."""
    source = (CORE / path).read_text(encoding="utf-8")
    found = re.search(rf'export const {name}\s*=\s*"([^"]+)"', source)
    assert found is not None, f"{name} is not in {path}"
    return found.group(1)


# -- G01: the files a turn edited ---------------------------------------------


def _edited() -> tuple[Wire, int]:
    wire, request_id = _started()
    wire.call("c1", "file_edit", {"path": "./src/fit.py"}, f"Edited src/fit.py\n{DIFF}")
    wire.event("response_chunk", "done editing")
    return wire, request_id


def test_an_open_turn_has_no_edit_row_yet() -> None:
    wire, _request_id = _edited()
    assert "artifact" not in [block["kind"] for block in _blocks(wire)]
    assert [row["id"] for row in _view(wire)["artifacts"]] == ["file:./src/fit.py"]


def test_one_row_per_edited_file_added_as_the_turn_closes() -> None:
    wire, request_id = _edited()
    wire.ok(request_id, {"response": "done editing"})
    block = _blocks(wire)[-1]
    assert {key: block[key] for key in ("id", "kind", "state", "summary", "body", "ref")} == {
        "id": "t1:edit:src/fit.py",
        "kind": "artifact",
        "state": "ok",
        "summary": "src/fit.py",
        "body": DIFF,
        "ref": {"artifactId": "diff:src/fit.py"},
    }
    assert _view(wire)["artifacts"][-1] == {
        "id": "diff:src/fit.py",
        "sessionId": SID,
        "kind": "diff",
        "title": "src/fit.py",
        "ref": "src/fit.py",
        "producedBy": {"turnId": "t1"},
    }


def test_two_edits_of_one_file_are_one_row_and_a_write_without_a_diff_has_no_body() -> None:
    wire, request_id = _started()
    second = "\n".join(
        ["--- a/src/fit.py", "+++ b/src/fit.py", "@@ -9,1 +9,1 @@", "-x = 1", "+x = 2"]
    )
    wire.call("c1", "file_edit", {"path": "src/fit.py"}, f"Edited\n{DIFF}")
    wire.call("c2", "file_edit", {"path": "src/fit.py"}, f"Edited\n{second}")
    wire.call("c3", "file_write", {"path": "notes.md"}, "Written 12 bytes to notes.md")
    wire.ok(request_id, {"response": "ok"})
    edits = [block for block in _blocks(wire) if ":edit:" in block["id"]]
    assert [(block["summary"], block.get("body")) for block in edits] == [
        ("src/fit.py", f"{DIFF}\n@@ -9,1 +9,1 @@\n-x = 1\n+x = 2"),
        ("notes.md", None),
    ]
    added = [op["block"] for op in _ops(wire) if op["op"] == "block.add"][-1]
    assert added == {
        "id": "t1:edit:notes.md",
        "turnId": "t1",
        "kind": "artifact",
        "state": "ok",
        "summary": "notes.md",
        "ref": {"artifactId": "diff:notes.md"},
    }


def test_the_edit_rows_come_after_the_answer_and_before_its_sources() -> None:
    wire, request_id = _started()
    wire.call("c1", "file_write", {"path": "a.md"}, "Written 3 bytes to a.md")
    citations = [{"sid": "S1", "title": "picks", "artifact_id": "art-1"}]
    wire.ok(request_id, {"response": "written", "citations": citations})
    assert _rows(wire) == [
        "tool ok file_write",
        "text ok ",
        "artifact ok a.md",
        "artifact ok picks",
    ]


def test_a_failed_turn_has_its_edit_rows_too() -> None:
    wire, request_id = _started()
    wire.call("c1", "file_write", {"path": "a.md"}, "Written 3 bytes to a.md")
    wire.fail(request_id, {"type": "APIError", "message": "boom"})
    assert "artifact ok a.md" in _rows(wire)
    assert _turn(wire)["status"] == "failed"


def test_a_read_only_tool_and_a_write_that_failed_leave_no_row() -> None:
    wire, request_id = _started()
    wire.call("c1", "file_read", {"path": "a.md"}, "text")
    wire.failed_call("c2", "file_write", '{"path":"b.md"}', "Error executing file_write: denied")
    wire.ok(request_id, {"response": "no"})
    assert not [block for block in _blocks(wire) if block["kind"] == "artifact"]


def test_an_edit_is_named_by_its_diff_header_and_a_sub_agent_row_carries_its_task() -> None:
    thread = Thread("kid:t", task_id="a1")
    projection = create_projection()
    projection.sid = SID
    open_turn(projection, thread, T0, "", "edit it")
    nameless = OpenTool(block_id="", call_id="c1", name="apply_patch", primary_arg="", shown=True)
    record_edit(thread, nameless, f"Patched 1 file\n{DIFF}\n\n")
    record_edit(thread, nameless, "Patched nothing")
    assert [(edit.path, edit.diff) for edit in thread.facts.edits] == [("src/fit.py", DIFF)]
    projection.out = []
    flush_edits(projection, thread, T0)
    flush_edits(projection, thread, T0)
    assert [op["op"] for op in projection.out] == ["artifact.add", "block.add"]
    assert projection.out[0]["artifact"]["producedBy"] == {"turnId": "kid:t1", "taskId": "a1"}
    assert projection.out[1]["block"]["id"] == "kid:t1:edit:src/fit.py"


# -- G15 / TODO-1: the to-do list is one plan block ---------------------------

FIRST = {
    "items": [
        {"id": 1, "title": "read the picks", "status": "completed"},
        {"id": 2, "title": "fit the residuals", "status": "in-progress"},
        {"id": 3, "title": "write the report", "status": "not-started"},
    ]
}
LAST = {"items": [{**item, "status": "completed"} for item in FIRST["items"]]}


def test_the_statuses_of_the_tool_and_of_other_agents_map_to_four_states() -> None:
    raw = {
        "todos": [
            {"content": "a", "status": "done"},
            {"task": "b", "status": "in_progress"},
            {"title": "c", "status": "pending"},
            {"title": "d", "status": "cancelled"},
            {"status": "completed"},
        ]
    }
    items = todos.parse_todos(json.dumps(raw))
    assert items == [
        TodoItem("a", "done"),
        TodoItem("b", "running"),
        TodoItem("c", "pending"),
        TodoItem("d", "cancelled"),
    ]
    assert todos.todo_summary(items or []) == "1/4 done · ▶ b"
    assert (
        todos.todo_summary([TodoItem("a", "done"), TodoItem("c", "pending")])
        == "1/2 done · next: c"
    )
    assert todos.todo_summary([TodoItem("a", "done")]) == "1/1 done"
    assert todos.todo_body(items or []) == "[x] a\n[>] b\n[ ] c\n[!] d"


@pytest.mark.parametrize(
    "raw",
    [
        '{"note":"no list"}',
        "{broken",
        "",
        None,
        0,
        "7",
        '"text"',
        "[]",
        '{"items":[]}',
        '[{"id":1}]',
    ],
)
def test_arguments_without_a_list_of_items_are_no_to_do_list(raw: object) -> None:
    assert todos.parse_todos(raw) is None


def test_a_list_is_read_from_decoded_arguments_and_an_item_text_is_one_line() -> None:
    decoded = [
        {"title": "  fit\n the   residuals ", "status": " In Progress "},
        "noise",
        {"title": 5},
    ]
    assert todos.parse_todos(decoded) == [TodoItem("fit the residuals", "running")]
    assert todos.parse_todos({"items": "x", "todos": [{"task": "t"}]}) == [TodoItem("t", "pending")]


@pytest.mark.parametrize(
    ("name", "want"),
    [
        ("todo_write", True),
        ("TodoWrite", True),
        (" todo ", True),
        ("todo_writer", False),
        ("todos", False),
        ("", False),
    ],
)
def test_the_tool_names_of_a_to_do_list(name: str, want: bool) -> None:
    assert todos.is_todo_tool(name) is want


def test_the_first_call_adds_the_plan_block_and_has_no_tool_row() -> None:
    wire, _request_id = _started()
    wire.call("c1", "todo_write", FIRST, "Updated 3 todos")
    assert _rows(wire) == ["plan running 1/3 done · ▶ fit the residuals"]
    plan = _blocks(wire)[0]
    assert plan["id"] == "t1:todo1"
    assert plan["body"] == "[x] read the picks\n[>] fit the residuals\n[ ] write the report"


def test_a_later_call_changes_the_plan_block_in_place() -> None:
    wire, request_id = _started()
    wire.call("c1", "todo_write", FIRST, "Updated 3 todos")
    wire.call("c2", "todo_write", LAST, "Updated 3 todos")
    wire.ok(request_id, {"response": "the three steps are finished"})
    assert _rows(wire) == ["plan ok 3/3 done", "text ok "]
    assert (
        _blocks(wire)[0]["body"]
        == "[x] read the picks\n[x] fit the residuals\n[x] write the report"
    )
    patches = [op for op in _ops(wire) if op["op"] == "block.patch"]
    assert [(op["blockId"], op["patch"]["state"]) for op in patches] == [("t1:todo1", "ok")]


def test_a_call_announced_by_its_envelope_first_has_no_tool_row_either() -> None:
    wire, _request_id = _started()
    wire.envelope(
        "tool_call_start", {"tool_call_id": "c1", "name": "todo_write", "args_summary": ""}
    )
    wire.call("c1", "todo_write", FIRST, "Updated 3 todos")
    assert _rows(wire) == ["plan running 1/3 done · ▶ fit the residuals"]


def test_a_turn_that_ends_with_an_item_left_closes_the_list_stopped() -> None:
    wire, request_id = _started()
    wire.call("c1", "todo_write", FIRST, "Updated 3 todos")
    wire.ok(request_id, {"response": "I stop here"})
    plan = _blocks(wire)[0]
    assert (plan["kind"], plan["state"]) == ("plan", "stopped")
    names = [op["op"] for op in _ops(wire)]
    assert names.index("block.close") < names.index("turn.close")


def test_a_failed_to_do_call_keeps_its_tool_row() -> None:
    wire, request_id = _started()
    error = "Error executing todo_write: items required"
    wire.failed_call("c1", "todo_write", '{"note":"bad"}', error)
    wire.ok(request_id, {"response": "hm"})
    assert _rows(wire) == ["tool failed todo_write", "text ok "]


def test_a_to_do_call_without_a_list_is_an_ordinary_tool_row() -> None:
    wire, request_id = _started()
    wire.call("c1", "todo_write", {"note": "nothing to do"}, "Updated 0 todos")
    wire.ok(request_id, {"response": "hm"})
    assert _rows(wire) == ["tool ok todo_write", "text ok "]


# -- G06, G07: the timing and the price of a turn -----------------------------


def test_time_to_the_first_token_and_one_entry_per_model_round() -> None:
    wire, request_id = _started()
    wire.event("response_start")
    wire.event("response_chunk", "first ")
    wire.cost(100, 100)
    wire.event("response_start")
    wire.event("response_chunk", "second")
    wire.cost(250, 250)
    wire.ok(request_id, {"response": "first second"})
    usage = _turn(wire)["usage"]
    # The wire's clock moves 10 ms a line: the turn opened at +40.
    assert usage["ttftMs"] == 20
    assert usage["rounds"] == [
        {"tokIn": 100, "tokOut": 0, "ttftMs": 10},
        {"tokIn": 150, "tokOut": 0, "ttftMs": 10},
    ]


def test_thinking_is_a_first_token_too_and_a_round_that_saw_none_has_no_time() -> None:
    wire, request_id = _started()
    wire.event("response_start")
    wire.envelope("thinking_delta", {"text": "hm", "partial": True})
    wire.cost(100, 100)
    wire.event("response_start")
    wire.fail(request_id, {"type": "APIError", "message": "boom"})
    usage = _turn(wire)["usage"]
    assert usage["ttftMs"] == 20
    assert usage["rounds"] == [{"tokIn": 100, "tokOut": 0, "ttftMs": 10}, {"tokIn": 0, "tokOut": 0}]


def test_an_answer_that_came_whole_with_the_reply_has_no_time_to_a_first_token() -> None:
    wire, request_id = _started()
    wire.cost(100, 100)
    wire.ok(request_id, {"response": "whole"})
    assert _turn(wire)["usage"] == {"tokIn": 100, "tokOut": 0, "cost": 0.002}


def test_a_price_the_deployment_does_not_know_has_no_cost_field() -> None:
    wire, request_id = _started()
    wire.cost(100, 100, priced=False)
    wire.ok(request_id, {"response": "a"})
    close = next(op for op in _ops(wire) if op["op"] == "turn.close")
    assert close["usage"] == {"tokIn": 100, "tokOut": 0}
    assert "cost" not in close["usage"]


def test_no_cost_line_is_no_cost() -> None:
    wire = Wire()
    wire.init({}, {"usage": {"summary": {"prompt_tokens": 10, "completion_tokens": 5}}})
    state = {"usage": {"summary": {"prompt_tokens": 30, "completion_tokens": 9}}}
    wire.ok(wire.turn("one"), {"response": "a", "state": state})
    assert _turn(wire)["usage"] == {"tokIn": 20, "tokOut": 4}


# -- G23: the model that answered ---------------------------------------------


def test_the_model_the_cost_lines_named_is_the_last_line_of_the_context_block() -> None:
    wire, request_id = _started()
    wire.event("tool_selection", "125 schemas", {"callable_tools": 31, "wire_tools": 125})
    wire.cost(100, 100)
    wire.ok(request_id, {"response": "a"})
    assert _blocks(wire)[0]["body"] == "125 schemas\nmodel: fx-model-b"
    names = [op["op"] for op in _ops(wire)]
    assert names[-3:] == ["block.patch", "turn.close", "session.patch"]


def test_a_context_block_without_a_body_gets_the_model_line_alone() -> None:
    wire, request_id = _started()
    wire.event("thinking", "", {"kind": "context_pack", "n": 3})
    wire.cost(100, 100)
    wire.ok(request_id, {"response": "a"})
    context = _blocks(wire)[0]
    assert (context["summary"], context["body"]) == ("3 passages", "model: fx-model-b")


def test_no_context_block_or_no_cost_line_is_no_model_line() -> None:
    bare, bare_id = _started()
    bare.cost(100, 100)
    bare.ok(bare_id, {"response": "a"})
    silent, silent_id = _started()
    silent.event("tool_selection", "125 schemas", {"callable_tools": 31, "wire_tools": 125})
    silent.ok(silent_id, {"response": "a"})
    for wire in (bare, silent):
        assert not [op for op in _ops(wire) if op["op"] == "block.patch"]


# -- G14: an answer that reports a change no tool made ------------------------


def test_a_warning_row_when_no_state_changing_tool_ran() -> None:
    wire, request_id = _started()
    wire.call("c1", "file_read", {"path": "a.py"}, "text")
    wire.ok(request_id, {"response": "I've updated the config to use the new solver."})
    warning = _blocks(wire)[-1]
    assert (warning["kind"], warning["state"], warning["summary"]) == (
        "notice",
        "blocked",
        GHOST_WARNING,
    )
    assert warning["id"] == "t1:warn2"


@pytest.mark.parametrize(
    ("tool", "response"),
    [
        ("file_edit", "I updated a.py."),
        (None, "[Offline] I have saved nothing."),
        (None, "The fit has not changed; I haven't edited anything."),
    ],
    ids=["a tool changed something", "a canned reply", "a negation"],
)
def test_no_warning_without_an_unbacked_claim(tool: str | None, response: str) -> None:
    wire, request_id = _started()
    if tool is not None:
        wire.call("c1", tool, {"path": "a.py"}, "Edited a.py")
    wire.ok(request_id, {"response": response})
    assert not [block for block in _blocks(wire) if block["summary"] == GHOST_WARNING]


def test_no_warning_for_a_turn_that_failed_or_for_a_sub_agent() -> None:
    wire, request_id = _started()
    wire.event("response_chunk", "I've updated the config.")
    wire.fail(request_id, {"type": "APIError", "message": "boom"})
    assert not [block for block in _blocks(wire) if block["summary"] == GHOST_WARNING]
    projection = create_projection()
    projection.sid = SID
    child = Thread("kid:t", task_id="a1")
    open_turn(projection, child, T0, "", "task")
    append_text(projection, child, T0, "I've updated the config.")
    projection.out = []
    close_turn(projection, child, T0, "done")
    assert [op["op"] for op in projection.out] == ["turn.close"]


@pytest.mark.parametrize(
    ("value", "want"),
    [
        ("We have now added the test.", True),
        ("The file has been updated.", True),
        ("All done!", True),
        ("summary:\r  Done.\r\nnext", True),
        ("I\u2019ve already fixed it", True),
        ("You could update the file.", False),
        ("I haven't changed anything", False),
        ("it is not done yet", False),
        ("", False),
    ],
)
def test_the_claim_patterns_are_the_agents_own_voice(value: str, want: bool) -> None:
    assert lib.text_claims_change(value) is want


def test_the_kept_answer_is_its_tail() -> None:
    projection = create_projection()
    projection.sid = SID
    open_turn(projection, projection.main, T0, "t1", "go")
    append_text(projection, projection.main, T0, "[Offline] " + "x" * ANSWER_KEEP)
    append_text(projection, projection.main, T0, " done")
    answer = projection.main.facts.answer
    assert len(answer) == ANSWER_KEEP and answer.endswith("x done")
    assert lib.is_canned_reply(answer) is False


def test_the_tool_set_and_the_words_are_the_typescript_ones() -> None:
    source = (CORE / "lib" / "ghost-gate.ts").read_text(encoding="utf-8")
    literal = re.search(
        r"STATE_CHANGE_TOOLS: ReadonlySet<string> = new Set\(\[([^\]]+)\]\)", source
    )
    assert literal is not None
    names = re.findall(r'"([a-z_]+)"', literal.group(1))
    assert len(names) > 30
    assert sorted(lib.STATE_CHANGE_TOOLS) == sorted(names)
    assert lib.is_state_change_tool(" Apply_Patch ") and not lib.is_state_change_tool("file_read")
    assert GHOST_WARNING == _ts_constant("project/closing.ts", "GHOST_WARNING")
    assert history.QUEUED_NOT_SENT == _ts_constant("project/history.ts", "QUEUED_NOT_SENT")
    assert lib.RETRIEVED_SUFFIX == _ts_constant("lib/citation-mark.ts", "RETRIEVED_SUFFIX")


# -- G37: the chips of a prompt -----------------------------------------------


def test_the_images_and_pdfs_a_prompt_names_are_its_attachments() -> None:
    wire, _request_id = _started("compare fig/a.png and fig/b.jpg with paper.pdf, then logo.svg")
    assert _turn(wire)["attachments"] == ["Image 1", "Image 2", "PDF 1", "SVG 1"]
    plain, _plain_id = _started("no files here")
    opened = next(op for op in _ops(plain) if op["op"] == "turn.open")
    assert opened["turn"] == {"id": "t1", "user": "no files here"}


def test_the_chip_detection() -> None:
    value = 'see "plots/x y.png", @scan.PDF (and a.gif), not notes.md'
    assert lib.detect_file_chips(value) == [
        ("y.png", "Image"),
        ("scan.PDF", "PDF"),
        ("a.gif", "Image"),
    ]
    assert lib.file_chip_labels(value) == ["Image 1", "PDF 1", "Image 2"]
    assert lib.file_chip_labels("a.png a.png\rb.webp\u2028~/c.JPEG; d.pngx e.bmp") == [
        "Image 1",
        "Image 2",
        "Image 3",
        "Image 4",
    ]
    # \w is ASCII in the JS pattern: a path may not start after a letter
    # it does not know.
    assert lib.detect_file_chips("caf\u00e9.png") == []


# -- Ci1 to Ci3: what a citation carries --------------------------------------

CITATIONS = [
    {
        "sid": "S1",
        "title": "[S1] picks.csv",
        "artifact_id": "art-1",
        "kind": "cited",
        "preview": "station  phase\nABC      P",
        "source_id": "src-9",
        "project_id": "fx-project",
    },
    {"sid": "S2", "title": "[S2] notes.md", "kind": "retrieved", "preview": "not used"},
]


def test_a_passage_only_retrieved_says_so_and_does_not_count_as_cited() -> None:
    wire, request_id = _started()
    wire.ok(request_id, {"response": "see [S1]", "citations": CITATIONS})
    assert "usage" not in _turn(wire)
    rows = [block for block in _blocks(wire) if block["kind"] == "artifact"]
    assert [block["summary"] for block in rows] == [
        "[S1] picks.csv",
        "[S2] notes.md (retrieved, not cited)",
    ]


def test_with_a_cost_line_the_count_is_one_cited_of_two_shown() -> None:
    wire, request_id = _started()
    cost = {"turn_tokens": 10, "total_tokens": 10, "cost_usd_turn": 0, "cost_usd_total": 0}
    wire.envelope("cost", {"model": "m", **cost, "price_known": True})
    wire.ok(request_id, {"response": "see [S1]", "citations": CITATIONS})
    assert _turn(wire)["usage"]["cited"] == 1


def test_the_preview_and_the_fallback_handles_are_the_body_of_a_citation_block() -> None:
    wire, request_id = _started()
    wire.ok(request_id, {"response": "see [S1]", "citations": CITATIONS})
    by_ref = {block["ref"]["artifactId"]: block for block in _blocks(wire) if "ref" in block}
    assert by_ref["cite:art-1"]["body"] == "station phase ABC P\nsource: src-9\nproject: fx-project"
    assert by_ref["cite:S2"]["body"] == "not used"
    assert lib.citation_body("", "", "") == ""
    assert lib.citation_body(" \n ", "", "p") == "project: p"


# -- G16: a resumed session ---------------------------------------------------

MESSAGES = [
    {
        "role": "user",
        "content": "first",
        "timestamp": "2026-11-23T10:00:00.000Z",
        "metadata": {"turn_id": "t1"},
    },
    {"role": "assistant", "content": "answer one", "timestamp": "2026-11-23T10:00:42.500Z"},
    {
        "role": "system",
        "content": "model switched to fx-model-b\nby /model",
        "timestamp": "2026-11-23T10:01:00.000Z",
    },
    {"role": "user", "content": "second"},
    {"role": "assistant", "content": "answer two"},
]


def test_a_history_turn_has_the_times_of_its_messages() -> None:
    wire = Wire()
    wire.init({}, {"messages": MESSAGES})
    one, two = _turns(wire)
    assert (one["id"], one["startedAt"]) == ("t1", _ms("2026-11-23T10:00:00"))
    assert one["endedAt"] == _ms("2026-11-23T10:01:00")
    assert one["blocks"][0]["startedAt"] == _ms("2026-11-23T10:00:42.500")
    assert two["startedAt"] == two["endedAt"] == T0 + 20


def test_a_history_turn_that_was_stopped_is_not_a_success() -> None:
    """The journal's own marker of a stopped answer (``cancellation.py``)."""
    stopped = {"role": "assistant", "content": f"half\n\n{STOPPED_MESSAGE}"}
    wire = Wire()
    wire.init({}, {"messages": [*MESSAGES[:2], {"role": "user", "content": "more"}, stopped]})
    assert [turn["status"] for turn in _turns(wire)] == ["done", "stopped"]


def test_the_stopped_marker_is_the_typescript_one() -> None:
    path = "project/history.ts"
    assert _ts_constant(path, "STOPPED_MARKER") == STOPPED_MESSAGE


def test_a_system_row_is_kept_as_a_notice_of_its_turn() -> None:
    wire = Wire()
    wire.init({}, {"messages": MESSAGES})
    blocks = _blocks(wire)
    assert [(block["kind"], block.get("body")) for block in blocks] == [
        ("text", "answer one"),
        ("notice", "by /model"),
    ]
    assert blocks[1]["summary"] == "model switched to fx-model-b"
    assert blocks[1]["id"] == "t1:b2"


def test_a_history_that_starts_with_a_system_row_gets_a_turn_with_no_user_line() -> None:
    turns = history.history_turns([{"role": "system", "content": " rules \n"}], T0)
    assert [(turn["id"], turn["user"]) for turn in turns] == [("history-1", "")]
    assert turns[0]["blocks"] == [
        {
            "id": "history-1:b1",
            "kind": "notice",
            "state": "ok",
            "summary": "rules",
            "startedAt": T0,
            "endedAt": T0,
        }
    ]


def test_a_window_of_the_journal_says_so_first_and_the_whole_journal_says_nothing() -> None:
    wire = Wire()
    wire.init({}, {"messages": MESSAGES, "total_messages": 1240, "message_window": 200})
    first = _turns(wire)[0]
    assert (first["id"], first["user"], first["startedAt"]) == (
        "history-window",
        "",
        _ms("2026-11-23T10:00:00"),
    )
    assert first["blocks"][0]["kind"] == "notice"
    assert first["blocks"][0]["summary"] == "replay window: showing the last 200 of 1240 messages"
    whole = Wire()
    whole.init({}, {"messages": MESSAGES, "total_messages": 5, "message_window": 200})
    assert [turn["id"] for turn in _turns(whole)] == ["t1", "history-2"]


@pytest.mark.parametrize(
    ("result", "want"),
    [
        ({"total_messages": 1240.0, "message_window": 200.0}, "the last 200 of 1240 messages"),
        ({"total_messages": 3, "message_window": 0}, ""),
        ({"total_messages": 3}, ""),
        ({"total_messages": "9", "message_window": 2}, ""),
        ({"total_messages": 2, "message_window": 2}, ""),
    ],
)
def test_the_replay_window_text(result: Line, want: str) -> None:
    text = history.replay_window_text(result)
    assert text == (f"replay window: showing {want}" if want else "")
    turns = history.replay_window_turn(result, [], T0)
    assert [block["summary"] for turn in turns for block in turn["blocks"]] == (
        [text] if want else []
    )


def test_the_replay_window_turn_is_a_closed_turn_with_one_notice() -> None:
    result = {"total_messages": 9, "message_window": 2}
    assert history.replay_window_turn(result, [], T0) == [
        {
            "id": "history-window",
            "user": "",
            "status": "done",
            "startedAt": T0,
            "endedAt": T0,
            "blocks": [
                {
                    "id": "history-window:n1",
                    "kind": "notice",
                    "state": "ok",
                    "summary": "replay window: showing the last 2 of 9 messages",
                    "startedAt": T0,
                    "endedAt": T0,
                }
            ],
        }
    ]


def test_the_messages_that_were_queued_are_shown_as_the_last_rows() -> None:
    wire = Wire()
    queue = ["run the fit again", "then\nwrite the report", 7, ""]
    wire.init({"chat_queue": queue}, {"messages": MESSAGES})
    last = _turns(wire)[-1]
    assert (last["id"], last["user"]) == ("history-queue", "")
    assert [block["summary"] for block in last["blocks"]] == [
        "queued when the session was saved, not sent: run the fit again",
        "queued when the session was saved, not sent: then",
    ]
    assert [block["id"] for block in last["blocks"]] == ["history-queue:n1", "history-queue:n2"]
    assert "body" not in last["blocks"][0]
    assert last["blocks"][1]["body"] == "then\nwrite the report"
    assert history.queued_turn({"chat_queue": "text"}, T0) == []


# -- G05: who asks for an approval, and why for this call only ----------------


def test_the_agent_a_never_approved_tool_and_a_fence_are_parts_of_the_reason() -> None:
    wire, _request_id = _started()
    wire.event(
        "tool_call", "", {"name": "job_cancel", "arguments": '{"job_id":"7"}', "tool_call_id": "c1"}
    )
    request = {
        "id": 3,
        "tool": "job_cancel",
        "description": "Cancel job 7?",
        "agent": "reviewer",
        "risk_tier": "never_auto",
        "fence_reason": "outside the project",
    }
    wire.out({"approval_request": request})
    ask = next(row for row in _view(wire)["asks"] if row["id"] == "approval:3")
    assert ask["reason"] == (
        "asked by reviewer · never approved for the session: you answer this one each time"
        " · fenced: outside the project (this call only)"
    )
    plain, _plain_id = _started()
    risky = {"id": 4, "tool": "shell_exec", "description": "Run it?", "risk_tier": "risky"}
    plain.out({"approval_request": risky})
    assert "reason" not in next(row for row in _view(plain)["asks"] if row["id"] == "approval:4")


def test_an_approval_without_a_command_shows_its_whole_description() -> None:
    long = "Run the deployment of the fixture service\n" + "with every flag it needs " * 8
    wire, _request_id = _started()
    wire.out({"approval_request": {"id": 5, "tool": "deploy", "description": long}})
    ask = next(row for row in _view(wire)["asks"] if row["id"] == "approval:5")
    assert ask["preview"] == long


# -- JS text semantics the port keeps ------------------------------------------


def test_the_first_line_is_trimmed_as_js_trims() -> None:
    """2026-12-25: ``first_line`` used ``str.strip()``; a notice of the
    history starting with U+001C kept it in TypeScript and lost it here."""
    assert first_line("\x1c a \x1c\nb") == "\x1c a \x1c"
    assert first_line("\ufeff a\u00a0\nb") == "a"
    turns = history.history_turns([{"role": "system", "content": "\x1c note"}], T0)
    assert turns[0]["blocks"][0]["summary"] == "\x1c note"


def test_trim_and_one_line_cut_what_js_cuts() -> None:
    assert js_trim("\ufeff\u00a0 a b \u2028\t") == "a b"
    # \x1c is white space for Python's str.strip(), not for JS trim().
    assert js_trim("\x1ca\x1c") == "\x1ca\x1c"
    assert js_one_line("  a \n\n b\u3000c ") == "a b c"


def test_tail_counts_utf16_units_and_count_prints_as_js() -> None:
    assert js_tail("abc", 5) == "abc"
    assert js_tail("abcdef", 2) == "ef"
    assert js_tail("a\U0001f600b", 3) == "\U0001f600b"
    assert js_tail("a\U0001f600b", 2) == "\ude00b"
    assert (js_count(1240), js_count(1240.0), js_count(2.5)) == ("1240", "1240", "2.5")
