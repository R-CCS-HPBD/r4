"""S5: remote child parity uses the S3 inspector and lease-only rail."""

from __future__ import annotations

import importlib
import json
from typing import Any
from unittest.mock import MagicMock
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from r4.companion.cancellation import TurnCancelledError
from r4.companion.event_log import EventLog
from r4.companion.session_store import CompanionSessionStore
from r4.companion.subagent_remote import inspect_remote_subagent
from r4.companion.subagent_sessions import SubagentSessionRecorder
from r4.companion.ui import rpc_schema
from r4.companion.ui.bridge_server import CompanionBridgeServer, _bridge_rpc_bindings
from r4.companion.ui.subagent_bridge import _inspection_result
from r4.errors import APIError
from r4.venue_rail import VenueRailClient, VenueRailError

CHILD = "child-session"
ROOT = "root-session"
PARENT_AGENT = "agent-parent"
AGENT = "agent-child"


def _metadata() -> dict[str, Any]:
    return {
        "session_kind": "subagent",
        "parent_session_id": ROOT,
        "parent_agent_id": PARENT_AGENT,
        "agent_id": AGENT,
        "task": "actual remote child task",
        "system_prompt": "actual remote child prompt",
        "declared_tools": ["file_read"],
        "execution_kind": "async",
        "subagent_status": "running",
        "started_at": "2026-11-10T00:00:00+00:00",
        "ended_at": "",
        "terminal_error": "",
        "follow_up_count": 0,
        "venue": "frontend",
        "event_log_error": "",
    }


def _seed(store: CompanionSessionStore, *, child: str = CHILD) -> None:
    store.save_subagent(
        session_id=child,
        name="remote child",
        model="child-model",
        messages=[
            {"role": "user", "content": "actual remote child task"},
            {"role": "assistant", "content": "actual full child answer"},
        ],
        metadata=_metadata(),
    )


def _event(event_id: int, *, message: str = "") -> dict[str, Any]:
    return {
        "id": event_id,
        "session_id": CHILD,
        "event_type": "tool_result",
        "timestamp": f"2026-11-10T00:00:0{event_id}+00:00",
        "message": message or f"event-{event_id}",
        "data": {
            "child_session_id": CHILD,
            "parent_session_id": ROOT,
            "parent_agent_id": PARENT_AGENT,
            "agent_id": AGENT,
            "result": f"actual-result-{event_id}",
        },
        "tool_name": "file_read",
        "tool_status": "success",
        "tool_duration_ms": 2,
        "agent_id": AGENT,
        "parent_agent_id": PARENT_AGENT,
        "task_id": None,
        "progress_pct": None,
        "intent": None,
        "rationale": None,
    }


class _OwnerClient:
    def __init__(self, record: dict[str, Any] | None = None) -> None:
        self.record = record
        self.events = [_event(index) for index in (1, 2, 3)]
        self.calls: list[str] = []
        self.error: Exception | None = None
        self.listing: list[dict[str, Any]] = []

    def get(self, url: str, **_kwargs: Any) -> dict[str, Any]:
        self.calls.append(url)
        if self.error is not None:
            raise self.error
        if "/subagent?" in url:
            query = parse_qs(urlsplit(url).query)
            after = int(query.get("after_id", ["0"])[0])
            limit = int(query.get("limit", ["100"])[0])
            remaining = [row for row in self.events if row["id"] > after]
            page = remaining[:limit]
            return {
                "record": self.record,
                "events": page,
                "next_after_id": page[-1]["id"] if page else after,
                "has_more": len(remaining) > limit,
                "total_events": len(self.events),
                "limit": limit,
            }
        return {"snapshots": self.listing, "count": len(self.listing)}


def _reader(store: CompanionSessionStore, client: Any = None) -> CompanionBridgeServer:
    server = CompanionBridgeServer.__new__(CompanionBridgeServer)
    server._store = store
    server._event_log = EventLog(str(store.db_path))
    server._session = None
    server._client = client
    return server


def _page_owner(record: dict[str, Any], page: dict[str, Any]) -> _OwnerClient:
    owner = _OwnerClient(record)
    owner.get = MagicMock(return_value={"record": record, **page})
    return owner


def _inspect(server: CompanionBridgeServer, **params: Any) -> dict[str, Any]:
    return _bridge_rpc_bindings(server)["inspect_subagent"]({"session_id": CHILD, **params})


