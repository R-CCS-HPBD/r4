"""Tool call and result pairing of the native view_op emitter (lane UX-V1,
task v1-01). Reference: packages/r4-console-core/src/project/tools.ts.
"""

from __future__ import annotations

from typing import Any

import pytest

from r4.companion.ui import view_ops_tools as tools
from r4.companion.ui.view_ops_state import (
    OpenTool,
    Projection,
    Thread,
    create_projection,
)
from r4.companion.ui.view_ops_turn import append_text, append_thinking, open_turn

SID = "s1"
T = 1000


def _p() -> Projection:
    """A projection with the session's turn ``t1`` open and no ops yet."""
    p = create_projection()
    p.sid = SID
    open_turn(p, p.main, T, "t1", "hi")
    p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    """The ops so far without their envelope; the list is then emptied."""
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq", "at")} for op in p.out]
    p.out = []
    return plain


def _tool_block(block_id: str, name: str, arg: str) -> dict[str, Any]:
    block = {
        "id": block_id,
        "turnId": "t1",
        "kind": "tool",
        "tool": {"name": name, "primaryArg": arg},
    }
    return {"op": "block.add", "block": block}


# -- primary_arg_of ----------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "want"),
    [
        ('{"path": "data/picks.csv"}', "data/picks.csv"),
        ('{"path": "a.py", "command": "ls -la"}', "ls -la"),
        ('{"query": "x", "pattern": "resid"}', "resid"),
        ('{"file_path": "f.md", "content": "body"}', "f.md"),
        ('{"q": "term", "url": "https://example.org"}', "term"),
        ('{"task": "check", "question": "why"}', "check"),
        ('{"code": "import fit\\nfit.run()"}', "import fit"),
        ('{"command": "  spaced  "}', "spaced"),
        ('{"n": 3, "name": "first", "other": "second"}', "first"),
        ('{"command": "", "other": "used"}', "used"),
        ('{"command": 5, "path": "p"}', "p"),
        ('{"n": 3, "flag": true}', ""),
        ("{}", ""),
        ("", ""),
        ("{broken", ""),
        ('["a", "b"]', "a"),
        ('[3, "", "b"]', "b"),
        ('{"b": "named-b", "2": "index-2", "1": "index-1"}', "index-1"),
        ('{"name": "n", "01": "not-an-index"}', "n"),
        ('"text"', ""),
        (None, ""),
        (7, ""),
    ],
)
def test_primary_arg_of_a_json_string(raw: object, want: str) -> None:
    assert tools.primary_arg_of(raw) == want


def test_primary_arg_of_an_object() -> None:
    assert tools.primary_arg_of({"pattern": "**/*.py"}) == "**/*.py"
    assert tools.primary_arg_of({}) == ""


# -- args_text_of (QA 2026-12-14: an expanded tool block shows the call) -----


@pytest.mark.parametrize(
    ("raw", "want"),
    [
        ('{"code":"import fit\\nfit.run()"}', "import fit\nfit.run()"),
        (
            '{"path":"src","pattern":"residual","limit":3,"deep":{"a":[1,true]},'
            '"skip":null,"empty":""}',
            'path: src\npattern: residual\nlimit: 3\ndeep: {"a":[1,true]}',
        ),
        ('{"limit":3}', "limit: 3"),
        ('{"2":"b","1":"a"}', "1: a\n2: b"),
        ("not json", ""),
        (None, ""),
    ],
)
def test_args_text_of(raw: object, want: str) -> None:
    assert tools.args_text_of(raw) == want


def test_args_text_is_cut_at_args_max_utf16_units() -> None:
    """The same cut as ``argsTextOf`` in project/tools.ts: an emoji is two
    units, and half of one is never kept."""
    code = "x" * (tools.ARGS_MAX - 1) + "😀tail"
    want = "x" * (tools.ARGS_MAX - 1) + "\n… 6 more chars"
    assert tools.args_text_of({"code": code}) == want


