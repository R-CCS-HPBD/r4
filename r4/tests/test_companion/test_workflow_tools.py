"""Unit tests for Companion workflow_* tool executors."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from r4_contracts.workflows import (
    WorkflowCatalogItem,
    WorkflowResult,
    WorkflowStatus,
    WorkflowUploadResult,
)

from r4.companion.workflow_tools import build_workflow_tools
from r4.errors import APIError, R4Error


def _executors(client) -> dict[str, object]:
    return {tool["name"]: tool["execute"] for tool in build_workflow_tools(client)}


@pytest.fixture
def mock_client():
    client = MagicMock()
    client.config = SimpleNamespace(project_id="project-alpha")
    client.workflows.complete_result_manifest.side_effect = lambda _execution_id, manifest: manifest
    client.workflows.list_workflows.return_value = [
        WorkflowCatalogItem(
            workflow_name="alpha",
            name="alpha",
            description="demo workflow",
            tags=["demo"],
        )
    ]
    client.workflows.describe.return_value = {
        "workflow_name": "alpha",
        "parameter_schema": {"type": "object", "required": ["bucket"]},
    }
    client.workflows.trigger.return_value = WorkflowResult(
        execution_id="exec-42",
        workflow_name="alpha",
        status="submitted",
        artifacts=[],
        outputs={},
        error=None,
    )
    client.workflows.status.return_value = WorkflowStatus(
        execution_id="exec-42",
        workflow_name="alpha",
        status="running",
        progress=0.5,
    )
    client.workflows.wait_for_completion.return_value = WorkflowResult(
        execution_id="exec-42",
        workflow_name="alpha",
        status="succeeded",
        artifacts=["report:alpha.md"],
        outputs={"score": 1.0},
        error=None,
    )
    client.workflows.get_results.return_value = client.workflows.wait_for_completion.return_value
    client.workflows.cancel.return_value = WorkflowResult(
        execution_id="exec-42",
        workflow_name="alpha",
        status="cancelled",
        error=None,
    )
    client.workflows.upload.return_value = WorkflowUploadResult(
        workflow_name="alpha",
        status="accepted",
        accepted=True,
        source_path="/tmp/alpha",
        message="uploaded",
        error=None,
    )
    return client


def test_workflow_list_returns_catalog(mock_client):
    payload = json.loads(_executors(mock_client)["workflow_list"]())
    assert payload["count"] == 1
    assert payload["workflows"][0]["workflow_name"] == "alpha"


def test_workflow_describe_returns_schema(mock_client):
    payload = json.loads(_executors(mock_client)["workflow_describe"](workflow_name="alpha"))
    assert payload["workflow_name"] == "alpha"
    assert payload["parameter_schema"]["required"] == ["bucket"]


def test_workflow_run_returns_execution(mock_client):
    payload = json.loads(
        _executors(mock_client)["workflow_run"](
            workflow_name="alpha",
            parameters='{"bucket": "demo"}',
        )
    )
    assert payload["execution_id"] == "exec-42"
    assert payload["status"] == "submitted"


def test_workflow_trigger_alias_delegates_to_run(mock_client):
    payload = json.loads(
        _executors(mock_client)["workflow_trigger"](
            workflow_name="alpha",
            parameters='{"bucket": "demo"}',
        )
    )
    assert payload["execution_id"] == "exec-42"
    mock_client.workflows.trigger.assert_called_once_with(
        "alpha",
        parameters={"bucket": "demo"},
        input_files=None,
        wait=False,
        version=None,
    )


def test_workflow_trigger_alias_forwards_version(mock_client):
    trigger = next(
        tool for tool in build_workflow_tools(mock_client) if tool["name"] == "workflow_trigger"
    )
    assert "version" in trigger["parameters"]["properties"]
    assert "version" not in trigger["parameters"]["required"]

    payload = json.loads(
        trigger["execute"](
            workflow_name="alpha",
            parameters='{"bucket": "demo"}',
            version="2.3.4",
        )
    )

    assert payload["execution_id"] == "exec-42"
    mock_client.workflows.trigger.assert_called_once_with(
        "alpha",
        parameters={"bucket": "demo"},
        input_files=None,
        wait=False,
        version="2.3.4",
    )


def test_workflow_status_wait_results_and_cancel(mock_client):
    tools = _executors(mock_client)
    status = json.loads(tools["workflow_status"](execution_id="exec-42"))
    wait = json.loads(tools["workflow_wait"](execution_id="exec-42"))
    results = json.loads(tools["workflow_results"](execution_id="exec-42", native=False))
    cancel = json.loads(tools["workflow_cancel"](execution_id="exec-42"))

    assert status["status"] == "running"
    assert wait["status"] == "succeeded"
    assert wait["artifacts"] == ["report:alpha.md"]
    assert results["artifacts"] == ["report:alpha.md"]
    assert cancel["status"] == "cancelled"


def test_workflow_wait_returns_native_result_manifest(mock_client):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [{"bucket": "project-output", "key": "runs/exec-42/report.md"}],
    }
    mock_client.workflows.get_result_manifest.return_value = manifest
    wait = _executors(mock_client)["workflow_wait"]

    payload = json.loads(wait(execution_id="exec-42"))

    assert payload["execution_id"] == "exec-42"
    assert payload["site"] == "home"
    assert payload["result_manifest"] == manifest
    mock_client.workflows.get_result_manifest.assert_called_once_with("exec-42")

    mock_client.workflows.wait_for_completion.return_value = WorkflowResult(
        execution_id="exec-42",
        workflow_name="alpha",
        status="failed",
        artifacts=[],
        outputs={},
        error="workflow failed",
    )
    mock_client.workflows.get_result_manifest.reset_mock()

    failed = json.loads(wait(execution_id="exec-42"))

    assert "result_manifest" not in failed
    mock_client.workflows.get_result_manifest.assert_not_called()


def test_workflow_wait_completes_paginated_native_result_manifest(mock_client):
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [{"bucket": "project-output", "key": "native/first.csv"}],
        "next_cursor": "page-2",
    }
    second_page = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [{"bucket": "project-output", "key": "native/second.csv"}],
        "next_cursor": None,
    }
    complete_manifest = {
        **first_page,
        "outputs": first_page["outputs"] + second_page["outputs"],
        "next_cursor": second_page["next_cursor"],
    }
    mock_client.workflows.get_result_manifest.return_value = first_page
    mock_client.workflows.complete_result_manifest.side_effect = None
    mock_client.workflows.complete_result_manifest.return_value = complete_manifest

    payload = json.loads(_executors(mock_client)["workflow_wait"](execution_id="exec-42"))

    assert payload["result_manifest"] == complete_manifest
    assert [item["key"] for item in payload["result_manifest"]["outputs"]] == [
        "native/first.csv",
        "native/second.csv",
    ]
    assert payload["result_manifest"]["next_cursor"] is None
    mock_client.workflows.complete_result_manifest.assert_called_once_with("exec-42", first_page)
    mock_client.workflows.get_results.assert_not_called()


def test_workflow_results_defaults_to_native_manifest(mock_client):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "files": [{"path": "out/result.json"}],
    }
    mock_client.workflows.get_result_manifest.return_value = manifest

    payload = json.loads(_executors(mock_client)["workflow_results"](execution_id="exec-42"))

    assert payload == manifest
    mock_client.workflows.get_result_manifest.assert_called_once_with("exec-42")
    mock_client.workflows.get_results.assert_not_called()


def test_workflow_results_returns_native_manifest(mock_client):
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
    mock_client.workflows.get_result_manifest.return_value = manifest
    tools = build_workflow_tools(mock_client)
    results_tool = next(tool for tool in tools if tool["name"] == "workflow_results")
    native_parameter = results_tool["parameters"]["properties"]["native"]

    assert native_parameter["type"] == "boolean"
    assert native_parameter["default"] is True
    assert "native" not in results_tool["parameters"]["required"]

    payload = json.loads(results_tool["execute"](execution_id="exec-42", native=True))

    assert payload == manifest
    mock_client.workflows.get_result_manifest.assert_called_once_with("exec-42")
    mock_client.workflows.get_results.assert_not_called()


def test_workflow_native_reads_preserve_results_when_manifest_endpoint_is_absent(mock_client):
    from r4.errors import APIError

    mock_client.workflows.get_result_manifest.side_effect = APIError(
        "manifest route not found", status_code=404
    )
    tools = _executors(mock_client)

    wait = json.loads(tools["workflow_wait"](execution_id="exec-42"))
    results = json.loads(tools["workflow_results"](execution_id="exec-42", native=True))

    for payload in (wait, results):
        assert payload["execution_id"] == "exec-42"
        assert payload["status"] == "succeeded"
        assert payload["artifacts"] == ["report:alpha.md"]
        assert payload["outputs"] == {"score": 1.0}
        assert payload["error"] is None
        assert "result_manifest" not in payload
        assert "code" not in payload


def test_workflow_native_reads_preserve_results_when_manifest_route_is_unknown(mock_client):
    from r4.errors import R4Error

    mock_client.workflows.get_result_manifest.side_effect = R4Error(
        "Unknown gateway route: /gw/workflows/executions/exec-42/result-manifest"
    )
    tools = _executors(mock_client)

    wait = json.loads(tools["workflow_wait"](execution_id="exec-42"))
    results = json.loads(tools["workflow_results"](execution_id="exec-42", native=True))

    for payload in (wait, results):
        assert payload["execution_id"] == "exec-42"
        assert payload["status"] == "succeeded"
        assert payload["artifacts"] == ["report:alpha.md"]
        assert payload["outputs"] == {"score": 1.0}
        assert payload["error"] is None
        assert "result_manifest" not in payload
        assert "code" not in payload
    mock_client.workflows.get_results.assert_called_once_with("exec-42")


@pytest.mark.parametrize("tool_name", ["workflow_wait", "workflow_results"])
@pytest.mark.parametrize(
    "error",
    [
        pytest.param(
            APIError("later manifest page missing", status_code=404),
            id="404",
        ),
        pytest.param(
            R4Error("Unknown gateway route: /gw/workflows/executions/exec-42/result-manifest"),
            id="unknown-route",
        ),
    ],
)
def test_absent_later_manifest_page_returns_structured_failure(mock_client, tool_name, error):
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [],
        "next_cursor": "page-2",
    }
    mock_client.workflows.get_result_manifest.return_value = first_page
    mock_client.workflows.complete_result_manifest.side_effect = error
    tools = _executors(mock_client)
    kwargs = {"execution_id": "exec-42"}
    if tool_name == "workflow_results":
        kwargs["native"] = True

    payload = json.loads(tools[tool_name](**kwargs))

    assert payload["error"] == "workflow_error"
    assert payload["code"] == f"{tool_name}_failed"
    assert payload["message"] == str(error)
    mock_client.workflows.complete_result_manifest.assert_called_once_with("exec-42", first_page)
    mock_client.workflows.get_results.assert_not_called()


def test_status_extras_carry_serving(mock_client):
    """Slice 5c: the status card gets the run's serving block as sent and
    its one-line summary; an older server's payload gains no key."""
    row = {
        "key": "e1",
        "model": "sam3.1",
        "origin": "started",
        "visibility": "full",
        "status": "ready",
        "steps": ["segment"],
    }
    serving = {"v": 1, "run_terminal": False, "endpoints": [row], "steps": {}}
    mock_client.workflows.get_execution_detail.return_value = {"serving": serving}
    status = json.loads(_executors(mock_client)["workflow_status"](execution_id="exec-42"))
    assert status["serving"] == serving
    assert status["serving_summary"] == "serving 1/1 ready"

    gone = {"v": 1, "unavailable": "record_not_in_memory"}
    mock_client.workflows.get_execution_detail.return_value = {"serving": gone}
    status = json.loads(_executors(mock_client)["workflow_status"](execution_id="exec-42"))
    assert status["serving_summary"] == "serving: detail unavailable (run record not in memory)"

    mock_client.workflows.get_execution_detail.return_value = {"status": "running"}
    status = json.loads(_executors(mock_client)["workflow_status"](execution_id="exec-42"))
    assert "serving" not in status and "serving_summary" not in status