def _assert_remote_history(
    first: dict[str, Any], second: dict[str, Any], record: dict[str, Any]
) -> None:
    assert first["session"]["messages"] == record["messages"]
    assert [row["id"] for row in first["events"]] == [1, 2]
    assert [row["id"] for row in second["events"]] == [3]
    assert second["has_more"] is False
    assert rpc_schema.validate_result("inspect_subagent", first) == []


def _assert_remote_read_only(server: Any, active: Any, first: dict[str, Any], owner: Any) -> None:
    assert first["source"] == "remote"
    assert first["remote_available"] is True
    assert first["read_only"] is True
    assert first["event_payload_cap"] == 8000
    assert server._session is active
    server._store.load.assert_not_called()
    server._store.save.assert_not_called()
    assert "/companion/sessions/child-session/subagent?" in owner.calls[0]


def _assert_remote_settling_result(result: dict[str, Any]) -> None:
    assert result["source"] == "remote"
    assert result["session_id"] == CHILD
    assert result["session"]["parent_session_id"] == ROOT
    assert result["session"]["parent_agent_id"] == PARENT_AGENT
    assert result["session"]["agent_id"] == AGENT
    assert rpc_schema.validate_result("inspect_subagent", result) == []


def test_owner_remote_read_reuses_s3_projection_pagination_and_generated_contract(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    remote_store = CompanionSessionStore(db_path=tmp_path / "empty.db")
    owner = _OwnerClient(record)
    server = _reader(remote_store, owner)
    active = object()
    server._session = active
    load = MagicMock(side_effect=AssertionError("remote inspection constructed a writer"))
    save = MagicMock(side_effect=AssertionError("remote inspection saved a session"))
    remote_store.load = load
    remote_store.save = save

    first = _inspect(server, remote=True, limit=2)
    second = _inspect(server, remote=True, after_id=first["next_after_id"], limit=2)

    _assert_remote_history(first, second, record)
    _assert_remote_read_only(server, active, first, owner)


def test_remote_inspection_observes_terminal_settling_between_pages(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    owner = _OwnerClient(record=record)
    owner.events = [_event(1)]
    server = _reader(store, owner)
    load = MagicMock(side_effect=AssertionError("remote inspection constructed a writer"))
    save = MagicMock(side_effect=AssertionError("remote inspection saved a local session"))
    store.load = load
    store.save = save

    first = _inspect(server, remote=True, limit=1)

    assert first["session"]["status"] == "running"
    assert [row["id"] for row in first["events"]] == [1]
    final_message = {"role": "assistant", "content": "the child settled"}
    owner.record = {
        **record,
        "metadata": {**record["metadata"], "subagent_status": "completed"},
        "messages": [*record["messages"], final_message],
    }
    owner.events = [_event(1), _event(2)]

    second = _inspect(server, remote=True, after_id=first["next_after_id"], limit=1)

    assert second["session"]["status"] == "completed"
    assert second["session"]["messages"] == [*record["messages"], final_message]
    assert [row["id"] for row in second["events"]] == [2]
    _assert_remote_settling_result(first)
    _assert_remote_settling_result(second)
    load.assert_not_called()
    save.assert_not_called()


def test_remote_read_rejects_record_for_another_child(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = dict(store.get_session_record(CHILD))
    record["id"] = "another-child"
    owner = _page_owner(
        record,
        {"events": [], "next_after_id": 0, "has_more": False, "total_events": 0, "limit": 100},
    )
    server = _reader(store, owner)

    with pytest.raises(ValueError, match=f"subagent session identity mismatch: {CHILD}"):
        _inspect(server, remote=True)


def test_remote_read_rejects_event_for_another_child(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    event = _event(1)
    event["session_id"] = "another-child"
    owner = _page_owner(
        record,
        {
            "events": [event],
            "next_after_id": 1,
            "has_more": False,
            "total_events": 1,
            "limit": 100,
        },
    )
    server = _reader(store, owner)

    with pytest.raises(ValueError, match=f"remote subagent event lineage mismatch: {CHILD}"):
        _inspect(server, remote=True)


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"session_id": None},
        {"session_id": ""},
        {"session_id": 0},
        {"session_id": False},
        {"session_id": 123},
        {"session_id": b"child-session"},
    ],
)
def test_remote_inspection_rejects_invalid_session_ids_before_http(params: dict[str, Any]) -> None:
    owner = _OwnerClient()

    with pytest.raises(ValueError, match="session_id"):
        inspect_remote_subagent(owner, params)

    assert owner.calls == []


@pytest.mark.parametrize(
    ("name", "value"),
    [("after_id", True), ("after_id", False), ("limit", True), ("limit", False)],
)
def test_remote_inspection_rejects_boolean_replay_arguments_before_http(
    name: str, value: bool
) -> None:
    owner = _OwnerClient()

    with pytest.raises(ValueError, match=name):
        inspect_remote_subagent(owner, {"session_id": CHILD, name: value})

    assert owner.calls == []


@pytest.mark.parametrize(("name", "value"), [("after_id", 1.5), ("limit", 2.5)])
def test_remote_inspection_rejects_fractional_replay_arguments_before_http(
    name: str, value: float
) -> None:
    owner = _OwnerClient()

    with pytest.raises(ValueError, match=name):
        inspect_remote_subagent(owner, {"session_id": CHILD, name: value})

    assert owner.calls == []


def test_remote_outage_and_unknown_never_fall_back_to_a_local_or_parent_row(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    owner = _OwnerClient()
    owner.error = RuntimeError("connection refused with private transport details")
    server = _reader(store, owner)

    with pytest.raises(ValueError, match="remote subagent inspection unavailable") as exc:
        _inspect(server, remote=True)
    assert "private transport details" not in str(exc.value)

    owner.error = APIError("subagent snapshot not found", status_code=404)
    with pytest.raises(ValueError, match="remote subagent session not found"):
        _inspect(server, remote=True)


def test_remote_inventory_retains_immediate_lineage_and_truthful_outage(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    owner = _OwnerClient()
    owner.listing = [
        {
            "session_id": CHILD,
            "name": "remote child",
            "updated_at": "2026-11-10T00:01:00+00:00",
            "venue": "frontend",
            "state": "ongoing",
            "archived_at": "",
            "session_kind": "subagent",
            "parent_session_id": ROOT,
            "parent_agent_id": PARENT_AGENT,
            "agent_id": AGENT,
            "subagent_status": "running",
        }
    ]
    server = _reader(store, owner)

    listed = server.list_sessions(
        {"session_kind": "subagent", "parent_session_id": ROOT, "agent_id": AGENT}
    )

    assert listed["remote_available"] is True
    (row,) = listed["sessions"]
    assert (row["sync"], row["parent_session_id"], row["agent_id"]) == (
        "remote-only",
        ROOT,
        AGENT,
    )
    assert row["subagent_status"] == "running"
    owner.error = RuntimeError("outage")
    degraded = server.list_sessions({"session_kind": "subagent"})
    assert degraded["remote_available"] is False
    assert degraded["remote_reason"]
    assert degraded["sessions"] == []


def test_local_child_inventory_and_inspection_make_no_remote_request(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    owner = _OwnerClient()
    owner.error = AssertionError("local-only behavior contacted the remote")
    server = _reader(store, owner)

    local = _inspect(server)
    listed = server.list_sessions({"session_kind": "subagent", "no_remote": True})

    assert local["source"] == "local"
    assert local["remote_available"] is False
    assert len(listed["sessions"]) == 1
    assert listed["remote_available"] is False
    assert listed["remote_reason"] == ""
    assert owner.calls == []


def _listed_child(child: str, status: str) -> dict[str, Any]:
    """A UMRS child summary row (the listing route has no status parameter)."""
    return {
        "session_id": child,
        "name": child,
        "updated_at": "2026-11-10T00:01:00+00:00",
        "venue": "frontend",
        "state": "ongoing",
        "archived_at": "",
        "session_kind": "subagent",
        "parent_session_id": ROOT,
        "parent_agent_id": PARENT_AGENT,
        "agent_id": AGENT,
        "subagent_status": status,
    }


def test_remote_inventory_applies_the_exact_status_filter_umrs_ignores(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    owner = _OwnerClient()
    owner.listing = [
        _listed_child("child-run", "running"),
        _listed_child("child-done", "completed"),
    ]
    server = _reader(store, owner)

    listed = server.list_sessions({"session_kind": "subagent", "subagent_status": "completed"})

    assert [row["id"] for row in listed["sessions"]] == ["child-done"]
    assert {key: listed["sessions"][0][key] for key in ("execution_kind", "ended_at")} == {
        "execution_kind": "",
        "ended_at": "",
    }
    everything = server.list_sessions({"session_kind": "subagent"})
    assert sorted(row["id"] for row in everything["sessions"]) == ["child-done", "child-run"]


def test_remote_inspection_is_never_resumable(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    owner = _OwnerClient(store.get_session_record(CHILD))
    server = _reader(CompanionSessionStore(db_path=tmp_path / "empty.db"), owner)

    remote = _inspect(server, remote=True)

    assert (remote["source"], remote["read_only"], remote["resumable"]) == ("remote", True, False)


class _JournalDetailClient:
    """Ordinary journal detail route: UMRS still serves a bound child's snapshot."""

    def __init__(self, metadata: Any) -> None:
        self.payload = {"id": CHILD, "name": "remote child", "messages": [], "metadata": metadata}

    def get(self, url: str, **_kwargs: Any) -> dict[str, Any]:
        assert url.endswith(f"/companion/sessions/{CHILD}")
        return {"session_id": CHILD, "name": "remote child", "payload": json.dumps(self.payload)}


@pytest.mark.parametrize("encode", [False, True], ids=["object", "json-text"])
def test_ordinary_resume_never_pulls_a_remote_child_into_the_local_store(
    tmp_path, encode: bool
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    metadata = json.dumps(_metadata()) if encode else _metadata()
    server = _reader(store, _JournalDetailClient(metadata))

    with pytest.raises(ValueError, match="read-only; use inspect_subagent"):
        server.load_session({"session_id": CHILD})

    assert store.pull_session(_JournalDetailClient(metadata), CHILD) == "subagent"
    assert store.get_session_record(CHILD) is None


class _RecorderRemote:
    def __init__(self) -> None:
        self.records: list[dict[str, Any]] = []
        self.snapshot_attempts: list[dict[str, Any]] = []
        self.events: list[dict[str, Any]] = []
        self.error: Exception | None = None
        self.terminal_snapshot_failures = 0

    def put_snapshot(self, record: dict[str, Any]) -> None:
        self.snapshot_attempts.append(json.loads(json.dumps(record)))
        if self.error is not None:
            raise self.error
        terminal = record["metadata"].get("subagent_status") in {
            "completed",
            "cancelled",
            "failed",
        }
        terminal_event = bool(self.events) and self.events[-1]["event_type"] in {
            "session_end",
            "error",
        }
        if self.terminal_snapshot_failures > 0 and terminal and terminal_event:
            self.terminal_snapshot_failures -= 1
            raise VenueRailError(0, "transient terminal snapshot failure")
        self.records.append(json.loads(json.dumps(record)))

    def append_event(self, _child: str, event: dict[str, Any]) -> None:
        if self.error is not None:
            raise self.error
        self.events.append(json.loads(json.dumps(event)))


def _begin(recorder: SubagentSessionRecorder, *, agent_id: str = AGENT) -> Any:
    return recorder.begin(
        agent_id=agent_id,
        task="actual remote child task",
        system_prompt="actual remote child prompt",
        model="child-model",
        execution_kind="async",
        tools=[{"name": "file_read"}],
    )


def _event_types(events: list[dict[str, Any]]) -> list[str]:
    return [event["event_type"] for event in events]


def _finish_or_cancel(execution: Any, terminal: str) -> tuple[str, str]:
    if terminal == "finish":
        execution.complete("finished")
        return "completed", "session_end"
    execution.fail(TurnCancelledError("cancelled by owner"))
    return "cancelled", "error"


def _assert_recovered_terminal_snapshot(
    record: dict[str, Any], remote: _RecorderRemote, status: str
) -> None:
    assert record["metadata"]["subagent_status"] == status
    assert record["metadata"].get("remote_degraded", False) is False
    assert record["metadata"].get("remote_sync_error", "") == ""
    assert remote.records[-1] == record
    assert remote.records[-1]["metadata"]["subagent_revision"] == 3


def _assert_cancelled_remote_record(remote: _RecorderRemote) -> None:
    assert remote.records[0]["metadata"]["subagent_revision"] == 1
    assert remote.records[-1]["metadata"]["subagent_status"] == "cancelled"
    assert remote.records[-1]["metadata"]["parent_session_id"] == ROOT
    assert remote.records[-1]["metadata"]["agent_id"] == AGENT


def _assert_remote_event_history(remote: _RecorderRemote, child_id: str) -> None:
    assert [row["event_type"] for row in remote.events] == ["session_start", "tool_result", "error"]
    assert remote.events[-1]["data"]["status"] == "cancelled"
    assert all(row["session_id"] == child_id for row in remote.events)
    assert all(row["id"] > 0 for row in remote.events)


def test_recorder_mirrors_actual_child_snapshot_events_and_cancellation(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")

    execution = _begin(recorder)
    execution._record_event(
        type(
            "Event",
            (),
            {
                "event_type": "tool_result",
                "message": "actual result",
                "data": {"name": "file_read", "result": "actual output", "status": "success"},
            },
        )()
    )
    execution.fail(TurnCancelledError("cancelled by owner"))

    _assert_cancelled_remote_record(remote)
    _assert_remote_event_history(remote, execution.child_session_id)


@pytest.mark.parametrize("terminal", ["finish", "cancel"])
def test_terminal_snapshot_recovers_after_a_transient_remote_failure(
    tmp_path, terminal: str
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")
    execution = _begin(recorder)
    remote.terminal_snapshot_failures = 1

    status, terminal_event = _finish_or_cancel(execution, terminal)

    record = store.get_session_record(execution.child_session_id)
    assert record is not None
    _assert_recovered_terminal_snapshot(record, remote, status)
    assert remote.snapshot_attempts[-1]["metadata"]["subagent_revision"] == 3
    assert len(remote.records) == 3
    assert len(remote.snapshot_attempts) == 4
    assert _event_types(remote.events) == ["session_start", terminal_event]
    assert _event_types(EventLog(str(store.db_path)).query(execution.child_session_id)) == [
        "session_start",
        terminal_event,
    ]


def test_persistent_terminal_snapshot_failure_leaves_degraded_local_terminal_state(
    tmp_path,
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")
    execution = _begin(recorder)
    remote.terminal_snapshot_failures = 2

    execution.complete("finished")

    record = store.get_session_record(execution.child_session_id)
    assert record["metadata"]["subagent_status"] == "completed"
    assert record["metadata"]["remote_degraded"] is True
    assert "transient terminal snapshot failure" in record["metadata"]["remote_sync_error"]
    assert remote.records[-1]["metadata"]["subagent_status"] == "completed"
    assert remote.records[-1]["metadata"]["subagent_revision"] == 2
    assert _event_types(remote.events) == ["session_start", "session_end"]
    assert _event_types(recorder.event_log.query(execution.child_session_id)) == [
        "session_start",
        "session_end",
    ]


def test_recorder_remote_begin_outage_is_named_and_marks_only_the_local_child_failed(
    tmp_path,
) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    remote.error = VenueRailError(0, "rail unreachable: ConnectError")
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")
    parent_save = MagicMock(side_effect=AssertionError("child outage wrote the parent snapshot"))
    store.save = parent_save

    with pytest.raises(VenueRailError, match="rail unreachable"):
        _begin(recorder)

    (row,) = store.list_sessions(session_kind="subagent")
    assert row["subagent_status"] == "failed"
    record = store.get_session_record(row["id"])
    assert "rail unreachable" in record["metadata"]["terminal_error"]
    parent_save.assert_not_called()


def test_nested_remote_recording_keeps_immediate_parent_lineage(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")
    child = _begin(recorder)
    nested = _begin(recorder.nested(child), agent_id="agent-nested")

    assert nested.recorder.parent_session_id == child.child_session_id
    assert remote.records[-1]["metadata"]["parent_session_id"] == child.child_session_id
    assert remote.records[-1]["metadata"]["parent_agent_id"] == AGENT
    assert remote.records[-1]["metadata"]["agent_id"] == "agent-nested"


def test_nested_remote_cancellation_preserves_immediate_parent_lineage(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    remote = _RecorderRemote()
    recorder = SubagentSessionRecorder(store, ROOT, PARENT_AGENT, remote=remote, venue="frontend")
    child = _begin(recorder)
    nested = _begin(recorder.nested(child), agent_id="agent-nested")

    nested.fail(TurnCancelledError())

    terminal = remote.events[-1]
    assert terminal["event_type"] == "error"
    assert terminal["session_id"] == nested.child_session_id
    assert terminal["data"]["status"] == "cancelled"
    assert terminal["data"]["child_session_id"] == nested.child_session_id
    assert terminal["data"]["parent_session_id"] == child.child_session_id
    assert terminal["data"]["parent_session_id"] != ROOT
    assert remote.records[-1]["metadata"]["parent_session_id"] == child.child_session_id


def test_lease_adapter_rechecks_child_lineage_receipts(tmp_path) -> None:
    module = importlib.import_module("r4.companion.subagent_remote")
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    rail = MagicMock()
    rail.put_subagent_snapshot.return_value = {
        "session_id": "some-other-child",
        "parent_session_id": ROOT,
        "agent_id": AGENT,
    }
    adapter = module.VenueSubagentRemote(rail)

    with pytest.raises(VenueRailError, match="identity receipt"):
        adapter.put_snapshot(record)
    rail.put_subagent_snapshot.assert_called_once()
    assert "token" not in rail.put_subagent_snapshot.call_args.args


def _assert_child_paths(seen: list[httpx.Request]) -> None:
    assert seen[0].method == "PUT"
    assert seen[0].url.path == f"/umrs/companion/sessions/{ROOT}/rail/subagents/{CHILD}/snapshot"
    assert seen[1].method == "POST"
    assert seen[1].url.path == f"/umrs/companion/sessions/{ROOT}/rail/subagents/{CHILD}/events"


def _assert_lease_only_requests(seen: list[httpx.Request]) -> None:
    assert all(request.headers["Authorization"] == "Bearer lease-token" for request in seen)
    assert all("x-user-id" not in request.headers for request in seen)
    assert json.loads(seen[1].content)["source_event_id"] == 4


def test_rail_client_child_paths_are_parent_anchored_and_lease_only() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"session_id": CHILD, "applied": True})

    rail = VenueRailClient(
        "http://egress:8081", ROOT, "lease-token", transport=httpx.MockTransport(handler)
    )
    record = {"id": CHILD, "metadata": _metadata()}
    rail.put_subagent_snapshot(CHILD, payload=json.dumps(record))
    rail.append_subagent_event(CHILD, source_event_id=4, event=_event(4))

    _assert_child_paths(seen)
    _assert_lease_only_requests(seen)


def test_remote_event_strings_are_redacted_and_bounded_again_at_bridge_boundary(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    owner = _OwnerClient(store.get_session_record(CHILD))
    owner.events = [
        _event(
            1,
            message="m" * 9000,
        )
    ]
    owner.events[0]["data"]["result"] = "r" * 9000
    owner.events[0]["data"]["nested"] = ["Bearer abcdefghijklmnopqrstuvwxyz"]
    server = _reader(CompanionSessionStore(db_path=tmp_path / "empty.db"), owner)

    result = _inspect(server, remote=True)

    assert len(result["events"][0]["message"]) < 8100
    assert "[+1000 chars]" in result["events"][0]["message"]
    assert len(result["events"][0]["data"]["result"]) < 8100
    assert "Bearer abcdefghijklmnopqrstuvwxyz" not in str(result)
    assert result["event_payloads_may_be_abridged"] is True


def test_remote_replay_uses_the_local_cursor_validation_and_page_cap(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    owner = _OwnerClient(store.get_session_record(CHILD))
    server = _reader(CompanionSessionStore(db_path=tmp_path / "empty.db"), owner)

    smallest = _inspect(server, remote=True, limit=0)
    largest = _inspect(server, remote=True, limit=10_000)
    with pytest.raises(ValueError, match="after_id"):
        _inspect(server, remote=True, after_id=-1)

    assert smallest["limit"] == 1
    assert largest["limit"] == 200


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("next_after_id", True),
        ("next_after_id", "2"),
        ("next_after_id", None),
        ("next_after_id", -1),
        ("has_more", 0),
        ("has_more", "false"),
        ("has_more", None),
        ("total_events", False),
        ("total_events", "3"),
        ("total_events", None),
        ("total_events", -1),
        ("limit", True),
        ("limit", "100"),
        ("limit", None),
        ("limit", 0),
        ("limit", 201),
        ("limit", -1),
    ],
)
def test_remote_rejects_malformed_event_page_window(tmp_path, field: str, value: Any) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    page = {
        "events": [],
        "next_after_id": 0,
        "has_more": False,
        "total_events": 0,
        "limit": 100,
        field: value,
    }
    server = _reader(
        CompanionSessionStore(db_path=tmp_path / "empty.db"), _page_owner(record, page)
    )

    with pytest.raises(ValueError, match="invalid event page"):
        _inspect(server, remote=True)


def test_remote_event_page_absent_fields_keep_defaults(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    server = _reader(
        CompanionSessionStore(db_path=tmp_path / "empty.db"),
        _page_owner(record, {"events": []}),
    )

    result = _inspect(server, remote=True)

    assert result["events"] == []
    assert result["next_after_id"] == 0
    assert result["has_more"] is False
    assert result["total_events"] == 0
    assert result["limit"] == 100
    assert rpc_schema.validate_result("inspect_subagent", result) == []


def _inspect_remote_page(tmp_path, page: dict[str, Any], *, after_id: int = 0) -> dict[str, Any]:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    server = _reader(
        CompanionSessionStore(db_path=tmp_path / "empty.db"), _page_owner(record, page)
    )
    return _inspect(server, remote=True, after_id=after_id)


def _event_page(event_ids: tuple[Any, ...], next_after_id: int = 1) -> dict[str, Any]:
    events = [_event(event_id) for event_id in event_ids]
    return {
        "events": events,
        "next_after_id": next_after_id,
        "has_more": False,
        "total_events": len(events),
        "limit": 100,
    }


def test_remote_projection_preserves_caller_event_page_across_reads(tmp_path) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    page = _event_page((1, 2), next_after_id=2)
    original = _event_page((1, 2), next_after_id=2)

    first = _inspection_result(record, record["metadata"], page, source="remote")
    second = _inspection_result(record, record["metadata"], page, source="remote")

    assert page == original
    assert [row["id"] for row in first["events"]] == [1, 2]
    assert [row["id"] for row in second["events"]] == [1, 2]


@pytest.mark.parametrize(
    "event_ids",
    [(1, 1), (2, 1), (0,), (-1,), ("1",), (1.0,), (True,), (None,)],
    ids=[
        "duplicate",
        "decreasing",
        "zero",
        "negative",
        "string",
        "float",
        "boolean",
        "missing",
    ],
)
def test_remote_event_page_rejects_invalid_event_ids(tmp_path, event_ids: tuple[Any, ...]) -> None:
    with pytest.raises(
        ValueError, match="event IDs must be positive integers and strictly increase"
    ):
        _inspect_remote_page(tmp_path, _event_page(event_ids))


def test_remote_event_page_rejects_event_at_request_cursor(tmp_path) -> None:
    with pytest.raises(
        ValueError, match="event IDs must be positive integers and strictly increase"
    ):
        _inspect_remote_page(tmp_path, _event_page((2,), next_after_id=2), after_id=2)


@pytest.mark.parametrize("next_after_id", [1, 3])
def test_remote_event_page_rejects_cursor_that_does_not_match_last_event(
    tmp_path, next_after_id: int
) -> None:
    with pytest.raises(ValueError, match="next_after_id must equal the last event ID"):
        _inspect_remote_page(tmp_path, _event_page((1, 2), next_after_id=next_after_id))


def test_remote_event_page_rejects_empty_cursor_rewind(tmp_path) -> None:
    with pytest.raises(ValueError, match="next_after_id cannot move backwards"):
        _inspect_remote_page(tmp_path, _event_page((), next_after_id=2), after_id=3)


@pytest.mark.parametrize("next_after_id", [3, 4])
def test_remote_event_page_accepts_empty_cursor_at_or_after_request(
    tmp_path, next_after_id: int
) -> None:
    result = _inspect_remote_page(
        tmp_path, _event_page((), next_after_id=next_after_id), after_id=3
    )

    assert result["events"] == []
    assert result["next_after_id"] == next_after_id


@pytest.mark.parametrize(
    "page",
    [
        {"events": [], "next_after_id": 0, "has_more": False, "total_events": 0, "limit": 1},
        {"events": [], "next_after_id": 3, "has_more": False, "total_events": 3, "limit": 200},
    ],
)
def test_remote_event_page_accepts_boundary_counters(tmp_path, page: dict[str, Any]) -> None:
    store = CompanionSessionStore(db_path=tmp_path / "children.db")
    _seed(store)
    record = store.get_session_record(CHILD)
    server = _reader(
        CompanionSessionStore(db_path=tmp_path / "empty.db"), _page_owner(record, page)
    )

    result = _inspect(server, remote=True)

    assert {key: result[key] for key in page} == page
    assert rpc_schema.validate_result("inspect_subagent", result) == []
