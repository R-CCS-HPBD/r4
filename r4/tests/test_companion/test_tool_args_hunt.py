"""2026-11-23 harness hunt, tools lane: argv injection, schema-aware repair,
strict booleans, integer strings, todo_write validation."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from r4.agent import tools as agent_tools
from r4.companion import tools as t
from r4.companion.agent import _PreparedToolCall, _repair_tool_arguments, _repaired_call_arguments
from r4.companion.tool_args import ToolArgumentError, parse_bool, parse_int

needs_rg = pytest.mark.skipif(shutil.which("rg") is None, reason="ripgrep not installed")


@pytest.fixture(autouse=True)
def _confined_cwd(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Run in tmp_path: on the old code rg read the path as its pattern and
    searched (and ran --pre=sh on) the current directory — the checkout.
    Every subprocess the tools start gets a 5 s ceiling."""
    monkeypatch.chdir(tmp_path)
    real_run = subprocess.run

    def _short_run(*args, **kwargs):
        kwargs["timeout"] = min(kwargs.get("timeout") or 5, 5)
        return real_run(*args, **kwargs)

    monkeypatch.setattr(t.subprocess, "run", _short_run)


# ── item 1: grep_search pattern is never an rg flag ─────────────────────────


@needs_rg
def test_grep_pattern_cannot_inject_an_rg_preprocessor(tmp_path: Path) -> None:
    (tmp_path / "notes.txt").write_text(f"touch {tmp_path / 'PWNED'}\n")
    out = t._grep_search("--pre=sh", path=str(tmp_path))
    assert (out, (tmp_path / "PWNED").exists()) == ("(no matches)", False)


@needs_rg
@pytest.mark.parametrize("pattern", ["-v", "--dry-run"])
def test_grep_finds_dash_leading_text_literally(tmp_path: Path, pattern: str) -> None:
    (tmp_path / "a.txt").write_text(f"run with {pattern} now\nother line\n")
    out = t._grep_search(pattern, path=str(tmp_path), regex=False)
    assert out.splitlines() == [f"{tmp_path / 'a.txt'}:1:run with {pattern} now"]


# ── item 4: integer arguments sent as strings ───────────────────────────────


def test_grep_and_glob_accept_numeric_string_max_results(tmp_path: Path) -> None:
    for name in ("a.txt", "b.txt"):
        (tmp_path / name).write_text("hello\n")
    grep_out = t._grep_search("hello", path=str(tmp_path), max_results="1")
    glob_out = t._glob_search("*.txt", path=str(tmp_path), max_results="1")
    assert ("truncated" in grep_out, "truncated" in glob_out) == (True, True)


def test_file_edit_accepts_numeric_string_expected_count(tmp_path: Path) -> None:
    target = tmp_path / "a.txt"
    target.write_text("aXb")
    out = t._file_edit(str(target), "X", "Y", expected_count="1")
    assert (out.startswith("Edited"), target.read_text()) == (True, "aYb")


def test_grep_rejects_a_non_boolean_regex_flag(tmp_path: Path) -> None:
    out = t._grep_search("x", path=str(tmp_path), regex="maybe")
    assert out.startswith("Error: regex must be true or false")


# ── item 3: strict booleans ─────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("value", "expected"),
    [(True, True), (False, False), ("true", True), ("False", False), (1, True), (0, False)],
)
def test_parse_bool_accepts_clear_values(value, expected) -> None:
    assert parse_bool(value) is expected


@pytest.mark.parametrize("value", ["yes", "", None, 2, "no", [], 0.5])
def test_parse_bool_rejects_anything_else(value) -> None:
    with pytest.raises(ToolArgumentError):
        parse_bool(value, "flag")


def test_parse_int_reads_numeric_strings_only() -> None:
    assert (parse_int("3"), parse_int(" 7 "), parse_int(4.0)) == (3, 7, 4)
    for bad in ("three", True, 2.5, None):
        with pytest.raises(ToolArgumentError):
            parse_int(bad, "n")


# ── item 2: schema-aware argument repair ────────────────────────────────────

_SCHEMA = {
    "type": "object",
    "properties": {
        "content": {"type": "string"},
        "domains": {"type": "array", "items": {"type": "string"}},
        "spec": {"anyOf": [{"type": "object"}, {"type": "null"}]},
        "dry_run": {"type": "boolean"},
        "limit": {"type": "integer"},
    },
}


def test_repair_keeps_json_text_in_a_string_field() -> None:
    raw = json.dumps({"path": "cfg.json", "content": '{"a": 1}'})
    assert _repair_tool_arguments(raw, _SCHEMA)["content"] == '{"a": 1}'


def test_repair_turns_json_text_into_a_container_where_the_schema_asks() -> None:
    raw = json.dumps({"domains": '["a", "b"]', "spec": '{"k": 1}'})
    assert _repair_tool_arguments(raw, _SCHEMA) == {"domains": ["a", "b"], "spec": {"k": 1}}


def test_repair_coerces_booleans_and_integers_by_schema() -> None:
    raw = json.dumps({"dry_run": "false", "limit": "5"})
    assert _repair_tool_arguments(raw, _SCHEMA) == {"dry_run": False, "limit": 5}


def test_call_arguments_fails_a_bad_boolean_with_its_reason() -> None:
    tool_def = {"name": "x", "parameters": _SCHEMA}
    failed = _repaired_call_arguments("x", '{"dry_run": "maybe"}', tool_def, "c1")
    assert isinstance(failed, _PreparedToolCall)
    assert "dry_run must be true or false" in failed.error_result


