"""R4ClientWorkflowExecutor must pass research project_id to workflows.trigger."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.errors import APIError, R4Error
from r4.research.workflow_executor import R4ClientWorkflowExecutor
from r4.workflows import WorkflowClient


class _FakeWorkflows:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    def trigger(self, workflow_name, parameters=None, project_id=None, **kwargs):
        self.calls.append(
            {
                "workflow_name": workflow_name,
                "parameters": dict(parameters or {}),
                "project_id": project_id,
            }
        )
        return SimpleNamespace(
            execution_id="exec-1",
            durable_job_id="job-1",
            status="accepted",
        )

    def status(self, execution_id):
        return SimpleNamespace(
            execution_id=execution_id,
            durable_job_id=None,
            status="running",
        )


class _FakeClient:
    def __init__(self) -> None:
        self.workflows = _FakeWorkflows()


def test_trigger_forwards_params_project_id() -> None:
    client = _FakeClient()
    executor = R4ClientWorkflowExecutor(client, require_durable=True)
    eid = executor.trigger(
        "demo08_yield_eval",
        {"project_id": "demo08-nl", "iteration": 1},
    )
    assert eid == "exec-1"
    assert client.workflows.calls[0]["project_id"] == "demo08-nl"
    assert client.workflows.calls[0]["parameters"]["project_id"] == "demo08-nl"


def test_status_retains_trigger_durable_job_id() -> None:
    client = _FakeClient()
    executor = R4ClientWorkflowExecutor(client, require_durable=True)

    execution_id = executor.trigger("demo08_yield_eval", {"project_id": "demo08-nl"})
    status = executor.status(execution_id)

    assert status["durable_job_id"] == "job-1"
    assert len(client.workflows.calls) == 1


def test_results_include_native_result_manifest() -> None:
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [
            {"bucket": "project-output", "key": "runs/exec-1/final.json"},
        ],
        "provenance": {"workflow_version": "1.0.0"},
    }
    legacy_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        get_results=MagicMock(return_value=legacy_result),
        _result_manifest_page=MagicMock(return_value=manifest),
        complete_result_manifest=MagicMock(return_value=manifest),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.results("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
        "result_manifest": manifest,
    }
    assert result["result_manifest"] is manifest
    workflows.get_results.assert_called_once_with("exec-1")
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_called_once_with("exec-1", manifest)
    workflows.get_result_manifest.assert_not_called()


def test_results_include_every_native_result_manifest_page() -> None:
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [
            {
                "name": "first",
                "uri": "objects/first",
                "checksum": "sha256:first",
            }
        ],
        "next_cursor": "page-2",
    }
    second_page = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [
            {
                "name": "second",
                "uri": "objects/second",
                "checksum": "sha256:second",
            }
        ],
        "next_cursor": None,
    }
    legacy_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        get_results=MagicMock(return_value=legacy_result),
        _result_manifest_page=MagicMock(side_effect=[first_page, second_page]),
        complete_result_manifest=MagicMock(
            side_effect=lambda execution_id, manifest: WorkflowClient.complete_result_manifest(
                workflows, execution_id, manifest
            )
        ),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.results("exec-1")

    assert result["result_manifest"]["outputs"] == (first_page["outputs"] + second_page["outputs"])
    assert result["result_manifest"]["next_cursor"] is None
    workflows.get_results.assert_called_once_with("exec-1")
    workflows.complete_result_manifest.assert_called_once_with("exec-1", first_page)
    workflows.get_result_manifest.assert_not_called()
    assert workflows._result_manifest_page.call_args_list[0].args == ("exec-1", None)
    assert workflows._result_manifest_page.call_args_list[1].args == ("exec-1", "page-2")


def test_wait_includes_native_result_manifest() -> None:
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [{"name": "native-output", "uri": "objects/native-output"}],
    }
    completed_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        wait_for_completion=MagicMock(return_value=completed_result),
        _result_manifest_page=MagicMock(return_value=manifest),
        complete_result_manifest=MagicMock(return_value=manifest),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.wait("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
        "result_manifest": manifest,
    }
    assert result["result_manifest"] is manifest
    workflows.wait_for_completion.assert_called_once_with("exec-1", timeout=None)
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_called_once_with("exec-1", manifest)
    workflows.get_result_manifest.assert_not_called()


def test_wait_native_manifest_reads_every_page() -> None:
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [{"name": "first", "uri": "objects/first"}],
        "next_cursor": "page-2",
    }
    second_page = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [{"name": "second", "uri": "objects/second"}],
        "next_cursor": None,
    }
    completed_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[],
        metrics={},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        wait_for_completion=MagicMock(return_value=completed_result),
        _result_manifest_page=MagicMock(
            side_effect=lambda _execution_id, cursor: first_page if cursor is None else second_page
        ),
        get_result_manifest=MagicMock(),
    )
    workflows.complete_result_manifest = MagicMock(
        side_effect=lambda execution_id, manifest: WorkflowClient.complete_result_manifest(
            workflows, execution_id, manifest
        )
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.wait("exec-1")

    assert result["result_manifest"]["outputs"] == first_page["outputs"] + second_page["outputs"]
    assert result["result_manifest"]["next_cursor"] is None
    assert result["durable_job_id"] == "job-1"
    workflows.complete_result_manifest.assert_called_once_with("exec-1", first_page)
    workflows.get_result_manifest.assert_not_called()
    assert workflows._result_manifest_page.call_args_list[0].args == ("exec-1", None)
    assert workflows._result_manifest_page.call_args_list[1].args == ("exec-1", "page-2")


def test_results_falls_back_to_legacy_result_when_manifest_is_missing() -> None:
    legacy_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        get_results=MagicMock(return_value=legacy_result),
        _result_manifest_page=MagicMock(
            side_effect=APIError("manifest endpoint unavailable", status_code=404)
        ),
        complete_result_manifest=MagicMock(),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.results("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
    }
    assert "result_manifest" not in result
    workflows.get_results.assert_called_once_with("exec-1")
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_not_called()
    workflows.get_result_manifest.assert_not_called()


def test_results_falls_back_when_manifest_route_is_unknown() -> None:
    legacy_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        get_results=MagicMock(return_value=legacy_result),
        _result_manifest_page=MagicMock(
            side_effect=R4Error(
                "Unknown gateway route: /gw/workflows/executions/exec-1/result-manifest"
            )
        ),
        complete_result_manifest=MagicMock(),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.results("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
    }
    assert "result_manifest" not in result
    workflows.get_results.assert_called_once_with("exec-1")
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_not_called()
    workflows.get_result_manifest.assert_not_called()


def test_wait_falls_back_to_legacy_result_when_manifest_is_missing() -> None:
    completed_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        wait_for_completion=MagicMock(return_value=completed_result),
        _result_manifest_page=MagicMock(
            side_effect=APIError("manifest endpoint unavailable", status_code=404)
        ),
        complete_result_manifest=MagicMock(),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.wait("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
    }
    assert "result_manifest" not in result
    workflows.wait_for_completion.assert_called_once_with("exec-1", timeout=None)
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_not_called()
    workflows.get_result_manifest.assert_not_called()


def test_wait_falls_back_when_manifest_route_is_unknown() -> None:
    completed_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[{"name": "legacy-artifact"}],
        metrics={"score": 1.0},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        wait_for_completion=MagicMock(return_value=completed_result),
        _result_manifest_page=MagicMock(
            side_effect=R4Error(
                "Unknown gateway route: /gw/workflows/executions/exec-1/result-manifest"
            )
        ),
        complete_result_manifest=MagicMock(),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    result = executor.wait("exec-1")

    assert result == {
        "execution_id": "exec-1",
        "workflow_name": "demo08_yield_eval",
        "status": "succeeded",
        "outputs": {"legacy": "output"},
        "artifacts": [{"name": "legacy-artifact"}],
        "metrics": {"score": 1.0},
        "error": None,
        "durable_job_id": "job-1",
    }
    assert "result_manifest" not in result
    workflows.wait_for_completion.assert_called_once_with("exec-1", timeout=None)
    workflows._result_manifest_page.assert_called_once_with("exec-1", None)
    workflows.complete_result_manifest.assert_not_called()
    workflows.get_result_manifest.assert_not_called()


@pytest.mark.parametrize("method", ["wait", "results"])
@pytest.mark.parametrize(
    "error",
    [
        APIError("later manifest page missing", status_code=404),
        R4Error("Unknown gateway route: /gw/workflows/executions/exec-1/result-manifest"),
    ],
    ids=["404", "unknown-route"],
)
def test_absent_later_manifest_page_surfaces(error, method) -> None:
    first_page = {
        "schema_version": "1.0",
        "execution_id": "exec-1",
        "outputs": [],
        "next_cursor": "page-2",
    }
    completed_result = SimpleNamespace(
        execution_id="exec-1",
        workflow_name="demo08_yield_eval",
        status="succeeded",
        outputs={"legacy": "output"},
        artifacts=[],
        metrics={},
        error=None,
        durable_job_id="job-1",
    )
    workflows = SimpleNamespace(
        wait_for_completion=MagicMock(return_value=completed_result),
        get_results=MagicMock(return_value=completed_result),
        _result_manifest_page=MagicMock(return_value=first_page),
        complete_result_manifest=MagicMock(side_effect=error),
        get_result_manifest=MagicMock(),
    )
    executor = R4ClientWorkflowExecutor(SimpleNamespace(workflows=workflows))

    with pytest.raises(type(error)) as caught:
        getattr(executor, method)("exec-1")

    assert caught.value is error
    workflows.complete_result_manifest.assert_called_once_with("exec-1", first_page)
    workflows.get_result_manifest.assert_not_called()