def test_the_arguments_reach_the_block_and_stay_when_it_closes() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "shell_exec", "")
    _ops(p)
    tools.tool_start(p, p.main, T + 1, "c1", "shell_exec", "make fit", "make fit\nmake report")
    tool = {"name": "shell_exec", "primaryArg": "make fit", "args": "make fit\nmake report"}
    assert _ops(p) == [{"op": "block.patch", "blockId": "t1:tool:c1", "patch": {"tool": tool}}]
    tools.tool_start(p, p.main, T + 2, "c1", "shell_exec", "make fit", "make fit\nmake report")
    assert _ops(p) == []
    data = {"name": "shell_exec", "tool_call_id": "c1", "result": "ok"}
    tools.tool_result(p, p.main, T + 3, data, "")
    closed = _ops(p)[0]
    assert closed["patch"]["tool"] == {**tool, "resultSize": "2 chars"}


# -- result_size_of ----------------------------------------------------------


@pytest.mark.parametrize(
    ("result", "chars", "want"),
    [
        ("a\nb", 0, "2 lines"),
        ("a\nb\n\n", 0, "2 lines"),
        ("a\n\nb", 0, "3 lines"),
        ("a\nb", 9000, "2 lines"),
        ("123456789", 0, "9 chars"),
        ("123456789\n", 0, "10 chars"),
        ("abc", 5000, "5000 chars"),
        ("abc", 5000.0, "5000 chars"),
        ("", 0, "0 chars"),
        ("ok \U0001f389\U0001f389", 0, "7 chars"),
        ("\u00e9\u4e2d", 0, "2 chars"),
    ],
)
def test_result_size_of(result: str, chars: float, want: str) -> None:
    assert tools.result_size_of(result, chars) == want


# -- tool_start --------------------------------------------------------------


def test_a_new_call_adds_a_tool_block_named_by_its_call_id() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "file_read", "")
    assert _ops(p) == [_tool_block("t1:tool:c1", "file_read", "")]
    assert p.main.tools == [OpenTool("t1:tool:c1", "c1", "file_read", "", True)]


def test_the_second_announcement_fills_the_primary_argument() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "file_read", "")
    _ops(p)
    tools.tool_start(p, p.main, T + 1, "c1", "file_read", "data/picks.csv")
    patch = {"tool": {"name": "file_read", "primaryArg": "data/picks.csv"}}
    assert _ops(p) == [{"op": "block.patch", "blockId": "t1:tool:c1", "patch": patch}]
    assert p.main.tools[0].primary_arg == "data/picks.csv"
    assert len(p.main.tools) == 1


def test_a_repeat_with_the_same_or_an_empty_argument_emits_nothing() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "grep_search", "resid")
    _ops(p)
    tools.tool_start(p, p.main, T, "c1", "grep_search", "resid")
    tools.tool_start(p, p.main, T, "c1", "grep_search", "")
    assert _ops(p) == []
    assert p.main.tools[0].primary_arg == "resid"


def test_a_call_without_an_id_gets_a_counted_block_id_and_is_never_merged() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "", "list_dir", "a")
    tools.tool_start(p, p.main, T, "", "list_dir", "b")
    assert _ops(p) == [
        _tool_block("t1:tool1", "list_dir", "a"),
        _tool_block("t1:tool2", "list_dir", "b"),
    ]
    assert [tool.block_id for tool in p.main.tools] == ["t1:tool1", "t1:tool2"]


def test_a_new_call_closes_thinking_then_text_before_its_block() -> None:
    p = _p()
    append_text(p, p.main, T, "words")
    append_thinking(p, p.main, T, "hmm")
    _ops(p)
    tools.tool_start(p, p.main, T, "c1", "file_read", "x")
    assert _ops(p) == [
        {"op": "block.close", "blockId": "t1:b2", "state": "ok"},
        {"op": "block.close", "blockId": "t1:b1", "state": "ok"},
        _tool_block("t1:tool:c1", "file_read", "x"),
    ]
    assert p.main.text_id is None and p.main.thinking_id is None


def test_a_known_call_does_not_close_the_text_block() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "file_read", "")
    append_text(p, p.main, T, "words")
    _ops(p)
    tools.tool_start(p, p.main, T, "c1", "file_read", "x")
    assert [op["op"] for op in _ops(p)] == ["block.patch"]
    assert p.main.text_id == "t1:b1"