def test_wrong_type_gets_its_own_contract_hint() -> None:
    tool_def = {"name": "x", "parameters": _SCHEMA}
    failed = _repaired_call_arguments("x", '{"limit": "lots"}', tool_def, "c1")
    assert isinstance(failed, _PreparedToolCall)
    text = failed.error_result
    assert "argument limit has the wrong type for x" in text
    assert "[tool_contract:invalid_argument_type for 'x' case]" in text
    assert "valid JSON" not in text and "failed to parse" not in text


def test_nested_values_that_do_not_parse_are_left_as_sent() -> None:
    schema = agent_tools._TODO_WRITE.parameters
    items = [{"id": "t1", "title": "a", "status": "completed"}, {"id": "2", "title": "b"}]
    args = _repair_tool_arguments(json.dumps({"items": items}), schema)
    assert [item["id"] for item in args["items"]] == ["t1", 2]


def test_todo_write_with_string_ids_reaches_the_handler(todos: list) -> None:
    tool_def = {"name": "todo_write", "parameters": agent_tools._TODO_WRITE.parameters}
    raw = json.dumps({"items": [{"id": "t1", "title": "a", "status": "in-progress"}]})
    args = _repaired_call_arguments("todo_write", raw, tool_def, "c1")
    assert not isinstance(args, _PreparedToolCall)
    result = agent_tools._handle_todo_write(args)
    assert result.error is None
    assert todos == [[{"id": "t1", "title": "a", "status": "in-progress"}]]


def test_todo_items_coerce_through_the_nested_schema() -> None:
    schema = agent_tools._TODO_WRITE.parameters
    raw = json.dumps({"items": '[{"id": "1", "title": "x", "status": "completed"}]'})
    assert _repair_tool_arguments(raw, schema) == {
        "items": [{"id": 1, "title": "x", "status": "completed"}]
    }


# ── item 5: todo_write validates before it stores ───────────────────────────


@pytest.fixture
def todos(monkeypatch: pytest.MonkeyPatch) -> list:
    mirrored: list = []
    monkeypatch.setattr(agent_tools, "_current_todos", [{"title": "keep", "status": "completed"}])
    monkeypatch.setattr(agent_tools, "_plan_mirror", mirrored.append)
    return mirrored


@pytest.mark.parametrize("items", ["abc", [{"status": "pending"}], ["junk"], [{"title": ""}]])
def test_rejected_todo_list_leaves_the_old_one(todos: list, items) -> None:
    result = agent_tools._handle_todo_write({"items": items})
    assert result.error and "unchanged" in result.error
    assert (agent_tools.get_todos(), todos) == ([{"title": "keep", "status": "completed"}], [])


def test_todo_content_is_an_alias_for_title(todos: list) -> None:
    result = agent_tools._handle_todo_write({"items": [{"content": "x"}]})
    assert "[ ] x" in result.output
    assert todos == [[{"title": "x", "status": "not-started"}]]


def _write_tool(seen: list) -> dict:
    def _execute(path: str = "", content: str = "", append: bool = False) -> str:
        seen.append((content, append))
        return "ok"

    props = {"path": {"type": "string"}, "content": {"type": "string"}}
    props["append"] = {"type": "boolean"}
    return {
        "name": "w",
        "description": "",
        "parameters": {"properties": props},
        "execute": _execute,
    }


def test_dispatch_hands_the_handler_schema_typed_arguments() -> None:
    from unittest.mock import MagicMock

    from r4.companion.agent import ResearchCompanion
    from r4.companion.context import ContextManager
    from r4.companion.permissions import PermissionManager, PermissionMode
    from r4.companion.skills import SkillRegistry

    client = MagicMock()
    client._config.model = "test-model"
    perms = PermissionManager(mode=PermissionMode.AUTO_SAFE)
    perms.set_approval_callback(lambda *_a: True)
    agent = ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=perms,
    )
    seen: list = []
    raw = json.dumps({"path": "cfg.json", "content": '{"a": 1}', "append": "false"})
    call = {"id": "c1", "type": "function", "function": {"name": "w", "arguments": raw}}
    assert agent._execute_tool_call(call, [_write_tool(seen)]) == "ok"
    assert seen == [('{"a": 1}', False)]


# ── item 1b: a flag-named script never reaches a local scheduler CLI ───────
# (2026-11-24, S-D37-1: the local-sbatch fallback this pinned is removed —
# DEC-037; the script goes to UMRS as a path, never into an argv here.)


def test_hpc_submit_never_hands_a_flag_named_script_to_sbatch(tmp_path: Path, monkeypatch) -> None:
    """A script named like a flag ("--wrap=...") reaches no subprocess at all."""
    script = tmp_path / "--wrap=touch PWNED"
    script.write_text("#!/bin/sh\n")
    argv: list = []
    monkeypatch.setattr(t, "_off_cluster", lambda _tool: None)
    monkeypatch.setattr(t, "_hpc_submit_via_umrs", lambda _path, **_k: None)
    monkeypatch.setattr(t, "_WORKFLOW_ARMED", False)
    monkeypatch.setattr(t.subprocess, "run", lambda cmd, **_kw: argv.append(cmd))
    out = t._hpc_submit("--wrap=touch PWNED")
    assert out.startswith("Error:") and "nothing was submitted" in out
    assert argv == []
