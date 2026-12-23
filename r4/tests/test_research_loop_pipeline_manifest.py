"""Research-loop consumption of native workflow result manifests."""

from __future__ import annotations

from copy import deepcopy

import pytest

from r4.errors import R4Error
from r4.research_loop.bridges import ExperimentBridge


def test_results_from_pipeline_output_reads_native_manifest() -> None:
    native_outputs = [
        {
            "bucket": "research-results",
            "key": "executions/exec-123/model.json",
            "version_id": "version-7",
            "etag": '"0123456789abcdef"',
            "size": 4821,
            "media_type": "application/json",
            "role": "primary",
            "checksum": {"algorithm": "sha256", "value": "ab" * 32},
            "verification": {
                "status": "verified",
                "verified_at": "2026-12-18T12:00:00Z",
            },
        }
    ]
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-123",
        "outputs": native_outputs,
    }
    metrics = {"accuracy": 0.9375}
    output = {
        "execution_id": "exec-123",
        "status": "succeeded",
        "metrics": metrics,
        "result_manifest": manifest,
    }
    original_output = deepcopy(output)

    result = ExperimentBridge.results_from_pipeline_output(output)

    assert result["raw_output"] is output
    assert output == original_output
    assert result["parsed"] is True
    assert result["result_manifest"] is manifest
    assert result["outputs"] is native_outputs
    assert result["outputs"] == manifest["outputs"]
    assert result["metrics"] is metrics


def test_results_from_pipeline_output_counts_all_manifest_pages() -> None:
    native_outputs = [
        {"bucket": "research-results", "key": f"executions/exec-123/output-{index}.json"}
        for index in range(10)
    ]
    manifest = {
        "schema_version": "1.0",
        "execution_id": "exec-123",
        "outputs": native_outputs,
        "outputs_total": 250,
    }
    output = {"execution_id": "exec-123", "result_manifest": manifest}

    result = ExperimentBridge.results_from_pipeline_output(output)

    assert result["summary"] == "Native result manifest with 250 output(s)"
    assert result["outputs"] is native_outputs
    assert result["raw_output"] is output


def test_results_from_pipeline_output_without_manifest_keeps_legacy_shape() -> None:
    output = {
        "execution_id": "legacy-123",
        "metrics": {"loss": 0.25},
        "outputs": {"legacy": "value"},
    }

    result = ExperimentBridge.results_from_pipeline_output(output)

    assert result == {
        "raw_output": output,
        "parsed": False,
        "summary": "Pipeline output (Phase 2 parsing pending)",
    }
    assert result["raw_output"] is output


@pytest.mark.parametrize(
    "manifest",
    [
        "not-an-object",
        {"outputs": "not-a-list"},
    ],
    ids=["non-object-manifest", "non-list-outputs"],
)
def test_results_from_pipeline_output_rejects_malformed_native_manifests(manifest: object) -> None:
    output = {"execution_id": "exec-123", "result_manifest": manifest}

    with pytest.raises(R4Error, match="Malformed workflow result manifest"):
        ExperimentBridge.results_from_pipeline_output(output)
