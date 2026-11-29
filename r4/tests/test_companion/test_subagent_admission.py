"""Root-scoped, atomic admission limits for nested sync and async subagents."""

from __future__ import annotations

import json
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion import agent as agent_module
from r4.companion.agent import CompanionEventType, ResearchCompanion
from r4.companion.session_store import CompanionSessionStore


@pytest.fixture(autouse=True)
def _clean_admission_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("R4_COMPANION_SUBAGENT_MAX_DEPTH", raising=False)
    monkeypatch.delenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", raising=False)
    monkeypatch.setattr(agent_module, "_fast_role_model", lambda _client: None)


def _client() -> MagicMock:
    client = MagicMock()
    client._config.model = "test-model"
    return client


def _agent(**kwargs: Any) -> ResearchCompanion:
    return ResearchCompanion(_client(), model="test-model", **kwargs)


def _instant_send(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        ResearchCompanion,
        "send",
        lambda self, task, **_kwargs: f"answer:{task}",
    )


def _subagent_row_count(db_path: Any) -> int:
    with sqlite3.connect(str(db_path)) as connection:
        rows = connection.execute("SELECT metadata FROM sessions").fetchall()
    return sum(json.loads(row[0]).get("session_kind") == "subagent" for row in rows)


def _result_events(events: list[Any]) -> list[Any]:
    return [event for event in events if event.event_type is CompanionEventType.AGENT_RESULT]


def _saved_spawn(store: CompanionSessionStore, events: list[Any], index: int = 0) -> dict[str, Any]:
    spawns = [event.data for event in events if event.event_type is CompanionEventType.AGENT_SPAWN]
    saved = store.get_session_record(spawns[index]["child_session_id"])
    assert saved is not None
    return saved


def _fail_first_construction(
    agent: ResearchCompanion, monkeypatch: pytest.MonkeyPatch, error: BaseException
) -> list[int]:
    original_new = agent._new_subagent
    attempts = [0]

    def fail_first(model: str | None = None) -> ResearchCompanion:
        attempts[0] += 1
        if attempts[0] == 1:
            raise error
        return original_new(model)

    monkeypatch.setattr(agent, "_new_subagent", fail_first)
    return attempts


def _failed_async_record(agent: ResearchCompanion, task: str = "broken initial") -> str:
    assert "Background agent" in agent.spawn_subagent_async(task)
    assert agent._async_pool.wait_idle()
    agent_id, record = next(iter(agent._async_pool._records.items()))
    assert record.status == "failed"
    return agent_id


def test_depth_refusal_precedes_recording_events_and_child_construction(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_DEPTH", "1")
    db_path = tmp_path / "children.db"
    store = CompanionSessionStore(db_path=db_path)
    parent = store.create_session(_client(), name="parent", model="test-model")
    parent_events: list[Any] = []
    child_events: list[Any] = []
    parent.agent.on_event(parent_events.append)
    original_new = parent.agent._new_subagent

    def make_outer_child(model: str | None = None) -> ResearchCompanion:
        child = original_new(model)
        child.on_event(child_events.append)
        child.send = lambda *_args, **_kwargs: child.spawn_subagent("too deep")

        def forbidden_construction(_model: str | None = None) -> ResearchCompanion:
            raise AssertionError("a depth-refused child must not be constructed")

        child._new_subagent = forbidden_construction
        return child

    monkeypatch.setattr(parent.agent, "_new_subagent", make_outer_child)
    with pytest.raises(RuntimeError, match="depth"):
        parent.agent.spawn_subagent("outer")

    spawns = [
        event for event in parent_events if event.event_type is CompanionEventType.AGENT_SPAWN
    ]
    assert len(spawns) == 1
    assert child_events == []
    assert _subagent_row_count(db_path) == 1
    parent.client._request.assert_not_called()


def test_async_total_refusal_creates_no_row_or_spawn(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    db_path = tmp_path / "children.db"
    store = CompanionSessionStore(db_path=db_path)
    parent = store.create_session(_client(), name="parent", model="test-model")
    events: list[Any] = []
    parent.agent.on_event(events.append)
    _instant_send(monkeypatch)
    assert "Background agent" in parent.agent.spawn_subagent_async("first")
    assert parent.agent._async_pool.wait_idle()

    assert "total" in json.loads(parent.agent.spawn_subagent_async("refused"))["error"]
    spawns = [event for event in events if event.event_type is CompanionEventType.AGENT_SPAWN]
    assert len(spawns) == 1
    assert _subagent_row_count(db_path) == 1


def test_nested_sync_and_async_children_share_the_unique_total(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_DEPTH", "3")
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "3")
    agent = _agent()

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        if task != "outer":
            return f"answer:{task}"
        assert self.spawn_subagent("nested sync") == "answer:nested sync"
        assert "Background agent" in self.spawn_subagent_async("nested async")
        assert self._async_pool.wait_idle()
        return "answer:outer"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    assert agent.spawn_subagent("outer") == "answer:outer"
    assert "total" in json.loads(agent.spawn_subagent_async("async overflow"))["error"]
    with pytest.raises(RuntimeError, match="total"):
        agent.spawn_subagent("sync overflow")


def test_sync_and_async_sibling_admission_is_atomic(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "4")
    _instant_send(monkeypatch)
    agent = _agent()
    agent._async_pool._max = 16
    barrier = threading.Barrier(12)

    def spawn(index: int) -> str:
        barrier.wait(timeout=3)
        try:
            if index % 2:
                return agent.spawn_subagent(f"sync {index}")
            return agent.spawn_subagent_async(f"async {index}")
        except RuntimeError as exc:
            return str(exc)

    with ThreadPoolExecutor(max_workers=12) as executor:
        results = list(executor.map(spawn, range(12)))

    admitted = [result for result in results if result.startswith(("answer:", "Background agent"))]
    async_admitted = [result for result in admitted if result.startswith("Background agent")]
    assert len(admitted) == 4
    assert agent._async_pool.wait_idle()
    assert len(agent._async_pool.status()) == len(async_admitted)


def test_pool_cap_refusal_releases_its_total_reservation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "2")
    agent = _agent()
    agent._async_pool._max = 1
    release = threading.Event()

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        if task == "first":
            assert release.wait(3)
        return f"answer:{task}"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    assert "Background agent" in agent.spawn_subagent_async("first")
    assert "cap 1" in json.loads(agent.spawn_subagent_async("over cap"))["error"]
    release.set()
    assert agent._async_pool.wait_idle()

    assert "Background agent" in agent.spawn_subagent_async("after cap")
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("over total"))["error"]