@pytest.mark.parametrize("name", ["ask_user", "agent_spawn", "async_agent_spawn"])
def test_a_call_another_block_stands_for_gets_no_block(name: str) -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c9", name, "why")
    assert _ops(p) == []
    assert p.main.tools == [OpenTool("", "c9", name, "why", False)]
    tools.tool_start(p, p.main, T, "c9", name, "why not")
    assert _ops(p) == []
    assert p.main.tools[0].primary_arg == "why not"


def test_a_call_with_no_open_turn_opens_one_first() -> None:
    p = create_projection()
    p.sid = SID
    p.pending_user = "do it"
    tools.tool_start(p, p.main, T, "c1", "file_read", "x")
    ops = _ops(p)
    assert ops[0] == {"op": "turn.open", "turn": {"id": "turn-1", "user": "do it"}}
    assert ops[-1]["block"]["id"] == "turn-1:tool:c1"
    assert ops[-1]["block"]["turnId"] == "turn-1"


# -- tool_result -------------------------------------------------------------


def _started(name: str = "file_read", arg: str = "a.txt", call_id: str = "c1") -> Projection:
    p = _p()
    tools.tool_start(p, p.main, T, call_id, name, arg)
    _ops(p)
    return p


def test_an_ok_result_closes_the_block_with_size_and_body() -> None:
    p = _started()
    data = {"tool_call_id": "c1", "name": "file_read", "result": "l1\nl2\nl3\n"}
    tools.tool_result(p, p.main, T + 5, data, "Tool file_read ok")
    patch = {
        "tool": {"name": "file_read", "primaryArg": "a.txt", "resultSize": "3 lines"},
        "body": "l1\nl2\nl3\n",
    }
    assert _ops(p) == [
        {"op": "block.close", "blockId": "t1:tool:c1", "state": "ok", "patch": patch}
    ]
    assert p.main.tools == []


def test_result_chars_and_truncated_are_carried() -> None:
    p = _started()
    data = {
        "tool_call_id": "c1",
        "name": "file_read",
        "result": "abc",
        "result_chars": 4096,
        "result_truncated": True,
    }
    tools.tool_result(p, p.main, T, data, "")
    tool = _ops(p)[0]["patch"]["tool"]
    assert tool == {
        "name": "file_read",
        "primaryArg": "a.txt",
        "resultSize": "4096 chars",
        "truncated": True,
    }


def test_truncated_is_left_out_unless_it_is_true() -> None:
    p = _started()
    data = {"tool_call_id": "c1", "name": "file_read", "result": "abc", "result_truncated": "yes"}
    tools.tool_result(p, p.main, T, data, "")
    assert "truncated" not in _ops(p)[0]["patch"]["tool"]


def test_a_result_that_is_not_a_string_has_an_empty_body() -> None:
    p = _started()
    tools.tool_result(p, p.main, T, {"tool_call_id": "c1", "name": "file_read", "result": 5}, "")
    patch = _ops(p)[0]["patch"]
    assert patch["body"] == ""
    assert patch["tool"]["resultSize"] == "0 chars"


@pytest.mark.parametrize("status", ["error", "failed", "fail"])
def test_a_failed_result_names_its_reason(status: str) -> None:
    p = _started("python_exec", "import fit")
    data = {
        "tool_call_id": "c1",
        "name": "python_exec",
        "status": status,
        "result": "Error executing python_exec: timeout after 120s\ntrace",
    }
    message = "Error executing python_exec: timeout after 120s\nsecond line"
    tools.tool_result(p, p.main, T, data, message)
    patch = {
        "summary": "timeout after 120s",
        "body": "Error executing python_exec: timeout after 120s\ntrace",
        "error": {"kind": "tool"},
    }
    assert _ops(p) == [
        {"op": "block.close", "blockId": "t1:tool:c1", "state": "failed", "patch": patch}
    ]


def test_a_failed_summary_without_the_prefix_is_the_first_line() -> None:
    p = _started("python_exec", "x")
    data = {"tool_call_id": "c1", "name": "python_exec", "status": "error"}
    tools.tool_result(p, p.main, T, data, "  exit code 2  \nmore")
    patch = _ops(p)[0]["patch"]
    assert patch["summary"] == "exit code 2"
    assert patch["body"] == ""


