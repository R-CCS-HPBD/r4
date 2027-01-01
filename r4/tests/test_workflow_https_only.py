"""Workflow catalog reads and archive uploads use HTTP in every mode."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest


def test_workflow_operations_are_not_zmq_eligible() -> None:
    from r4.config import OPERATION_ZMQ_ELIGIBLE, Config, DeployMode, TransportMode

    workflow_operations = {"workflow_list", "workflow_run", "workflow_upload"}
    assert workflow_operations.isdisjoint(OPERATION_ZMQ_ELIGIBLE)

    configs = (
        Config(transport_mode=TransportMode.DIRECT),
        Config(deploy_mode=DeployMode.HPC_LOCAL),
    )
    for config in configs:
        for operation in workflow_operations:
            assert config.should_use_zmq(operation) is False


@pytest.mark.parametrize(
    ("document_name", "data_lane", "control_lane"),
    [
        ("ARCHITECTURE.md", "Data plane", "Control plane"),
        ("docs/R4-UMRS-PROTOCOL.md", "Data", "Control"),
    ],
)
def test_protocol_docs_put_workflows_on_https(
    document_name: str, data_lane: str, control_lane: str
) -> None:
    document = (Path(__file__).resolve().parents[2] / document_name).read_text(encoding="utf-8")
    rows = document.splitlines()
    data_row = next(row for row in rows if row.startswith(f"| {data_lane} |"))
    control_row = next(row for row in rows if row.startswith(f"| {control_lane} |"))

    assert "ZeroMQ" in data_row
    assert "HTTPS" in control_row
    assert "workflow" not in data_row.lower()
    assert "workflow" in control_row.lower()


def test_direct_mode_lists_workflows_over_https() -> None:
    from r4.config import Config, TransportMode
    from r4.workflows import WorkflowClient

    config = Config(
        gateway_url="https://umrs.example",
        transport_mode=TransportMode.DIRECT,
    )
    transport = MagicMock()
    transport.request_workflow_list.side_effect = AssertionError(
        "workflow catalog must not use ZeroMQ"
    )
    http = MagicMock()
    http.get.return_value = {"workflows": [{"name": "catalog-wf", "description": "catalog entry"}]}
    parent = SimpleNamespace(
        config=config,
        transport=transport,
        http=http,
        _api_prefix="/umrs",
        _ensure_transport_connected=MagicMock(
            side_effect=AssertionError("workflow catalog must not connect ZeroMQ")
        ),
    )

    (item,) = WorkflowClient(parent).list_workflows(
        tags=["alpha", "beta"], all_users=True, all_versions=True
    )

    http.get.assert_called_once_with(
        "https://umrs.example/umrs/workflows",
        params={"tags": "alpha,beta", "all_users": "true", "all_versions": "true"},
        timeout=config.timeout,
    )
    parent._ensure_transport_connected.assert_not_called()
    transport.request_workflow_list.assert_not_called()
    assert (item.workflow_name, item.description) == ("catalog-wf", "catalog entry")


def _upload_bundle(tmp_path: Path) -> Path:
    bundle = tmp_path / "catalog-wf"
    bundle.mkdir()
    (bundle / "workflow.json").write_text(
        json.dumps(
            {
                "name": "catalog-wf",
                "version": "1.0.0",
                "description": "Workflow upload transport regression fixture.",
                "source": {"type": "local_path", "path": "."},
                "steps": [
                    {
                        "name": "step",
                        "entrypoint": "steps:Step",
                        "depends_on": [],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    (bundle / "steps.py").write_text("class Step: pass\n", encoding="utf-8")
    return bundle


def _upload_client(*, direct: bool, response_body: dict):
    from r4.config import Config, TransportMode
    from r4.workflows import WorkflowClient

    config = Config(
        gateway_url="https://umrs.example",
        transport_mode=TransportMode.DIRECT if direct else TransportMode.GATEWAY,
        project_id="project-123",
        umrs_username="alice",
    )
    transport = MagicMock()
    transport.request_workflow_upload.side_effect = AssertionError(
        "workflow upload must not use ZeroMQ"
    )
    http = MagicMock()
    http.post.return_value = SimpleNamespace(
        status_code=202,
        json=lambda: response_body,
    )
    parent = SimpleNamespace(
        config=config,
        transport=transport,
        http=http,
        _api_prefix="/umrs" if direct else "/gw",
        _ensure_transport_connected=MagicMock(
            side_effect=AssertionError("workflow upload must not connect ZeroMQ")
        ),
        _get_username=MagicMock(return_value="alice"),
        _build_headers=MagicMock(
            return_value={
                "Authorization": "Bearer test-token",
                "Content-Type": "application/json",
                "X-Project-ID": "project-123",
            }
        ),
        _handle_response_errors=MagicMock(),
    )
    return WorkflowClient(parent), parent, http


def _assert_upload_request(request, archive_contents: list[bytes]) -> None:
    assert request.args == ("https://umrs.example/umrs/workflows/upload",)
    assert request.kwargs["data"] == {"workflow_name": "catalog-wf"}
    assert request.kwargs["headers"] == {
        "Authorization": "Bearer test-token",
        "X-Project-ID": "project-123",
    }
    archive_name, archive, content_type = request.kwargs["files"]["file"]
    assert (archive_name, content_type) == ("catalog-wf.zip", "application/zip")
    assert archive_contents[0][:4] == b"PK\x03\x04"
    assert archive.closed


def test_direct_mode_uploads_workflow_over_https(tmp_path: Path) -> None:
    client, parent, http = _upload_client(
        direct=True,
        response_body={
            "status": "ok",
            "workflow_name": "catalog-wf",
            "accepted": True,
            "source_path": "/srv/workflows/catalog-wf",
            "message": "uploaded",
        },
    )
    archive_contents = []

    def capture_upload(*_args, **kwargs):
        archive_contents.append(kwargs["files"]["file"][1].read())
        return http.post.return_value

    http.post.side_effect = capture_upload
    with patch("httpx.Client") as http_client:
        http_client.return_value.__enter__.return_value = http
        result = client.upload(str(_upload_bundle(tmp_path)))

    http_client.assert_called_once_with(timeout=client._config.timeout, verify=True)
    http.post.assert_called_once()
    _assert_upload_request(http.post.call_args, archive_contents)
    parent._ensure_transport_connected.assert_not_called()
    parent.transport.request_workflow_upload.assert_not_called()
    assert result.accepted is True
    assert result.workflow_id == "catalog-wf"
    assert result.source_path == "/srv/workflows/catalog-wf"


@pytest.mark.parametrize(
    "response_body",
    [
        {
            "status": "ok",
            "workflow_name": "catalog-wf",
            "accepted": True,
            "source_path": "/srv/workflows/catalog-wf",
            "message": "uploaded",
        },
        {
            "status": "error",
            "workflow_name": "catalog-wf",
            "accepted": False,
            "message": "workflow.json: steps[0].depends_on is required",
            "error": "workflow package validation failed",
        },
    ],
    ids=["accepted", "validation-failure"],
)
def test_upload_server_responses_match_in_both_modes(tmp_path: Path, response_body: dict) -> None:
    results = []
    bundle = _upload_bundle(tmp_path)
    for direct in (True, False):
        client, parent, http = _upload_client(direct=direct, response_body=response_body)

        with patch("httpx.Client") as http_client:
            http_client.return_value.__enter__.return_value = http
            results.append(client.upload(str(bundle)))

        assert http.post.call_args.args[0].endswith(
            "/umrs/workflows/upload" if direct else "/gw/workflows/upload"
        )
        parent._ensure_transport_connected.assert_not_called()
        parent.transport.request_workflow_upload.assert_not_called()

    assert results[0] == results[1]
    assert results[0].accepted is response_body["accepted"]
    assert results[0].status == response_body["status"]
    assert results[0].message == response_body["message"]
