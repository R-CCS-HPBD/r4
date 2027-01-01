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
    agent._delegable_tools = wire_tools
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


def test_review_spawn_adds_only_shell_exec(fast: None, monkeypatch: pytest.MonkeyPatch) -> None:
    kwargs = _spawn_kwargs(monkeypatch, _agent(), _wire_tools(), type="review")

    assert kwargs["system"] == SUBAGENT_TYPES["review"].system_prompt
    assert {tool["name"] for tool in kwargs["tools"]} == READ_TOOLS | {"shell_exec"}
    assert kwargs["model"] == "test-model"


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


@pytest.fixture
def fast(monkeypatch: pytest.MonkeyPatch) -> None:
    """A platform that serves the ``fast`` role."""
    monkeypatch.delenv("R4_REVIEW_MODEL", raising=False)
    monkeypatch.setattr("r4.companion.agent._fast_role_model", lambda _client: "svc-fast")


def _model_of(agent: ResearchCompanion, kind: str, asked: str | None = None) -> str | None:
    return agent._subagent_model(agent._typed_model(SUBAGENT_TYPES[kind], asked))


def test_review_runs_on_the_session_model_and_explore_on_fast(fast: None) -> None:
    """ADR-127 S3: the review role never falls back to ``fast``."""
    agent = _agent()
    agent.model = "chat-model"

    assert _model_of(agent, "review") == "chat-model"
    assert _model_of(agent, "explore") == "svc-fast"


def test_the_review_model_is_an_explicit_choice(
    fast: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_REVIEW_MODEL", "careful-model")
    agent = _agent()

    assert _model_of(agent, "review") == "careful-model"
    assert _model_of(agent, "review", "named-in-the-call") == "named-in-the-call"
    assert _model_of(agent, "explore") == "svc-fast"


def test_a_review_started_by_a_fast_child_runs_on_the_session_model(fast: None) -> None:
    child = _agent()._new_subagent()

    assert child.model == "svc-fast"
    assert _model_of(child, "review") == "test-model"


def test_a_review_on_the_config_model_keeps_the_synced_window(fast: None) -> None:
    """A session without a model of its own runs on the client's."""
    agent = _agent()
    agent.model_context_window = 40_000

    assert agent._new_subagent("test-model").model_context_window == 40_000
    assert agent._new_subagent("other").model_context_window is None


def _lead_after(message: str, **refused: Any) -> ResearchCompanion:
    """A lead that finished a turn on ``message``, with real tools and a
    scripted model that answers at once."""
    agent = _agent()
    message_out = {"role": "assistant", "content": "ok"}
    agent.client._request.return_value = MagicMock(
        content="ok",
        model="test-model",
        usage=MagicMock(prompt_tokens=3, completion_tokens=1, total_tokens=4),
        raw_response={"choices": [{"message": message_out, "finish_reason": "stop"}]},
    )
    tools = [{**tool, "description": "", "parameters": {}} for tool in _wire_tools()]
    agent.send(message, tools=tools, **refused)
    return agent


def _asked_tools(agent: ResearchCompanion) -> set[str]:
    payload = agent.client._request.call_args_list[-1].args[0]
    return {tool["function"]["name"] for tool in payload["tools"]}


def _review_child_tools(agent: ResearchCompanion) -> set[str]:
    """The tools in the request a background review child really sends."""
    agent._async_agent_spawn_exec("Check the diff against the task.", type="review")
    assert agent._async_pool.wait_idle(10)
    return _asked_tools(agent)


def test_a_review_child_is_offered_shell_exec_whatever_the_task_says() -> None:
    """Family selection left it out of the lead's request, then of the child's."""
    agent = _lead_after("Fix the parser bug in a.py.")
    assert "shell_exec" not in _asked_tools(agent)

    offered = _review_child_tools(agent)

    assert READ_TOOLS | {"shell_exec"} <= offered
    assert not {"file_write", "apply_patch"} & offered


@pytest.mark.parametrize(
    "refused",
    [{"offer_only_names": frozenset(READ_TOOLS)}, {"tool_refusals": {"shell_exec": "no"}}],
)
def test_a_tool_the_turn_refuses_is_not_handed_on(refused: dict[str, Any]) -> None:
    """Plan mode: a review child must not run what its lead may not."""
    offered = _review_child_tools(_lead_after("Run it in the shell.", **refused))

    assert READ_TOOLS <= offered
    assert "shell_exec" not in offered


def test_review_is_not_a_role_a_front_advertises() -> None:
    from r4.service_roles import ROLES

    assert SUBAGENT_TYPES["review"].model_role == "review"
    assert "review" not in ROLES