class TestWorkflowTools:
    def test_workflow_status_includes_selection_chunks(self, mock_client):
        serving = {"v": 1, "unavailable": "not_requested"}
        chunks = [
            {
                "index": 0,
                "execution_id": "exec-42-chunk-0",
                "durable_job_id": "job-100",
                "status": "succeeded",
                "items": 2,
                "input_manifest_digest": "sha256:chunk-0",
            },
            {
                "index": 1,
                "execution_id": "exec-42-chunk-1",
                "durable_job_id": "job-101",
                "status": "running",
                "items": 1,
                "input_manifest_digest": "sha256:chunk-1",
            },
        ]
        mock_client.workflows.get_execution_detail.return_value = {
            "chunks": chunks,
            "serving": serving,
        }
        status_tool = _executors(mock_client)["workflow_status"]

        payload = json.loads(status_tool(execution_id="exec-42"))

        assert payload["execution_id"] == "exec-42"
        assert payload["status"] == "running"
        assert payload["serving"] == serving
        assert payload["serving_summary"] == "serving: detail unavailable (not_requested)"
        assert payload["chunks"] == chunks
        mock_client.workflows.get_execution_detail.assert_called_once_with("exec-42")

        mock_client.workflows.get_execution_detail.reset_mock()
        mock_client.workflows.get_execution_detail.side_effect = RuntimeError("detail unavailable")

        degraded = json.loads(status_tool(execution_id="exec-42"))

        assert degraded == {
            "execution_id": "exec-42",
            "workflow_name": "alpha",
            "status": "running",
            "progress": 0.5,
            "error": None,
            "workflow_version": "",
            "source_sha256": "",
            "site": "home",
            "handle": "exec-42@home",
        }
        mock_client.workflows.get_execution_detail.assert_called_once_with("exec-42")