def test_follow_up_consumes_no_new_descendant(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    assert "Background agent" in agent.spawn_subagent_async("initial")
    assert agent._async_pool.wait_idle()
    agent_id = next(iter(agent._async_pool._records))

    assert "Follow-up sent" in agent.message_subagent(agent_id, "follow up")
    assert agent._async_pool.wait_idle()
    assert "answer:follow up" in agent._async_pool.drain()[-1]
    assert "total" in json.loads(agent.spawn_subagent_async("new child"))["error"]


def test_child_cannot_loosen_root_limits_from_changed_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_DEPTH", "1")
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "7")
    parent = _agent()
    child = parent._new_subagent()
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_DEPTH", "99")
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "99")
    _instant_send(monkeypatch)

    with pytest.raises(RuntimeError, match="depth"):
        child.spawn_subagent("not allowed")
    assert child._subagent_budget is parent._subagent_budget
    assert child._subagent_budget.max_depth == 1
    assert child._subagent_budget.max_total == 7


def test_one_round_parent_still_gives_child_one_round() -> None:
    parent = _agent(max_tool_rounds=1)
    child = parent._new_subagent()
    assert child.max_tool_rounds == 1


def test_failed_real_child_still_consumes_its_unique_total(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    agent = _agent()

    def fail(_self: ResearchCompanion, _task: str, **_kwargs: Any) -> str:
        raise RuntimeError("model down")

    monkeypatch.setattr(ResearchCompanion, "send", fail)
    with pytest.raises(RuntimeError, match="model down"):
        agent.spawn_subagent("first")
    with pytest.raises(RuntimeError, match="total"):
        agent.spawn_subagent("second")


def test_pre_start_child_construction_failure_releases_reservation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    original_new = agent._new_subagent
    attempts = 0

    def fail_first(model: str | None = None) -> ResearchCompanion:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("constructor down")
        return original_new(model)

    monkeypatch.setattr(agent, "_new_subagent", fail_first)
    with pytest.raises(RuntimeError, match="constructor down"):
        agent.spawn_subagent("first")
    assert agent.spawn_subagent("second") == "answer:second"


def test_failed_async_constructor_follow_up_readmits_then_overflow_refuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    attempts = _fail_first_construction(agent, monkeypatch, RuntimeError("constructor down"))
    agent_id = _failed_async_record(agent)

    assert "Follow-up sent" in agent.message_subagent(agent_id, "recovered")
    assert agent._async_pool.wait_idle()
    assert any("answer:recovered" in note for note in agent._async_pool.drain())
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]
    assert attempts[0] == 2, "the total refusal must not construct another child"


def test_recovered_child_refusal_is_structured_and_has_no_new_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    events: list[Any] = []
    agent.on_event(events.append)
    attempts = _fail_first_construction(agent, monkeypatch, RuntimeError("constructor down"))
    agent_id = _failed_async_record(agent)
    assert "Background agent" in agent.spawn_subagent_async("capacity owner")
    assert agent._async_pool.wait_idle()
    before = attempts[0]

    response = json.loads(agent.message_subagent(agent_id, "must not run"))

    assert "total" in response["error"]
    assert attempts[0] == before
    assert agent._async_pool.get(agent_id).history == []
    assert sum(event.event_type is CompanionEventType.AGENT_SPAWN for event in events) == 2
    agent.client._request.assert_not_called()


def test_send_failed_child_follow_up_does_not_admit_twice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    agent = _agent()

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        if task == "initial failure":
            raise RuntimeError("model down")
        return f"answer:{task}"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    agent_id = _failed_async_record(agent, "initial failure")

    assert "Follow-up sent" in agent.message_subagent(agent_id, "recovery without new slot")
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]