def test_a_cancelled_result_stops_the_block_without_a_patch() -> None:
    p = _started()
    data = {"tool_call_id": "c1", "name": "file_read", "status": "cancelled", "result": "x"}
    tools.tool_result(p, p.main, T, data, "")
    assert _ops(p) == [{"op": "block.close", "blockId": "t1:tool:c1", "state": "stopped"}]
    assert p.main.tools == []


def test_a_result_without_a_call_id_takes_the_oldest_open_call_of_that_name() -> None:
    p = _p()
    tools.tool_start(p, p.main, T, "c1", "file_read", "first")
    tools.tool_start(p, p.main, T, "c2", "grep_search", "g")
    tools.tool_start(p, p.main, T, "c3", "file_read", "second")
    _ops(p)
    tools.tool_result(p, p.main, T, {"name": "file_read", "result": "x"}, "")
    assert _ops(p)[0]["blockId"] == "t1:tool:c1"
    assert [tool.call_id for tool in p.main.tools] == ["c2", "c3"]


def test_a_result_with_a_call_id_never_pairs_by_name() -> None:
    p = _started("file_read", "a.txt", "c1")
    tools.tool_result(p, p.main, T, {"tool_call_id": "zz", "name": "file_read", "result": "x"}, "")
    ops = _ops(p)
    assert ops[0] == _tool_block("t1:tool:zz", "file_read", "")
    assert ops[1]["op"] == "block.close" and ops[1]["blockId"] == "t1:tool:zz"
    assert [tool.call_id for tool in p.main.tools] == ["c1"]


def test_a_result_with_no_announced_call_gets_its_block_now() -> None:
    p = _p()
    tools.tool_result(p, p.main, T, {"name": "list_dir", "result": "a\nb"}, "")
    patch = {
        "tool": {"name": "list_dir", "primaryArg": "", "resultSize": "2 lines"},
        "body": "a\nb",
    }
    assert _ops(p) == [
        _tool_block("t1:tool1", "list_dir", ""),
        {"op": "block.close", "blockId": "t1:tool1", "state": "ok", "patch": patch},
    ]


def test_a_hidden_call_that_succeeds_emits_nothing_and_leaves() -> None:
    p = _started("ask_user", "why", "c7")
    tools.tool_result(p, p.main, T, {"tool_call_id": "c7", "name": "ask_user", "result": "x"}, "")
    assert _ops(p) == []
    assert p.main.tools == []


def test_a_hidden_call_that_is_cancelled_emits_nothing() -> None:
    p = _started("async_agent_spawn", "task", "c7")
    data = {"tool_call_id": "c7", "name": "async_agent_spawn", "status": "cancelled"}
    tools.tool_result(p, p.main, T, data, "")
    assert _ops(p) == []


def test_a_hidden_call_that_fails_is_shown() -> None:
    p = _started("async_agent_spawn", "check the fit", "c7")
    data = {"tool_call_id": "c7", "name": "async_agent_spawn", "status": "error", "result": "no"}
    tools.tool_result(p, p.main, T, data, "Error executing async_agent_spawn: no slots")
    ops = _ops(p)
    assert ops[0] == _tool_block("t1:tool:c7", "async_agent_spawn", "check the fit")
    assert ops[1]["state"] == "failed"
    assert ops[1]["patch"]["summary"] == "no slots"


def test_an_unannounced_result_of_a_hidden_tool_is_shown() -> None:
    p = _p()
    tools.tool_result(p, p.main, T, {"tool_call_id": "c8", "name": "ask_user", "result": "x"}, "")
    assert [op["op"] for op in _ops(p)] == ["block.add", "block.close"]


