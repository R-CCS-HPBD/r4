"""Native output downloads exposed by the Companion workflow_results tool."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

from r4.companion.workflow_tools import build_workflow_tools


def _client() -> MagicMock:
    client = MagicMock()
    client.config = SimpleNamespace(project_id="project-alpha")
    client.workflows.get_result_manifest.return_value = {
        "schema_version": "1.0",
        "execution_id": "exec-42",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/exec-42/result.csv",
                "sha256": "abc123",
            }
        ],
    }
    return client


def _workflow_results(client: MagicMock, **kwargs):
    tools = {tool["name"]: tool["execute"] for tool in build_workflow_tools(client)}
    return tools["workflow_results"](**kwargs)


def test_native_results_can_download_verified_outputs(tmp_path):
    client = _client()
    destination = tmp_path / "downloads"
    downloaded = [destination / "runs/exec-42/result.csv"]
    client.workflows.download_result_outputs.return_value = downloaded

    payload = json.loads(
        _workflow_results(
            client,
            execution_id="exec-42",
            native=True,
            destination=str(destination),
        )
    )

    manifest = client.workflows.get_result_manifest.return_value
    client.workflows.get_result_manifest.assert_called_once_with("exec-42")
    client.workflows.download_result_outputs.assert_called_once_with(
        "exec-42", destination, manifest=manifest
    )
    assert payload["downloaded_files"] == [str(downloaded[0])]
    assert payload["execution_id"] == "exec-42"
    assert payload["outputs"] == manifest["outputs"]
    client.workflows.get_results.assert_not_called()


def test_native_results_without_destination_only_reads_manifest(tmp_path):
    client = _client()
    destination = tmp_path / "downloads"

    payload = json.loads(_workflow_results(client, execution_id="exec-42", native=True))

    assert payload == client.workflows.get_result_manifest.return_value
    client.workflows.get_result_manifest.assert_called_once_with("exec-42")
    client.workflows.download_result_outputs.assert_not_called()
    assert not destination.exists()
    client.workflows.get_results.assert_not_called()


def test_native_results_download_failure_uses_structured_error(tmp_path):
    client = _client()
    client.workflows.download_result_outputs.side_effect = RuntimeError(
        "checksum verification failed"
    )

    payload = json.loads(
        _workflow_results(
            client,
            execution_id="exec-42",
            native=True,
            destination=str(tmp_path / "downloads"),
        )
    )

    assert payload["error"] == "workflow_error"
    assert payload["code"] == "workflow_results_failed"
    assert payload["message"] == "checksum verification failed"