def test_workflow_upload_returns_acceptance(mock_client, monkeypatch, tmp_path):
    policy_file = tmp_path / "policy.json"
    policy_file.write_text(
        json.dumps(
            {
                "version": "1",
                "defaults": {
                    "list": True,
                    "describe": True,
                    "status": True,
                    "results": True,
                    "wait": True,
                    "run": True,
                    "cancel": True,
                    "upload": True,
                },
            }
        )
    )
    monkeypatch.setenv("R4_WORKFLOW_POLICY_FILE", str(policy_file))
    payload = json.loads(
        _executors(mock_client)["workflow_upload"](
            workflow_path="/tmp/alpha.zip",
            workflow_name="alpha",
        )
    )
    assert payload["accepted"] is True
    assert payload["workflow_name"] == "alpha"


def test_workflow_run_rejects_invalid_parameters_json(mock_client):
    payload = json.loads(
        _executors(mock_client)["workflow_run"](
            workflow_name="alpha",
            parameters="not-json",
        )
    )
    assert payload["error"] == "workflow_error"
    assert payload["code"] == "invalid_json"


def test_workflow_run_policy_denied_when_mutations_disabled(mock_client, monkeypatch, tmp_path):
    policy_file = tmp_path / "policy.json"
    policy_file.write_text(
        json.dumps(
            {
                "version": "1",
                "defaults": {
                    "list": True,
                    "describe": True,
                    "status": True,
                    "results": True,
                    "wait": True,
                    "run": False,
                    "cancel": False,
                    "upload": False,
                },
            }
        )
    )
    monkeypatch.setenv("R4_WORKFLOW_POLICY_FILE", str(policy_file))
    payload = json.loads(_executors(mock_client)["workflow_run"](workflow_name="alpha"))
    assert payload["error"] == "policy_denied"
    assert payload["code"] == "workflow_operation_disabled"


@pytest.mark.parametrize(
    ("state", "sentence"),
    [
        ("cancel_requested", "Cancel requested; the work may still be running."),
        (
            "cancel_acknowledged",
            "The scheduler accepted the cancel; the end of the work is not confirmed yet, "
            "so it may still be running.",
        ),
        ("cancelled", "Cancelled."),
        (None, "Cancel requested."),
        ("absent", "Cancel requested."),
    ],
)
def test_workflow_cancel_says_how_far_the_cancel_got(mock_client, state, sentence):
    """ADR-139 D-5: the answer means requested. The model reads the state as
    the server sent it and one sentence that claims no more; an older server
    names no state."""
    answer = SimpleNamespace(execution_id="exec-42", status="cancelled", error=None)
    if state != "absent":
        answer.cancel_state = state
    mock_client.workflows.cancel.return_value = answer
    cancel = json.loads(_executors(mock_client)["workflow_cancel"](execution_id="exec-42"))
    assert (cancel["status"], cancel["cancel_state"], cancel["message"]) == (
        "cancelled",
        None if state == "absent" else state,
        sentence,
    )
