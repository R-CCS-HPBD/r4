"""Bridge startup and long-session work must not gate the first response."""

from __future__ import annotations

import threading
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from bridge_rpc_harness import Harness, make_harness

from r4.companion.event_log import EventLog
from r4.companion.session_store import CompanionSessionStore
from r4.companion.subagent_sessions import SubagentSessionRecorder


@pytest.fixture
def harness(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> Harness:
    return make_harness(tmp_path, monkeypatch)


def test_initialize_returns_before_the_deferred_mirror(
    harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()
    mirrored: list[str] = []
    done = threading.Event()
    errors: list[BaseException] = []

    def blocked_mirror(*args: Any) -> None:
        mirrored.append(args[0].session_id)
        release.wait(3)

    monkeypatch.setattr(harness.store, "_mirror_snapshot", blocked_mirror)
    result: dict[str, Any] = {}

    def initialize() -> None:
        try:
            result.update(harness.server.initialize({"venue": "local"}))
        except BaseException as exc:
            errors.append(exc)
        finally:
            done.set()

    worker = threading.Thread(target=initialize)
    worker.start()
    try:
        assert done.wait(1), "initialize waited for the journal mirror"
        session_id = result["session"]["id"]
        assert harness.store.get_session_record(session_id) is not None
    finally:
        release.set()
        worker.join(timeout=3)
    for thread in threading.enumerate():
        if thread.name == "bridge-init-save":
            thread.join(timeout=3)
    assert errors == []
    assert mirrored == [session_id]


def test_initialize_defers_mcp_and_model_http_probes(harness: Harness) -> None:
    harness.client.mcp = SimpleNamespace(
        list_servers=MagicMock(return_value=[]),
        list_tools=MagicMock(return_value=[]),
    )
    harness.client.list_endpoints = MagicMock(
        side_effect=AssertionError("model probe on initialize")
    )

    state = harness.server.initialize({"venue": "local"})
    assert state["session"]["id"]
    harness.client.mcp.list_servers.assert_not_called()
    harness.client.mcp.list_tools.assert_not_called()
    harness.client.list_endpoints.assert_not_called()

    harness.session._hydrate_mcp()
    harness.session._hydrate_mcp()
    assert harness.client.mcp.list_servers.call_count == 1
    assert harness.client.mcp.list_tools.call_count == 1


def test_subagent_transient_deltas_do_no_durable_io(tmp_path: Any) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = MagicMock()
    recorder = SubagentSessionRecorder(
        store,
        "parent",
        "lead",
        event_log=EventLog(str(tmp_path / "children.db")),
        remote=remote,
    )
    execution = recorder.begin(
        agent_id="child",
        task="inspect",
        system_prompt="",
        model="model",
        execution_kind="sync",
        tools=[],
    )
    append = MagicMock(wraps=recorder.event_log.append)
    recorder.event_log.append = append  # type: ignore[method-assign]
    remote.append_event.reset_mock()
    for kind in ("response_chunk", "reasoning_delta"):
        for _ in range(100):
            execution._record_event(
                SimpleNamespace(event_type=SimpleNamespace(value=kind), message="token", data={})
            )
    append.assert_not_called()
    remote.append_event.assert_not_called()

    execution._record_event(
        SimpleNamespace(
            event_type=SimpleNamespace(value="response_done"), message="answer", data={}
        )
    )
    assert [call.kwargs["event_type"] for call in append.call_args_list] == ["response_done"]
    assert remote.append_event.call_count == 1


def test_orphan_recovery_uses_metadata_rows_not_full_session_inventory(tmp_path: Any) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    root = SubagentSessionRecorder(store, "parent", "lead")
    outer = root.begin(
        agent_id="outer",
        task="outer",
        system_prompt="",
        model="model",
        execution_kind="sync",
        tools=[],
    )
    nested = SubagentSessionRecorder(store, outer.child_session_id, "outer").begin(
        agent_id="inner",
        task="inner",
        system_prompt="",
        model="model",
        execution_kind="sync",
        tools=[],
    )

    def no_full_inventory(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("orphan recovery decoded a full sessions inventory")

    store.list_sessions = no_full_inventory  # type: ignore[method-assign]
    root.recover_orphaned()
    outer_row = store.get_session_record(outer.child_session_id)
    nested_row = store.get_session_record(nested.child_session_id)
    assert outer_row is not None and outer_row["metadata"]["subagent_status"] == "failed"
    assert nested_row is not None and nested_row["metadata"]["subagent_status"] == "failed"
