"""Pre-6b contract smoke: workflow.list RPC and slash parity through the bridge."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

from r4.companion.permissions import PermissionManager
from r4.companion.session_models import SessionMessage, UsageSummary
from r4.companion.skills import SkillRegistry
from r4.companion.ui.bridge_server import CompanionBridgeServer
from r4.errors import APIError, R4Error


class FakeStore:
    def __init__(self, session):
        self.session = session
        self.saved = []

    def create_session(self, client, name=None, *, model=None):
        self.session.client = client
        if model:
            self.session.agent.model = model
        return self.session

    def load(self, session_id, client):
        if session_id != self.session.session_id:
            return None
        self.session.client = client
        return self.session

    def save(self, session):
        self.saved.append(session.session_id)

    def list_sessions(self, limit=50):
        return [
            {
                "id": self.session.session_id,
                "name": self.session.name,
                "created_at": self.session.created_at,
                "updated_at": self.session.updated_at,
                "model": self.session.agent.model,
            }
        ][:limit]


def _fake_session() -> SimpleNamespace:
    client = SimpleNamespace(
        config=SimpleNamespace(
            profile="research",
            gateway_url="http://gateway.test",
            project_id="demo",
            model="config-model",
            endpoint_url=None,
            endpoint_provider=None,
        ),
        readiness=MagicMock(return_value={"ready": True}),
        list_endpoints=MagicMock(
            return_value={
                "endpoints": [
                    {
                        "instance_id": "ep-test",
                        "status": "ready",
                        "model": "test-model",
                    }
                ]
            }
        ),
    )
    messages: list[SessionMessage] = []

    def send(text: str, **_kwargs: Any) -> str:
        messages.append(SessionMessage(role="user", content=text))
        messages.append(SessionMessage(role="assistant", content="answer"))
        return "answer"

    return SimpleNamespace(
        session_id="session-1",
        name="Demo",
        client=client,
        created_at="2026-01-01T00:00:00",
        updated_at="2026-01-01T00:00:00",
        agent=SimpleNamespace(model="test-model"),
        messages=messages,
        skills=SkillRegistry(),
        permissions=PermissionManager(),
        context=SimpleNamespace(_memory={}),
        usage_summary=UsageSummary(),
        active_endpoints=[],
        metadata={},
        _harness=None,
        send=send,
        request_turn_cancel=MagicMock(),
        usage_report=MagicMock(return_value={"total_tokens": 0}),
        export_markdown=MagicMock(return_value="# Demo"),
    )


def _workflow_records() -> list[SimpleNamespace]:
    return [
        SimpleNamespace(
            workflow_id="wf-alpha",
            name="alpha",
            description="Alpha workflow",
            tags=["demo"],
        ),
        SimpleNamespace(
            workflow_id=None,
            name="beta",
            description="Beta workflow",
            tags=[],
        ),
    ]


def _bridge_with_workflows() -> CompanionBridgeServer:
    session = _fake_session()
    workflow_client = MagicMock()
    workflow_client.list_workflows.return_value = _workflow_records()
    status = SimpleNamespace(
        execution_id="exec-42",
        workflow_name="alpha",
        workflow_id="wf-alpha",
        status="running",
        progress="50%",
        error=None,
    )
    workflow_client.status.return_value = status
    workflow_client.status_with_detail.return_value = (status, {})
    workflow_client.trigger.return_value = SimpleNamespace(
        execution_id="exec-99",
        workflow_name="alpha",
        workflow_id="wf-alpha",
        status="queued",
        artifacts=["out/result.json"],
        outputs={"score": 0.9},
        error=None,
    )
    workflow_client.cancel.return_value = SimpleNamespace(
        execution_id="exec-42",
        workflow_name="alpha",
        workflow_id="wf-alpha",
        status="cancelled",
        progress=None,
        error=None,
    )
    workflow_client.definition_package.return_value = {
        "workflow_name": "alpha",
        "steps": [{"name": "seg", "depends_on": []}],
        "resources": {"gpu_count": 1},
        "files": [
            {
                "path": "steps/seg.py",
                "bytes": 8,
                "lines": 1,
                "content": "x = 1\n",
                "truncated": False,
            }
        ],
        "files_truncated": False,
    }
    workflow_client.get_results.return_value = SimpleNamespace(
        execution_id="exec-42",
        workflow_name="alpha",
        workflow_id="wf-alpha",
        status="completed",
        artifacts=["out/result.json"],
        outputs={"score": 0.9},
        error=None,
    )
    workflow_client.complete_result_manifest.side_effect = lambda _execution_id, manifest: manifest
    session.client.workflows = workflow_client
    bridge = CompanionBridgeServer(client=session.client, store=FakeStore(session))
    bridge.initialize({})
    return bridge


def _workflow_names_from_rpc(result: dict) -> set[str]:
    return {item["workflow_name"] for item in result["workflows"]}


def _workflow_names_from_slash_output(output: list[dict]) -> set[str]:
    names: set[str] = set()
    for line in output:
        text = str(line.get("text", "")).strip()
        if not text or text.startswith("("):
            continue
        parts = text.split()
        if parts:
            names.add(parts[0])
    return names


def test_workflow_list_rpc_returns_catalog() -> None:
    bridge = _bridge_with_workflows()

    response = bridge.handle_request({"id": 1, "method": "workflow.list", "params": {}})

    assert response["ok"] is True
    result = response["result"]
    assert result["count"] == 2
    assert _workflow_names_from_rpc(result) == {"alpha", "beta"}
    assert result["workflows"][0]["tags"] == ["demo"]


def test_workflow_list_rpc_matches_slash_list() -> None:
    bridge = _bridge_with_workflows()

    rpc_response = bridge.handle_request({"id": 1, "method": "workflow.list", "params": {}})
    slash_result = bridge.dispatch_slash_command({"command": "/workflow list"})

    assert slash_result["handled"] is True
    rpc_names = _workflow_names_from_rpc(rpc_response["result"])
    slash_names = _workflow_names_from_slash_output(slash_result["output"])
    assert rpc_names == slash_names


def test_workflow_status_slash_round_trip() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows

    result = bridge.dispatch_slash_command({"command": "/workflow status exec-42"})

    assert result["handled"] is True
    text = "\n".join(line["text"] for line in result["output"])
    assert "exec-42" in text
    assert "running" in text
    workflow_client.status.assert_called_once_with("exec-42")


def test_list_slash_commands_includes_workflow_subcommands() -> None:
    bridge = _bridge_with_workflows()

    result = bridge.list_slash_commands({})
    workflow_cmd = next(c for c in result["commands"] if c["name"] == "workflow")

    assert set(workflow_cmd["subcommands"]) == {
        "list",
        "trigger",
        "upload",
        "delete",
        "status",
        "cancel",
    }


def test_workflow_status_rpc_matches_slash() -> None:
    bridge = _bridge_with_workflows()

    rpc_response = bridge.handle_request(
        {"id": 2, "method": "workflow.status", "params": {"execution_id": "exec-42"}},
    )
    slash_result = bridge.dispatch_slash_command({"command": "/workflow status exec-42"})

    assert rpc_response["ok"] is True
    assert rpc_response["result"]["execution_id"] == "exec-42"
    assert rpc_response["result"]["status"] == "running"
    assert slash_result["handled"] is True
    slash_text = "\n".join(line["text"] for line in slash_result["output"])
    assert "exec-42" in slash_text
    assert "running" in slash_text


def test_workflow_status_preserves_chunk_rows() -> None:
    """The RPC keeps the child rows returned with a chunked parent."""
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    chunks = [
        {
            "index": 0,
            "execution_id": "exec-42-0",
            "durable_job_id": "job-42-0",
            "status": "succeeded",
            "items": 2,
            "input_manifest_digest": "sha256:" + "0" * 64,
        },
        {
            "index": 1,
            "execution_id": "exec-42-1",
            "durable_job_id": "job-42-1",
            "status": "running",
            "items": 1,
            "input_manifest_digest": None,
        },
    ]
    workflow_client.status_with_detail.return_value = (
        workflow_client.status.return_value,
        {"chunks": chunks},
    )

    response = bridge.handle_request(
        {"id": 11, "method": "workflow.status", "params": {"execution_id": "exec-42"}}
    )

    assert response["ok"] is True
    assert response["result"]["chunks"] == chunks
    workflow_client.status_with_detail.assert_called_once_with("exec-42")
    workflow_client.status.assert_not_called()
    workflow_client.get_execution_detail.assert_not_called()


def _assert_detail_chunk_schema(repo: Path) -> None:
    contract_dir = repo / "contracts" / "bridge" / "v1"
    detail_schema = json.loads((contract_dir / "workflow.detail.schema.json").read_text())
    status_schema = json.loads((contract_dir / "workflow.status.schema.json").read_text())
    detail_record = detail_schema["$defs"]["WorkflowExecutionRecord"]
    status_result = status_schema["$defs"]["WorkflowStatusResult"]
    assert detail_record["properties"]["chunks"] == status_result["properties"]["chunks"]
    assert detail_schema["$defs"]["WorkflowChunk"] == status_schema["$defs"]["WorkflowChunk"]
    assert "chunks" not in detail_record["required"]

    generated = (repo / "packages/r4-tui-v3/src/bridge/rpc-types.gen.ts").read_text()
    generated_record = generated.split("export type WorkflowExecutionRecord = {", 1)[1]
    generated_record = generated_record.split("\n};", 1)[0]
    assert "chunks?: WorkflowChunk[];" in generated_record


def _assert_console_chunk_wiring(repo: Path) -> None:
    store = (repo / "packages/r4-tui-v3/src/stores/umrs-workflow.ts").read_text()
    assert all(
        fragment in store
        for fragment in (
            'import type { WorkflowChunk } from "../bridge/rpc-types.gen";',
            "chunks?: WorkflowChunk[];",
            "const previous = umrsWorkflowStore.activeExecutions[execution.execution_id];",
            "{ ...execution, _stale: undefined }",
        )
    )

    overlay = (repo / "packages/r4-tui-v3/src/components/workflow-exec-overlay.tsx").read_text()
    assert all(
        fragment in overlay
        for fragment in (
            "execution()?.chunks ?? []",
            "slice(0, MAX_CHUNK_ROWS)",
            "<Show when={chunks().length > 0}>",
            "chunks (child runs)",
        )
    )
    assert all(
        field in overlay
        for field in ("chunk.index", "chunk.execution_id", "chunk.status", "chunk.items")
    )


def test_workflow_detail_chunks_reach_execution_overlay_contract() -> None:
    """Detail chunks keep their wire shape through the generated Console path."""
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    chunks = [
        {
            "index": 3,
            "execution_id": "exec-42-child-3",
            "durable_job_id": "job-42-child-3",
            "status": "running",
            "items": 7,
            "input_manifest_digest": None,
        }
    ]
    workflow_client.get_execution_detail.return_value = {
        "execution_id": "exec-42",
        "status": "running",
        "chunks": chunks,
    }

    response = bridge.handle_request(
        {"id": 12, "method": "workflow.detail", "params": {"execution_id": "exec-42"}}
    )

    assert response["ok"] is True
    assert response["result"]["execution"]["chunks"] == chunks
    workflow_client.get_execution_detail.assert_called_once_with("exec-42")

    repo = Path(__file__).resolve().parents[2]
    _assert_detail_chunk_schema(repo)
    _assert_console_chunk_wiring(repo)


def test_workflow_run_rpc_triggers_workflow() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows

    response = bridge.handle_request(
        {
            "id": 3,
            "method": "workflow.run",
            "params": {"workflow_name": "alpha", "parameters": {"k": "v"}},
        },
    )

    assert response["ok"] is True
    assert response["result"]["execution_id"] == "exec-99"
    assert response["result"]["status"] == "queued"
    workflow_client.trigger.assert_called_once_with(
        "alpha",
        parameters={"k": "v"},
        input_files=None,
        project_id=None,
        wait=False,
        version=None,
    )


def test_workflow_package_rpc_passes_definition_through() -> None:
    """2026-10-01: the work-pane definition card rides one RPC."""
    bridge = _bridge_with_workflows()
    response = bridge.handle_request(
        {"id": 9, "method": "workflow.package", "params": {"workflow_name": "alpha"}},
    )
    assert response["ok"] is True
    result = response["result"]
    assert result["workflow_name"] == "alpha"
    assert result["steps"][0]["name"] == "seg"
    assert result["resources"] == {"gpu_count": 1}
    assert result["files"][0]["content"] == "x = 1\n"


def test_workflow_package_rpc_requires_a_name() -> None:
    bridge = _bridge_with_workflows()
    response = bridge.handle_request(
        {"id": 10, "method": "workflow.package", "params": {"workflow_name": ""}},
    )
    assert response["ok"] is False
    assert "workflow_name is required" in response["error"]["message"]


def test_workflow_cancel_rpc_returns_ok() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows

    response = bridge.handle_request(
        {"id": 4, "method": "workflow.cancel", "params": {"execution_id": "exec-42"}},
    )

    assert response["ok"] is True
    assert response["result"]["ok"] is True
    assert response["result"]["status"] == "cancelled"
    workflow_client.cancel.assert_called_once_with("exec-42")


def test_workflow_results_rpc_returns_payload() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows

    response = bridge.handle_request(
        {"id": 5, "method": "workflow.results", "params": {"execution_id": "exec-42"}},
    )

    assert response["ok"] is True
    assert response["result"]["status"] == "completed"
    assert response["result"]["artifacts"] == ["out/result.json"]
    workflow_client.get_results.assert_called_once_with("exec-42")


def test_workflow_results_rpc_returns_native_manifest() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/exec-42/result.csv",
                "media_type": "text/csv",
            }
        ],
        "checksums": {"runs/exec-42/result.csv": "sha256:abc123"},
        "verification": {"status": "verified", "checked": True},
    }
    workflow_client.get_result_manifest.return_value = manifest

    response = bridge.handle_request(
        {
            "id": 6,
            "method": "workflow.results",
            "params": {"execution_id": "exec-42", "native": True},
        },
    )

    assert response["ok"] is True
    assert response["result"] == manifest
    workflow_client.get_result_manifest.assert_called_once_with("exec-42")
    workflow_client.download_result_outputs.assert_not_called()
    workflow_client.get_results.assert_not_called()


def test_workflow_results_native_downloads_to_destination(tmp_path) -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [
            {"bucket": "project-output", "key": "native/results/a.csv"},
            {"bucket": "project-output", "key": "native/results/nested/b.csv"},
        ],
    }
    workflow_client.get_result_manifest.return_value = manifest
    destination = tmp_path / "downloads"
    downloaded = [
        destination / "native/results/a.csv",
        destination / "native/results/nested/b.csv",
    ]
    workflow_client.download_result_outputs.return_value = downloaded

    response = bridge.handle_request(
        {
            "id": 9,
            "method": "workflow.results",
            "params": {
                "execution_id": "exec-42",
                "native": True,
                "destination": str(destination),
            },
        },
    )

    assert response == {
        "id": 9,
        "ok": True,
        "result": {
            **manifest,
            "downloaded_files": [str(path) for path in downloaded],
        },
    }
    workflow_client.get_result_manifest.assert_called_once_with("exec-42")
    workflow_client.download_result_outputs.assert_called_once_with(
        "exec-42", destination, manifest=manifest
    )
    assert workflow_client.download_result_outputs.call_args.kwargs["manifest"] is manifest
    workflow_client.get_results.assert_not_called()


def test_workflow_results_native_reads_every_manifest_page(tmp_path) -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [{"bucket": "project-output", "key": "native/first.csv"}],
        "next_cursor": "page-2",
    }
    complete_manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [
            {"bucket": "project-output", "key": "native/first.csv"},
            {"bucket": "project-output", "key": "native/second.csv"},
        ],
        "next_cursor": None,
    }
    workflow_client.get_result_manifest.return_value = first_page
    workflow_client.complete_result_manifest.side_effect = None
    workflow_client.complete_result_manifest.return_value = complete_manifest
    destination = tmp_path / "downloads"
    downloaded = [destination / "native/first.csv", destination / "native/second.csv"]
    workflow_client.download_result_outputs.return_value = downloaded

    response = bridge.handle_request(
        {
            "id": 11,
            "method": "workflow.results",
            "params": {
                "execution_id": "exec-42",
                "native": True,
                "destination": str(destination),
            },
        },
    )

    assert response["ok"] is True
    assert response["result"]["outputs"] == complete_manifest["outputs"]
    assert response["result"]["next_cursor"] is None
    assert response["result"]["downloaded_files"] == [str(path) for path in downloaded]
    workflow_client.complete_result_manifest.assert_called_once_with("exec-42", first_page)
    workflow_client.download_result_outputs.assert_called_once_with(
        "exec-42", destination, manifest=complete_manifest
    )
    workflow_client.get_results.assert_not_called()


def test_workflow_results_native_falls_back_when_manifest_route_is_absent() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    workflow_client.get_result_manifest.side_effect = APIError(
        "manifest route not found", status_code=404
    )

    response = bridge.handle_request(
        {
            "id": 7,
            "method": "workflow.results",
            "params": {"execution_id": "exec-42", "native": True},
        },
    )

    assert response["ok"] is True
    assert response["result"] == {
        "execution_id": "exec-42",
        "workflow_name": "alpha",
        "status": "completed",
        "artifacts": ["out/result.json"],
        "outputs": {"score": 0.9},
        "error": None,
        "workflow_version": "",
        "source_sha256": "",
    }
    assert "result_manifest" not in response["result"]
    workflow_client.get_result_manifest.assert_called_once_with("exec-42")
    workflow_client.get_results.assert_called_once_with("exec-42")


def test_workflow_results_native_falls_back_for_unknown_route() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    workflow_client.get_result_manifest.side_effect = R4Error(
        "Unknown gateway route: /gw/workflows/executions/exec-42/result-manifest"
    )

    response = bridge.handle_request(
        {
            "id": 11,
            "method": "workflow.results",
            "params": {"execution_id": "exec-42", "native": True},
        },
    )

    assert response["ok"] is True
    assert response["result"] == {
        "execution_id": "exec-42",
        "workflow_name": "alpha",
        "status": "completed",
        "artifacts": ["out/result.json"],
        "outputs": {"score": 0.9},
        "error": None,
        "workflow_version": "",
        "source_sha256": "",
    }
    assert "result_manifest" not in response["result"]
    workflow_client.get_result_manifest.assert_called_once_with("exec-42")
    workflow_client.get_results.assert_called_once_with("exec-42")


def test_workflow_results_native_preserves_non_404_manifest_errors() -> None:
    bridge = _bridge_with_workflows()
    workflow_client = bridge.session.client.workflows
    workflow_client.get_result_manifest.side_effect = APIError(
        "manifest service unavailable", status_code=503
    )

    response = bridge.handle_request(
        {
            "id": 8,
            "method": "workflow.results",
            "params": {"execution_id": "exec-42", "native": True},
        },
    )

    assert response["ok"] is False
    assert response["error"]["type"] == "APIError"
    workflow_client.get_result_manifest.assert_called_once_with("exec-42")
    workflow_client.get_results.assert_not_called()


def _cancel_result(cancel_state: Any = "absent") -> dict[str, Any]:
    bridge = _bridge_with_workflows()
    if cancel_state != "absent":
        bridge.session.client.workflows.cancel.return_value.cancel_state = cancel_state
    request = {"id": 4, "method": "workflow.cancel", "params": {"execution_id": "exec-42"}}
    return bridge.handle_request(request)["result"]


def test_workflow_cancel_rpc_passes_the_cancel_state_through() -> None:
    """ADR-139 D-5: the console gets the state as the server sent it, so it
    need not show a request as the end."""
    states = ["cancel_requested", "cancel_acknowledged", "cancelled"]
    assert [_cancel_result(s).get("cancel_state") for s in states] == states


def test_workflow_cancel_rpc_names_no_state_the_server_did_not_send() -> None:
    """An older server (no field) and an ended run (null) add no key."""
    results = [_cancel_result(), _cancel_result(None)]
    assert [("cancel_state" in r, r["status"], r["ok"]) for r in results] == [
        (False, "cancelled", True),
        (False, "cancelled", True),
    ]


def _refused_run(error: Exception) -> dict[str, Any]:
    bridge = _bridge_with_workflows()
    bridge.session.client.workflows.trigger.side_effect = error
    request = {"id": 3, "method": "workflow.run", "params": {"workflow_name": "alpha"}}
    return bridge.handle_request(request)["error"]


def test_workflow_run_rpc_refused_for_want_of_a_plan_keeps_the_code_and_next_step() -> None:
    """ADR-139: the console branches on the typed code and shows the plan
    commands, not a bare failure."""
    from r4._cli.workflow import _VERSION_ERROR_HINTS

    text = "This project starts a workflow only from a plan."
    error = _refused_run(R4Error(text, {"code": "workflows.plan_required"}))
    assert (error["message"], error.get("data"), error.get("hint")) == (
        text,
        {"code": "workflows.plan_required"},
        _VERSION_ERROR_HINTS["workflows.plan_required"],
    )


def test_workflow_run_rpc_failing_another_way_is_reported_as_before() -> None:
    error = _refused_run(R4Error("boom", {"code": "workflows.version_not_found"}))
    assert error == {"type": "R4Error", "message": "boom"}


def test_workflow_cancel_schema_types_the_cancel_state_as_optional() -> None:
    from r4.companion.ui import rpc_schema

    ack = rpc_schema.result_schema("workflow.cancel")["$defs"]["WorkflowCancelAck"]
    gate = rpc_schema.result_schema("workflow.approve_gate")["$defs"]["WorkflowStatusAck"]
    assert (
        ack["properties"].get("cancel_state"),
        "cancel_state" in ack["required"],
        "cancel_state" in gate["properties"],
    ) == ({"type": "string"}, False, False)