def test_send_failed_child_replacement_failure_keeps_original_reservation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    agent = _agent()

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        if task == "initial failure":
            raise RuntimeError("model down")
        return f"answer:{task}"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    agent_id = _failed_async_record(agent, "initial failure")
    record = agent._async_pool.get(agent_id)
    monkeypatch.setattr(
        agent,
        "_new_subagent",
        lambda _model=None: (_ for _ in ()).throw(RuntimeError("replacement down")),
    )

    assert "Follow-up sent" in agent.message_subagent(agent_id, "replacement")
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]
    assert record.reservation_owned and not record.reservation_recovery


def test_recovered_resume_start_failure_rolls_back_reacquired_slot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    _fail_first_construction(agent, monkeypatch, RuntimeError("constructor down"))
    agent_id = _failed_async_record(agent)

    with monkeypatch.context() as patch:
        patch.setattr(
            threading.Thread,
            "start",
            lambda _thread: (_ for _ in ()).throw(RuntimeError("resume start failed")),
        )
        with pytest.raises(RuntimeError, match="resume start failed"):
            agent.message_subagent(agent_id, "interrupted resume")

    assert "Follow-up sent" in agent.message_subagent(agent_id, "successful retry")
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]


def test_concurrent_recovery_admits_only_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    agent = _agent()
    release = threading.Event()

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        assert release.wait(3)
        return f"answer:{task}"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    attempts = _fail_first_construction(agent, monkeypatch, RuntimeError("constructor down"))
    agent_id = _failed_async_record(agent)
    barrier = threading.Barrier(2)

    def resume(_index: int) -> str:
        barrier.wait(timeout=3)
        return agent.message_subagent(agent_id, "one recovered child")

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(resume, range(2)))

    assert sum(result.startswith("Follow-up sent") for result in results) == 1
    assert attempts[0] == 2
    release.set()
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]


def test_sync_constructor_base_exception_releases_reservation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    agent = _agent()
    _fail_first_construction(agent, monkeypatch, KeyboardInterrupt())

    with pytest.raises(KeyboardInterrupt):
        agent.spawn_subagent("interrupted construction")
    assert agent.spawn_subagent("after interruption") == "answer:after interruption"


def test_async_constructor_base_exception_releases_once(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    _instant_send(monkeypatch)
    monkeypatch.setattr(threading, "excepthook", lambda _args: None)
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    parent = store.create_session(_client(), name="parent", model="test-model")
    events: list[Any] = []
    agent = parent.agent
    agent.on_event(events.append)
    _fail_first_construction(agent, monkeypatch, KeyboardInterrupt())

    assert "Background agent" in agent.spawn_subagent_async("interrupted construction")
    record = next(iter(agent._async_pool._records.values()))
    assert record.thread is not None
    record.thread.join(timeout=3)
    assert not record.thread.is_alive()
    saved = _saved_spawn(store, events)
    results = _result_events(events)
    assert saved["metadata"]["subagent_status"] == "failed"
    assert results[-1].data["status"] == "error"

    assert "Background agent" in agent.spawn_subagent_async("after interruption")
    assert agent._async_pool.wait_idle()
    assert "total" in json.loads(agent.spawn_subagent_async("overflow"))["error"]


def test_async_follow_up_base_exception_finalizes_durable_child(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    parent = store.create_session(_client(), name="parent", model="test-model")
    events: list[Any] = []
    agent = parent.agent
    agent.on_event(events.append)

    def send(self: ResearchCompanion, task: str, **_kwargs: Any) -> str:
        if task == "interrupt follow-up":
            raise KeyboardInterrupt()
        return f"answer:{task}"

    monkeypatch.setattr(ResearchCompanion, "send", send)
    assert "Background agent" in agent.spawn_subagent_async("initial")
    assert agent._async_pool.wait_idle()
    agent_id = next(iter(agent._async_pool._records))
    assert "Follow-up sent" in agent.message_subagent(agent_id, "interrupt follow-up")
    assert agent._async_pool.wait_idle()

    saved = _saved_spawn(store, events)
    results = _result_events(events)
    assert saved["metadata"]["subagent_status"] == "failed"
    assert results[-1].data["status"] == "error"


def test_sync_send_base_exception_finalizes_durable_child_without_release(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_COMPANION_SUBAGENT_MAX_TOTAL", "1")
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    parent = store.create_session(_client(), name="parent", model="test-model")
    events: list[Any] = []
    agent = parent.agent
    agent.on_event(events.append)

    def interrupt(_self: ResearchCompanion, _task: str, **_kwargs: Any) -> str:
        raise KeyboardInterrupt()

    monkeypatch.setattr(ResearchCompanion, "send", interrupt)
    with pytest.raises(KeyboardInterrupt):
        agent.spawn_subagent("interrupt send")

    saved = _saved_spawn(store, events)
    results = _result_events(events)
    assert saved["metadata"]["subagent_status"] == "failed"
    assert results[-1].data["status"] == "error"
    with pytest.raises(RuntimeError, match="total"):
        agent.spawn_subagent("overflow")
