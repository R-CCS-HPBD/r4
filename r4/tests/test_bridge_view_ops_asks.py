"""Approvals and questions of the native view_op emitter (lane UX-V1,
task v1-02). Reference: packages/r4-console-core/src/project/asks.ts.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from r4.companion.ui import view_ops
from r4.companion.ui import view_ops_asks as asks
from r4.companion.ui.view_ops_state import AskTrack, OpenTool, Projection, create_projection
from r4.companion.ui.view_ops_turn import open_turn

SID = "s1"
T = 1000


def _p() -> Projection:
    """A projection with the session's turn ``t1`` open (state ``working``
    already sent) and no ops yet."""
    p = create_projection()
    p.sid = SID
    open_turn(p, p.main, T, "t1", "hi")
    p.out = []
    return p


def _ops(p: Projection) -> list[dict[str, Any]]:
    plain = [{k: v for k, v in op.items() if k not in ("v", "sid", "seq", "at")} for op in p.out]
    p.out = []
    return plain


def _open_tool(p: Projection, name: str, call_id: str, shown: bool = True) -> OpenTool:
    block = f"t1:tool:{call_id}" if shown else ""
    tool = OpenTool(block_id=block, call_id=call_id, name=name, primary_arg="", shown=shown)
    p.main.tools.append(tool)
    return tool


def _emitted_ops(rows: list[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
    """Real JSON wire rows through the production emitter and projection."""
    lines: list[str] = []
    emitter = view_ops.ViewOpEmitter(lines.append, clock=lambda: T)
    emitter.projection.sid = SID
    for direction, line in rows:
        emitter.observe(direction, json.dumps(line))
    assert emitter.errors == 0
    return [json.loads(line)["view_op"] for line in lines]


NEEDS_YOU = {"op": "session.patch", "patch": {"state": "needs_you"}}
WORKING = {"op": "session.patch", "patch": {"state": "working"}}


# -- approval_envelope -------------------------------------------------------


def test_the_envelope_keeps_the_arguments_by_request_id() -> None:
    p = _p()
    asks.approval_envelope(p, {"request_id": 4, "arguments": {"command": "ls"}})
    asks.approval_envelope(p, {"request_id": "r-9", "arguments": "not an object"})
    assert p.approval_args == {"4": {"command": "ls"}, "r-9": {}}
    assert _ops(p) == []


def test_an_envelope_without_an_id_is_ignored() -> None:
    p = _p()
    asks.approval_envelope(p, {"arguments": {"command": "ls"}})
    asks.approval_envelope(p, {"request_id": "", "arguments": {"command": "ls"}})
    assert p.approval_args == {}


# -- approval_request --------------------------------------------------------


def test_an_approval_opens_an_ask_and_makes_its_tool_block_wait() -> None:
    p = _p()
    _open_tool(p, "shell_exec", "c1")
    asks.approval_envelope(p, {"request_id": 1, "arguments": {"command": "python fit.py"}})
    request = {
        "id": 1,
        "tool": "shell_exec",
        "description": "Run shell command: python fit.py",
        "options": ["once", "always", "reject"],
    }
    asks.approval_request(p, T + 1, request)
    ask = {
        "id": "approval:1",
        "kind": "approval",
        "prompt": "Run shell command: python fit.py",
        "options": [
            {"id": "once", "label": "Yes, once"},
            {"id": "always", "label": "Yes, always for shell_exec this session"},
            {"id": "reject", "label": "No"},
        ],
        "allowNote": False,
        "preview": "python fit.py",
        "blockId": "t1:tool:c1",
    }
    patch = {"state": "waiting", "ref": {"askId": "approval:1"}}
    assert _ops(p) == [
        {"op": "ask.open", "ask": ask},
        {"op": "block.patch", "blockId": "t1:tool:c1", "patch": patch},
        NEEDS_YOU,
    ]
    assert p.asks == {"approval:1": AskTrack(block_id="t1:tool:c1", own=False)}
    assert p.approval_args == {}


def test_an_approval_without_an_id_is_ignored() -> None:
    p = _p()
    asks.approval_request(p, T, {"tool": "shell_exec"})
    asks.approval_request(p, T, {"id": None, "tool": "shell_exec"})
    assert _ops(p) == [] and p.asks == {}


def test_an_approval_with_no_open_call_has_no_block() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": "a7", "tool": "shell_exec"})
    ask = {
        "id": "approval:a7",
        "kind": "approval",
        "prompt": "Run shell_exec?",
        "options": [{"id": "once", "label": "Yes, once"}, {"id": "reject", "label": "No"}],
        "allowNote": False,
    }
    assert _ops(p) == [{"op": "ask.open", "ask": ask}, NEEDS_YOU]
    assert p.asks == {"approval:a7": AskTrack(block_id=None, own=False)}


def test_an_approval_pairs_with_the_newest_shown_call_of_that_tool() -> None:
    p = _p()
    _open_tool(p, "shell_exec", "c1")
    _open_tool(p, "shell_exec", "c2")
    _open_tool(p, "file_read", "c3")
    _open_tool(p, "shell_exec", "c4", shown=False)
    asks.approval_request(p, T, {"id": 2, "tool": "shell_exec"})
    assert _ops(p)[0]["ask"]["blockId"] == "t1:tool:c2"


@pytest.mark.parametrize(
    ("options", "want"),
    [
        (["once"], [{"id": "once", "label": "Yes, once"}]),
        (
            ["custom", "reject"],
            [{"id": "custom", "label": "custom"}, {"id": "reject", "label": "No"}],
        ),
        (["", 3, "always"], [{"id": "always", "label": "Yes, always for web_fetch this session"}]),
        ([], [{"id": "once", "label": "Yes, once"}, {"id": "reject", "label": "No"}]),
        ("once", [{"id": "once", "label": "Yes, once"}, {"id": "reject", "label": "No"}]),
        (None, [{"id": "once", "label": "Yes, once"}, {"id": "reject", "label": "No"}]),
    ],
)
def test_approval_options(options: object, want: list[dict[str, str]]) -> None:
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "web_fetch", "options": options})
    assert _ops(p)[0]["ask"]["options"] == want


@pytest.mark.parametrize(
    ("arguments", "want"),
    [
        ({"command": "ls", "path": "p"}, "ls"),
        ({"path": "p", "code": "import x"}, "import x"),
        ({"url": "https://example.org", "file_path": "f"}, "f"),
        ({"url": "https://example.org"}, "https://example.org"),
        ({"command": "", "path": "p"}, "p"),
        ({"n": 3, "name": "é"}, '{"n":3,"name":"é"}'),
        ({"command": 5}, '{"command":5}'),
        ({"timeout": 30.0, "ratio": 1e-06}, '{"timeout":30,"ratio":0.000001}'),
        ({"b": 1, "10": "x", "2": "y"}, '{"2":"y","10":"x","b":1}'),
        ({"n": [1.0, None, True], "big": 2**60}, '{"n":[1,null,true],"big":1152921504606847000}'),
    ],
)
def test_the_preview_comes_from_the_envelope_arguments(arguments: dict, want: str) -> None:
    p = _p()
    asks.approval_envelope(p, {"request_id": 1, "arguments": arguments})
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec"})
    assert _ops(p)[0]["ask"]["preview"] == want


def test_the_legacy_server_diff_beats_the_canonical_file_edit_path() -> None:
    diff = "\n".join(
        [
            "--- a/src/fit-policy.ts",
            "+++ b/src/fit-policy.ts",
            "@@ -1 +1 @@",
            '-let gate = "old";',
            '+let gate = "new"; // DIFF-TAIL-91c2',
        ]
    )
    arguments = {
        "path": "src/fit-policy.ts",
        "old_text": 'let gate = "old";',
        "new_text": 'let gate = "new"; // DIFF-TAIL-91c2',
    }
    fenced = {
        "description": "Apply the reviewed change?",
        "fence_reason": "protected path: per-call policy approval required",
        "options": ["once", "reject"],
    }
    ops = _emitted_ops(
        [
            (
                "out",
                {
                    "type": "approval_request",
                    "payload": {"request_id": 9, "arguments": arguments},
                },
            ),
            (
                "out",
                {
                    "approval_request": {
                        "id": 9,
                        "tool": "file_edit",
                        "path": arguments["path"],
                        "diff": diff,
                        **fenced,
                    }
                },
            ),
            ("in", {"approval_response": {"id": 9, "decision": "once"}}),
            ("in", {"approval_response": {"id": 9, "decision": "reject"}}),
        ]
    )
    opened = [op["ask"] for op in ops if op["op"] == "ask.open"]
    assert opened == [
        {
            "id": "approval:9",
            "kind": "approval",
            "prompt": "Apply the reviewed change?",
            "options": [
                {"id": "once", "label": "Yes, once"},
                {"id": "reject", "label": "No"},
            ],
            "allowNote": False,
            "preview": diff,
            # 2026-12-25 (parity row G05): why this call is asked on its own.
            "reason": f"fenced: {fenced['fence_reason']} (this call only)",
        }
    ]
    assert "src/fit-policy.ts" in opened[0]["preview"]
    assert opened[0]["preview"].splitlines()[-1].endswith("DIFF-TAIL-91c2")
    answers = [(op["askId"], op["answer"]) for op in ops if op["op"] == "ask.resolve"]
    assert answers == [("approval:9", "once")]


@pytest.mark.parametrize(
    ("server_diff", "want"),
    [
        ("", "python fit.py"),
        (None, "python fit.py"),
        (7, "python fit.py"),
        (" \n", " \n"),
    ],
    ids=["empty", "null", "non-string", "non-empty-whitespace"],
)
def test_only_a_non_empty_string_diff_overrides_the_command_preview(
    server_diff: object, want: str
) -> None:
    p = _p()
    asks.approval_envelope(p, {"request_id": 1, "arguments": {"command": "python fit.py"}})
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec", "diff": server_diff})
    assert _ops(p)[0]["ask"]["preview"] == want


def test_no_preview_without_arguments() -> None:
    p = _p()
    asks.approval_envelope(p, {"request_id": 1, "arguments": {}})
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec"})
    assert "preview" not in _ops(p)[0]["ask"]


def test_the_arguments_of_another_request_are_not_used_and_stay() -> None:
    p = _p()
    asks.approval_envelope(p, {"request_id": 5, "arguments": {"command": "rm"}})
    asks.approval_request(p, T, {"id": 6, "tool": "shell_exec"})
    assert "preview" not in _ops(p)[0]["ask"]
    assert p.approval_args == {"5": {"command": "rm"}}


def test_the_fence_reason_is_a_part_of_the_reason() -> None:
    """2026-12-25 (parity row G05): the reason was the fence reason alone."""
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec", "fence_reason": "outside the root"})
    assert _ops(p)[0]["ask"]["reason"] == "fenced: outside the root (this call only)"
    asks.approval_request(p, T, {"id": 2, "tool": "shell_exec", "fence_reason": ""})
    assert "reason" not in _ops(p)[0]["ask"]


def test_an_approval_with_no_open_turn_opens_one_first() -> None:
    p = create_projection()
    p.sid = SID
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec"})
    ops = _ops(p)
    assert [op["op"] for op in ops] == ["turn.open", "session.patch", "ask.open", "session.patch"]
    assert ops[1] == WORKING and ops[3] == NEEDS_YOU


def test_a_second_ask_does_not_repeat_the_session_patch() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "a"})
    _ops(p)
    asks.approval_request(p, T, {"id": 2, "tool": "b"})
    assert [op["op"] for op in _ops(p)] == ["ask.open"]


# -- approval_response -------------------------------------------------------


def test_the_answer_resolves_the_ask_and_the_block_runs_again() -> None:
    p = _p()
    _open_tool(p, "shell_exec", "c1")
    asks.approval_request(p, T, {"id": 1, "tool": "shell_exec"})
    _ops(p)
    asks.approval_response(p, T + 9, {"id": 1, "decision": "once"})
    assert _ops(p) == [
        {"op": "ask.resolve", "askId": "approval:1", "answer": "once"},
        {"op": "block.patch", "blockId": "t1:tool:c1", "patch": {"state": "running"}},
        WORKING,
    ]
    assert p.asks == {}


def test_an_answer_for_an_ask_without_a_block() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": "a7", "tool": "x"})
    _ops(p)
    asks.approval_response(p, T, {"id": "a7", "decision": "reject"})
    assert _ops(p) == [{"op": "ask.resolve", "askId": "approval:a7", "answer": "reject"}, WORKING]


def test_a_decision_that_is_not_a_string_is_an_empty_answer() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "x"})
    _ops(p)
    asks.approval_response(p, T, {"id": 1, "decision": None})
    assert _ops(p)[0] == {"op": "ask.resolve", "askId": "approval:1", "answer": ""}


def test_a_stray_approval_answer_is_ignored() -> None:
    p = _p()
    asks.approval_response(p, T, {"id": 99, "decision": "once"})
    asks.approval_response(p, T, {})
    assert _ops(p) == []


def test_the_session_still_needs_you_while_another_ask_is_open() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "a"})
    asks.approval_request(p, T, {"id": 2, "tool": "b"})
    _ops(p)
    asks.approval_response(p, T, {"id": 1, "decision": "once"})
    assert [op["op"] for op in _ops(p)] == ["ask.resolve"]
    assert list(p.asks) == ["approval:2"]


# -- ask_user_request / ask_user_response ------------------------------------


def test_a_question_adds_an_ask_block_and_opens_an_ask() -> None:
    p = _p()
    request = {
        "id": 1,
        "question": "Which velocity model?\nPick one.",
        "options": ["ak135", "", 4, "local"],
    }
    asks.ask_user_request(p, T + 2, request)
    block = {
        "id": "t1:ask1",
        "turnId": "t1",
        "kind": "ask",
        "state": "waiting",
        "summary": "Which velocity model?",
        "ref": {"askId": "question:1"},
    }
    ask = {
        "id": "question:1",
        "kind": "question",
        "prompt": "Which velocity model?\nPick one.",
        "options": [{"id": "ak135", "label": "ak135"}, {"id": "local", "label": "local"}],
        "allowNote": False,
        "blockId": "t1:ask1",
    }
    assert _ops(p) == [
        {"op": "block.add", "block": block},
        {"op": "ask.open", "ask": ask},
        NEEDS_YOU,
    ]
    assert p.asks == {"question:1": AskTrack(block_id="t1:ask1", own=True)}


def test_a_question_without_options_or_text() -> None:
    p = _p()
    asks.ask_user_request(p, T, {"id": "q2"})
    ops = _ops(p)
    assert ops[0]["block"]["summary"] == ""
    assert ops[1]["ask"]["prompt"] == "" and ops[1]["ask"]["options"] == []
    assert ops[1]["ask"]["id"] == "question:q2"


def test_a_question_without_an_id_is_ignored() -> None:
    p = _p()
    asks.ask_user_request(p, T, {"question": "why"})
    assert _ops(p) == [] and p.asks == {}


def test_the_ask_block_id_counts_with_the_other_blocks_of_the_turn() -> None:
    p = _p()
    p.main.next_block = 4
    asks.ask_user_request(p, T, {"id": 1, "question": "q"})
    assert _ops(p)[0]["block"]["id"] == "t1:ask5"


def test_a_string_answer_resolves_the_ask_and_closes_the_block_ok() -> None:
    p = _p()
    asks.ask_user_request(p, T, {"id": 1, "question": "q"})
    _ops(p)
    asks.ask_user_response(p, T + 3, {"id": 1, "answer": "1-D ak135"})
    assert _ops(p) == [
        {"op": "ask.resolve", "askId": "question:1", "answer": "1-D ak135"},
        {"op": "block.close", "blockId": "t1:ask1", "state": "ok", "patch": {"body": "1-D ak135"}},
        WORKING,
    ]
    assert p.asks == {}


def test_an_empty_string_is_still_an_answer() -> None:
    p = _p()
    asks.ask_user_request(p, T, {"id": 1, "question": "q"})
    _ops(p)
    asks.ask_user_response(p, T, {"id": 1, "answer": ""})
    ops = _ops(p)
    assert ops[0] == {"op": "ask.resolve", "askId": "question:1", "answer": ""}
    assert ops[1]["state"] == "ok" and ops[1]["patch"] == {"body": ""}


@pytest.mark.parametrize("response", [{"id": 1, "answer": None}, {"id": 1}, {"id": 1, "answer": 3}])
def test_a_dismissed_question_expires_and_its_block_stops(response: dict) -> None:
    p = _p()
    asks.ask_user_request(p, T, {"id": 1, "question": "q"})
    _ops(p)
    asks.ask_user_response(p, T, response)
    assert _ops(p) == [
        {"op": "ask.resolve", "askId": "question:1", "state": "expired", "dismissed": True},
        {"op": "block.close", "blockId": "t1:ask1", "state": "stopped"},
        WORKING,
    ]


def test_a_stray_question_answer_is_ignored() -> None:
    p = _p()
    asks.ask_user_response(p, T, {"id": 5, "answer": "x"})
    assert _ops(p) == []


def test_an_approval_and_a_question_with_the_same_wire_id_are_two_asks() -> None:
    p = _p()
    asks.approval_request(p, T, {"id": 1, "tool": "x"})
    asks.ask_user_request(p, T, {"id": 1, "question": "q"})
    assert list(p.asks) == ["approval:1", "question:1"]
    _ops(p)
    asks.ask_user_response(p, T, {"id": 1, "answer": "a"})
    assert list(p.asks) == ["approval:1"]
    assert [op["op"] for op in _ops(p)] == ["ask.resolve", "block.close"]