# -- artifacts ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "path", "kind"),
    [
        ("file_write", "fit_out/report.md", "file"),
        ("file_edit", "src/fit.py", "file"),
        ("apply_patch", "plot.PNG", "figure"),
        (" File_Write ", "fig/residuals.svg", "figure"),
        ("file_write", "paper.pdf", "figure"),
        ("file_write", "photo.jpeg", "figure"),
        ("file_write", "notes.pdf.txt", "file"),
    ],
)
def test_a_write_that_succeeded_registers_its_file(name: str, path: str, kind: str) -> None:
    p = _started(name, path)
    tools.tool_result(p, p.main, T, {"tool_call_id": "c1", "name": name, "result": "Written"}, "")
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["block.close", "artifact.add"]
    assert ops[1]["artifact"] == {
        "id": f"file:{path}",
        "kind": kind,
        "title": path,
        "ref": path,
        "producedBy": {"turnId": "t1"},
    }


def test_a_write_on_a_sub_agent_thread_names_the_task() -> None:
    p = _p()
    child = Thread("kid:t", task_id="agent-1")
    open_turn(p, child, T, "", "task text")
    tools.tool_start(p, child, T, "c1", "file_write", "out.md")
    _ops(p)
    tools.tool_result(p, child, T, {"tool_call_id": "c1", "name": "file_write", "result": "ok"}, "")
    artifact = _ops(p)[1]["artifact"]
    assert artifact["producedBy"] == {"turnId": "kid:t1", "taskId": "agent-1"}


def test_no_artifact_for_a_read_a_failure_or_a_write_without_a_path() -> None:
    p = _started("file_read", "a.txt")
    tools.tool_result(p, p.main, T, {"tool_call_id": "c1", "name": "file_read", "result": "x"}, "")
    assert [op["op"] for op in _ops(p)] == ["block.close"]

    p = _started("file_write", "a.txt")
    data = {"tool_call_id": "c1", "name": "file_write", "status": "error"}
    tools.tool_result(p, p.main, T, data, "Error executing file_write: denied")
    assert [op["op"] for op in _ops(p)] == ["block.close"]

    p = _started("file_write", "")
    tools.tool_result(p, p.main, T, {"tool_call_id": "c1", "name": "file_write", "result": "x"}, "")
    assert [op["op"] for op in _ops(p)] == ["block.close"]


# -- tool_blocked ------------------------------------------------------------


def test_a_blocked_call_closes_blocked_with_the_policy_reason() -> None:
    p = _started("web_fetch", "https://example.org/a.json")
    data = {"tool_call_id": "c1", "name": "web_fetch"}
    tools.tool_blocked(p, p.main, T, data, "Tool web_fetch blocked by policy\nmore")
    patch = {"summary": "blocked by policy", "error": {"kind": "policy"}}
    assert _ops(p) == [
        {"op": "block.close", "blockId": "t1:tool:c1", "state": "blocked", "patch": patch}
    ]
    assert p.main.tools == []


def test_a_blocked_summary_without_the_prefix_is_the_first_line() -> None:
    p = _started("web_fetch", "u")
    tools.tool_blocked(p, p.main, T, {"tool_call_id": "c1", "name": "web_fetch"}, "not allowed")
    assert _ops(p)[0]["patch"]["summary"] == "not allowed"


def test_a_blocked_hidden_or_unannounced_call_always_has_a_block() -> None:
    p = _started("ask_user", "why", "c7")
    tools.tool_blocked(p, p.main, T, {"tool_call_id": "c7", "name": "ask_user"}, "Tool ask_user no")
    ops = _ops(p)
    assert ops[0] == _tool_block("t1:tool:c7", "ask_user", "why")
    assert ops[1] == {
        "op": "block.close",
        "blockId": "t1:tool:c7",
        "state": "blocked",
        "patch": {"summary": "no", "error": {"kind": "policy"}},
    }

    p = _p()
    tools.tool_blocked(p, p.main, T, {"name": "shell_exec"}, "Tool shell_exec denied")
    assert [op["op"] for op in _ops(p)] == ["block.add", "block.close"]


def test_ops_carry_the_envelope_and_count_seq() -> None:
    p = _p()
    before = p.seq
    tools.tool_start(p, p.main, 4242, "c1", "file_read", "x")
    assert p.out[0]["v"] == 1 and p.out[0]["sid"] == SID
    assert p.out[0]["seq"] == before + 1 and p.out[0]["at"] == 4242
