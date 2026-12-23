"""Cooperative cancellation of one async child without cancelling its lead."""

from __future__ import annotations

import json
import threading
import time
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion.agent import ResearchCompanion
from r4.companion.agent_profile import tool_allowlist
from r4.companion.async_agents import AsyncAgentPool
from r4.companion.cancellation import TurnCancellation
from r4.companion.skills import ALWAYS_ON_TOOL_NAMES


def _agent() -> ResearchCompanion:
    client = MagicMock()
    client._config.model = "test-model"
    return ResearchCompanion(client, model="test-model")


def _install_blocking_children(
    agent: ResearchCompanion,
    monkeypatch: pytest.MonkeyPatch,
    *tasks: str,
) -> tuple[dict[str, ResearchCompanion], dict[str, threading.Event], dict[str, threading.Event]]:
    children: dict[str, ResearchCompanion] = {}
    entered = {task: threading.Event() for task in tasks}
    releases = {task: threading.Event() for task in tasks}

    def new_child(_model: str | None = None) -> ResearchCompanion:
        child = _agent()

        def send(task: str, **_kwargs: Any) -> str:
            children[task] = child
            entered[task].set()
            child._turn_cancel.register_close(releases[task].set)
            if not releases[task].wait(3):
                raise TimeoutError(f"test child {task!r} was not released")
            child._turn_cancel.check()
            return f"finished:{task}"

        monkeypatch.setattr(child, "send", send)
        return child

    monkeypatch.setattr(agent, "_new_subagent", new_child)
    return children, entered, releases


def _wait_for_status(record: Any, status: str) -> None:
    deadline = time.monotonic() + 3
    while record.status == "running" and time.monotonic() < deadline:
        time.sleep(0.005)
    assert record.status == status


def _cancel_tool(agent: ResearchCompanion) -> dict[str, Any]:
    return agent._async_agent_cancel_tool_dict()


