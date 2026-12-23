"""ADR-127 S2: typed background sub-agent prompts and tool filtering."""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion.agent import ResearchCompanion
from r4.companion.context import ContextManager
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.skills import SkillRegistry
from r4.companion.subagent_types import SUBAGENT_TYPES, typed_tools

READ_TOOLS = {"file_read", "grep_search", "glob_search", "list_dir"}


def _agent() -> ResearchCompanion:
    client = MagicMock()
    client._config.model = "test-model"
    return ResearchCompanion(
        client,
        context_manager=ContextManager(client=client),
        skill_registry=SkillRegistry(),
        permission_manager=PermissionManager(mode=PermissionMode.TRUST),
    )


def _wire_tools() -> list[dict[str, Any]]:
    return [
        {"name": name, "marker": name}
        for name in (
            "file_write",
            "shell_exec",
            "file_read",
            "grep_search",
            "glob_search",
            "list_dir",
            "apply_patch",
        )
    ]


def _spawn_kwargs(
    monkeypatch: pytest.MonkeyPatch,
    agent: ResearchCompanion,
    wire_tools: list[dict[str, Any]] | None,
    **kwargs: Any,
) -> dict[str, Any]:
    agent._last_wire_tools = wire_tools
    spawn = MagicMock(return_value='{"agent_id": "a1"}')
    monkeypatch.setattr(agent, "spawn_subagent_async", spawn)
    agent._async_agent_spawn_exec("inspect the change", **kwargs)
    return spawn.call_args.kwargs


def test_type_data_has_read_only_tools_and_result_contracts() -> None:
    assert set(SUBAGENT_TYPES) == {"explore", "review"}
    assert SUBAGENT_TYPES["explore"].tool_names == READ_TOOLS
    assert SUBAGENT_TYPES["review"].tool_names == READ_TOOLS | {"shell_exec"}
    assert not ({"file_write", "file_edit", "apply_patch"} & SUBAGENT_TYPES["review"].tool_names)
    assert "findings with file paths" in SUBAGENT_TYPES["explore"].system_prompt
    assert "only blocking findings" in SUBAGENT_TYPES["review"].system_prompt
    assert "file and line" in SUBAGENT_TYPES["review"].system_prompt


def test_spawn_schema_documents_the_optional_type() -> None:
    tool = _agent()._async_agent_spawn_tool_dict()
    properties = tool["parameters"]["properties"]

    # 2026-12-15, ADR-127 S2: typed children replace the former no-tools spawn.
    assert properties["type"]["enum"] == ["explore", "review"]
    assert properties["type"]["default"] == "explore"
    assert "explore" in tool["description"]
    assert "review" in tool["description"]


def test_default_spawn_gets_only_parent_read_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kwargs = _spawn_kwargs(monkeypatch, _agent(), _wire_tools())

    assert kwargs["system"] == SUBAGENT_TYPES["explore"].system_prompt
    assert kwargs["tools"] == [tool for tool in _wire_tools() if tool["name"] in READ_TOOLS]
    assert kwargs["model"] is None


def test_review_spawn_adds_only_shell_exec(monkeypatch: pytest.MonkeyPatch) -> None:
    kwargs = _spawn_kwargs(monkeypatch, _agent(), _wire_tools(), type="review")

    assert kwargs["system"] == SUBAGENT_TYPES["review"].system_prompt
    assert {tool["name"] for tool in kwargs["tools"]} == READ_TOOLS | {"shell_exec"}


def test_unknown_spawn_type_is_refused_before_starting_a_child(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent = _agent()
    spawn = MagicMock()
    monkeypatch.setattr(agent, "spawn_subagent_async", spawn)

    result = agent._async_agent_spawn_exec("inspect", type="writer")

    assert "writer" in result
    assert "explore" in result
    assert "review" in result
    spawn.assert_not_called()


def test_parent_without_tools_yields_child_without_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kwargs = _spawn_kwargs(monkeypatch, _agent(), None)

    assert kwargs["tools"] == []


def test_filter_preserves_parent_tool_objects_and_order() -> None:
    tools = _wire_tools()

    filtered = typed_tools(tools, SUBAGENT_TYPES["explore"])

    assert filtered == [tool for tool in tools if tool["name"] in READ_TOOLS]
    assert all(actual is expected for actual, expected in zip(filtered, tools[2:6]))