def _spawn_running_pair(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[
    ResearchCompanion,
    TurnCancellation,
    dict[str, ResearchCompanion],
    dict[str, threading.Event],
    Any,
    Any,
]:
    agent = _agent()
    parent_cancel = TurnCancellation()
    agent.set_turn_cancel(parent_cancel)
    children, entered, releases = _install_blocking_children(
        agent, monkeypatch, "target", "sibling"
    )
    agent.spawn_subagent_async("target")
    agent.spawn_subagent_async("sibling")
    assert entered["target"].wait(2)
    assert entered["sibling"].wait(2)
    records = {record.task: record for record in agent._async_pool._records.values()}
    return agent, parent_cancel, children, releases, records["target"], records["sibling"]


def _assert_only_target_cancelled(
    parent_cancel: TurnCancellation,
    children: dict[str, ResearchCompanion],
    target: Any,
    sibling: Any,
) -> None:
    assert not parent_cancel.is_set()
    assert not children["sibling"]._turn_cancel.is_set()
    assert sibling.status == "running"
    assert children["target"]._turn_cancel is not parent_cancel
    assert children["sibling"]._turn_cancel is not parent_cancel
    assert target.status == "cancelled"


def _assert_sibling_completed_and_notifications(
    agent: ResearchCompanion,
    target: Any,
    sibling: Any,
) -> None:
    assert agent._async_pool.wait_idle(3)
    assert sibling.status == "completed"
    assert sibling.result == "finished:sibling"
    notifications = agent._async_pool.drain()
    _assert_notification(notifications, target, "cancelled")
    _assert_notification(notifications, sibling, "completed")


def _assert_notification(notifications: list[str], record: Any, status: str) -> None:
    assert any(
        f"<agent-id>{record.agent_id}</agent-id>" in note and f"<status>{status}</status>" in note
        for note in notifications
    )


def test_cancel_running_agent_stops_only_that_child(monkeypatch: pytest.MonkeyPatch) -> None:
    agent, parent_cancel, children, releases, target, sibling = _spawn_running_pair(monkeypatch)

    try:
        response = json.loads(_cancel_tool(agent)["execute"](target.agent_id))
        assert response["ok"] is True
        assert response["status"] == "running"
        _wait_for_status(target, "cancelled")
        _assert_only_target_cancelled(parent_cancel, children, target, sibling)

        releases["sibling"].set()
        _assert_sibling_completed_and_notifications(agent, target, sibling)
    finally:
        releases["target"].set()
        releases["sibling"].set()


def test_cancel_unknown_and_terminal_records_is_explicit_and_non_mutating() -> None:
    agent = object.__new__(ResearchCompanion)
    agent._async_pool = AsyncAgentPool()
    tool = _cancel_tool(agent)

    unknown = json.loads(tool["execute"]("missing"))
    assert unknown["ok"] is False
    assert unknown["status"] == "unknown"
    assert "unknown" in unknown["error"]

    record = agent._async_pool.spawn("finished", lambda _record: "kept result")
    assert agent._async_pool.wait_idle(2)
    before = (record.status, record.result, record.error)
    terminal = json.loads(tool["execute"](record.agent_id))
    assert terminal["ok"] is False
    assert terminal["status"] == "completed"
    assert "already completed" in terminal["error"]
    assert (record.status, record.result, record.error) == before


def test_cancelling_an_already_cancelled_child_does_not_change_its_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent = _agent()
    _children, entered, releases = _install_blocking_children(agent, monkeypatch, "target")
    agent.spawn_subagent_async("target")
    assert entered["target"].wait(2)
    record = next(iter(agent._async_pool._records.values()))
    assert json.loads(_cancel_tool(agent)["execute"](record.agent_id))["ok"] is True
    _wait_for_status(record, "cancelled")
    before = (record.status, record.result, record.error)

    response = json.loads(_cancel_tool(agent)["execute"](record.agent_id))
    assert response["ok"] is False
    assert response["status"] == "cancelled"
    assert (record.status, record.result, record.error) == before
    releases["target"].set()


def test_parent_turn_cancellation_still_propagates_to_all_running_children(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent = _agent()
    parent_cancel = TurnCancellation()
    agent.set_turn_cancel(parent_cancel)
    children, entered, _releases = _install_blocking_children(agent, monkeypatch, "first", "second")
    agent.spawn_subagent_async("first")
    agent.spawn_subagent_async("second")
    assert entered["first"].wait(2)
    assert entered["second"].wait(2)

    parent_cancel.request()

    assert agent._async_pool.wait_idle(3)
    assert [record.status for record in agent._async_pool._records.values()] == [
        "cancelled",
        "cancelled",
    ]
    assert children["first"]._turn_cancel.is_set()
    assert children["second"]._turn_cancel.is_set()


def test_pool_cancel_marks_a_returning_runner_cancelled() -> None:
    pool = AsyncAgentPool()
    started = threading.Event()
    release = threading.Event()

    def runner(_record: Any) -> str:
        started.set()
        assert release.wait(2)
        return "late result"

    record = pool.spawn("returning", runner)
    assert started.wait(2)
    response = pool.cancel(record.agent_id)
    assert response["ok"] is True
    release.set()
    assert pool.wait_idle(2)
    assert record.status == "cancelled"
    assert record.result == "late result"


def test_cancel_terminal_pool_record_preserves_its_result() -> None:
    pool = AsyncAgentPool()
    record = pool.spawn("done", lambda _record: "finished")
    assert pool.wait_idle(2)
    response = pool.cancel(record.agent_id)

    assert response["ok"] is False
    assert response["status"] == "completed"
    assert record.result == "finished"


def test_cancel_is_registered_with_the_other_async_agent_tools() -> None:
    agent = object.__new__(ResearchCompanion)
    agent._async_pool = AsyncAgentPool()
    wired = agent._with_async_agent_tools([{"name": "file_read"}])
    names = {tool["name"] for tool in wired}

    expected = {
        "async_agent_spawn",
        "async_agent_status",
        "async_agent_message",
        "async_agent_cancel",
    }
    assert expected <= names
    assert "async_agent_cancel" in ALWAYS_ON_TOOL_NAMES
    assert "async_agent_cancel" in tool_allowlist()
    assert _cancel_tool(agent)["concurrency_safe"] is True
    assert agent._with_async_agent_tools(wired) == wired


def test_follow_up_gets_a_fresh_independently_cancellable_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent = _agent()
    parent_cancel = TurnCancellation()
    agent.set_turn_cancel(parent_cancel)
    children, entered, releases = _install_blocking_children(
        agent, monkeypatch, "initial", "follow up"
    )
    releases["initial"].set()
    agent.spawn_subagent_async("initial")
    assert entered["initial"].wait(2)
    assert agent._async_pool.wait_idle(2)
    record = next(iter(agent._async_pool._records.values()))
    initial_token = children["initial"]._turn_cancel

    agent.message_subagent(record.agent_id, "follow up")
    assert entered["follow up"].wait(2)
    assert children["follow up"]._turn_cancel is not initial_token
    response = json.loads(_cancel_tool(agent)["execute"](record.agent_id))
    assert response["ok"] is True
    _wait_for_status(record, "cancelled")
    assert not parent_cancel.is_set()
    releases["follow up"].set()
