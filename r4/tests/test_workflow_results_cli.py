"""`r4 workflow results <id>` — per-step outputs and the download hint (ADR-079)."""

from __future__ import annotations

import hashlib
import json
from argparse import Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock, call

import pytest

from r4._cli import workflow as workflow_cli
from r4._cli.workflow import _cmd_manifest, _cmd_results
from r4.errors import APIError, R4Error
from r4.workflows import WorkflowClient


class _TemporarySiblingPath:
    """Match the temporary path used before a result output is verified."""

    def __init__(self, target):
        self.target = target

    def __eq__(self, actual):
        return (
            actual.parent == self.target.parent
            and actual.name.startswith(f".{self.target.name}.")
            and actual.name.endswith(".part")
        )

    def __repr__(self):
        return f"temporary sibling of {self.target}"


class _WF:
    def get_results(self, execution_id):
        return SimpleNamespace(
            execution_id=execution_id,
            status="succeeded",
            error=None,
            outputs={
                "steps": {
                    "detect": {
                        "output_keys": ["runs/wf-1/detect/a.csv"],
                        "extra": {"gpus": 1, "slurm_job": {"workdir": "/x"}},
                    },
                }
            },
            artifacts=["alice.demo-output/runs/wf-1/detect/a.csv"],
        )

    def get_result_manifest(self, execution_id):
        return {
            "schema_version": "1.0",
            "execution_id": execution_id,
            "outputs": [],
        }


def test_results_prints_steps_and_a_download_command(capsys):
    assert _cmd_results(_WF(), Namespace(execution_id="wf-1", as_json=False)) == 0
    out = capsys.readouterr().out
    assert "[detect] 1 output key(s)" in out and "runs/wf-1/detect/a.csv" in out
    assert "slurm_job" not in out  # cluster paths stay out of the summary
    assert "r4 workflow results wf-1 --download results/" in out


def test_results_text_includes_native_manifest_outputs(capsys):
    wf = _WF()
    manifest = {
        "execution_id": "wf-1",
        "outputs": [
            {
                "name": "detections",
                "role": "result",
                "bucket": "alice.demo-output",
                "key": "native/results/a.csv",
                "size_bytes": 128,
                "checksum": {"algorithm": "sha256", "value": "abc123"},
                "verification_state": "verified",
            }
        ],
    }
    wf.get_result_manifest = MagicMock(return_value=manifest)

    assert _cmd_results(wf, Namespace(execution_id="wf-1", as_json=False)) == 0

    out = capsys.readouterr().out
    assert "native outputs:" in out
    assert "alice.demo-output/native/results/a.csv (detections)" in out
    assert "role: result" in out
    assert "size: 128 bytes" in out
    assert "sha256: abc123" in out
    assert "verification state: verified" in out
    wf.get_result_manifest.assert_called_once_with("wf-1")


def test_results_download_hint_uses_the_common_manifest(capsys):
    rc = _cmd_results(_WF(), Namespace(execution_id="wf-1", as_json=False))

    out = capsys.readouterr().out
    assert rc == 0
    assert "r4 workflow results wf-1 --download results/" in out
    assert "r4 files download runs/wf-1/" not in out


def test_results_json_carries_steps_and_artifacts(capsys):
    assert _cmd_results(_WF(), Namespace(execution_id="wf-1", as_json=True)) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["status"] == "succeeded" and "detect" in data["steps"]
    assert data["artifacts"] == ["alice.demo-output/runs/wf-1/detect/a.csv"]


def test_results_json_includes_native_result_manifest(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/a.csv"},
        ],
    }
    wf = _WF()
    wf.get_result_manifest = MagicMock(return_value=manifest)

    assert _cmd_results(wf, Namespace(execution_id="wf-1", as_json=True)) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["result_manifest"] == manifest
    assert payload["steps"]["detect"]["output_keys"] == ["runs/wf-1/detect/a.csv"]
    assert payload["artifacts"] == ["alice.demo-output/runs/wf-1/detect/a.csv"]
    wf.get_result_manifest.assert_called_once_with("wf-1")


def test_results_json_keeps_legacy_results_when_manifest_is_unavailable(capsys):
    wf = _WF()
    wf.get_results = MagicMock(wraps=wf.get_results)
    wf.get_result_manifest = MagicMock(
        side_effect=APIError("manifest route not found", status_code=404)
    )

    assert _cmd_results(wf, Namespace(execution_id="wf-1", as_json=True)) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["execution_id"] == "wf-1"
    assert payload["steps"] == {
        "detect": {
            "output_keys": ["runs/wf-1/detect/a.csv"],
            "extra": {"gpus": 1, "slurm_job": {"workdir": "/x"}},
        }
    }
    assert payload["artifacts"] == ["alice.demo-output/runs/wf-1/detect/a.csv"]
    assert payload["result_manifest"] is None
    wf.get_results.assert_called_once_with("wf-1")
    wf.get_result_manifest.assert_called_once_with("wf-1")


def test_results_json_falls_back_when_manifest_route_is_unknown(capsys):
    wf = _WF()
    wf.get_results = MagicMock(wraps=wf.get_results)
    wf.get_result_manifest = MagicMock(
        side_effect=R4Error("Unknown gateway route: /gw/workflows/executions/wf-1/result-manifest")
    )

    assert _cmd_results(wf, Namespace(execution_id="wf-1", as_json=True)) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["execution_id"] == "wf-1"
    assert payload["status"] == "succeeded"
    assert payload["steps"] == {
        "detect": {
            "output_keys": ["runs/wf-1/detect/a.csv"],
            "extra": {"gpus": 1, "slurm_job": {"workdir": "/x"}},
        }
    }
    assert payload["artifacts"] == ["alice.demo-output/runs/wf-1/detect/a.csv"]
    assert payload["result_manifest"] is None
    wf.get_results.assert_called_once_with("wf-1")
    wf.get_result_manifest.assert_called_once_with("wf-1")


def test_results_json_preserves_non_404_manifest_failures(capsys):
    wf = _WF()
    error = APIError("manifest service unavailable", status_code=503)
    wf.get_result_manifest = MagicMock(side_effect=error)

    with pytest.raises(APIError) as caught:
        _cmd_results(wf, Namespace(execution_id="wf-1", as_json=True))

    assert caught.value is error
    assert capsys.readouterr().out == ""
    wf.get_result_manifest.assert_called_once_with("wf-1")


@pytest.mark.parametrize(
    "error",
    [
        APIError("later manifest page missing", status_code=404),
        R4Error("Unknown gateway route: /gw/workflows/executions/wf-1/result-manifest"),
    ],
    ids=["404", "unknown-route"],
)
def test_results_absent_later_manifest_page_surfaces(error, capsys):
    wf = _WF()
    first_page = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [],
        "next_cursor": "page-2",
    }
    wf.get_result_manifest = MagicMock(return_value=first_page)
    wf.complete_result_manifest = MagicMock(side_effect=error)

    with pytest.raises(type(error)) as caught:
        _cmd_results(wf, Namespace(execution_id="wf-1", as_json=True))

    assert caught.value is error
    assert capsys.readouterr().out == ""
    wf.complete_result_manifest.assert_called_once_with("wf-1", first_page)


def test_results_download_json_includes_downloaded_files(tmp_path, capsys):
    destination = tmp_path / "downloads"
    downloaded = [destination / "a.csv", destination / "nested" / "b.csv"]
    wf = _WF()
    wf.download_result_outputs = MagicMock(return_value=downloaded)

    args = Namespace(execution_id="wf-1", as_json=True, download=str(destination))
    assert _cmd_results(wf, args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["downloaded_files"] == [str(path) for path in downloaded]
    wf.download_result_outputs.assert_called_once_with(
        "wf-1", destination, manifest=payload["result_manifest"]
    )


def test_results_json_download_reports_native_output_paths(tmp_path, capsys):
    destination = tmp_path / "downloads"
    native_downloads = [
        destination / "native/results/a.csv",
        destination / "native/results/nested/b.csv",
    ]
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/a.csv"},
            {"bucket": "alice.demo-output", "key": "native/results/nested/b.csv"},
        ],
    }
    wf = _WF()
    wf.get_results = MagicMock(
        return_value=SimpleNamespace(
            execution_id="wf-1",
            status="succeeded",
            error=None,
            outputs={"steps": {}},
            artifacts=[],
        )
    )
    wf.get_result_manifest = MagicMock(return_value=manifest)
    wf.download_result_outputs = MagicMock(return_value=native_downloads)

    args = Namespace(execution_id="wf-1", as_json=True, download=str(destination))
    assert _cmd_results(wf, args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["native_downloads"] == [str(path) for path in native_downloads]
    assert payload["downloads"] == []
    assert payload["downloaded_files"] == [str(path) for path in native_downloads]
    wf.download_result_outputs.assert_called_once_with("wf-1", destination, manifest=manifest)


def test_results_json_download_reuses_reported_manifest(tmp_path, capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/a.csv"},
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)
    wf.get_result_manifest = MagicMock(wraps=wf.get_result_manifest)
    wf.download_result_outputs = MagicMock(wraps=wf.download_result_outputs)
    destination = tmp_path / "downloads"

    args = Namespace(execution_id="wf-1", as_json=True, download=str(destination))
    assert _cmd_results(wf, args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["result_manifest"] == manifest
    assert payload["native_downloads"] == [str(destination / "native/results/a.csv")]
    assert all(isinstance(path, str) for path in payload["native_downloads"])
    wf.get_result_manifest.assert_called_once_with("wf-1")
    wf.download_result_outputs.assert_called_once_with("wf-1", destination, manifest=manifest)
    assert wf.download_result_outputs.call_args.kwargs["manifest"] is manifest


def test_results_download_uses_result_manifest(tmp_path, monkeypatch):
    wf = _WF()
    manifest = {"schema_version": "1.0", "execution_id": "wf-1", "outputs": []}
    wf.get_result_manifest = MagicMock(return_value=manifest)
    wf.download_result_outputs = MagicMock(return_value=[])
    mirror_run = MagicMock()
    monkeypatch.setattr(workflow_cli.workflow_setup, "mirror_run", mirror_run)
    destination = tmp_path / "downloads"

    args = Namespace(execution_id="wf-1", as_json=False, download=str(destination))
    assert _cmd_results(wf, args) == 0

    wf.download_result_outputs.assert_called_once_with("wf-1", destination, manifest=manifest)
    wf.get_result_manifest.assert_called_once_with("wf-1")
    mirror_run.assert_not_called()


def test_results_manifest_json_uses_run_manifest(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "runs/wf-1/detect/a.csv",
                "size": 128,
                "media_type": "text/csv",
                "role": "result",
                "etag": "native-etag",
                "checksum": {"algorithm": "sha256", "value": "abc123"},
                "verification_state": "verified",
            }
        ],
    }
    calls = []

    def get_result_manifest(execution_id):
        calls.append(execution_id)
        return manifest

    wf = SimpleNamespace(get_result_manifest=get_result_manifest)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1", as_json=True)) == 0

    assert calls == ["wf-1"]
    assert json.loads(capsys.readouterr().out) == manifest


def test_manifest_text_lists_media_type_and_size(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/a.csv",
                "media_type": "text/csv",
                "size_bytes": 128,
            },
            {
                "bucket": "alice.shared-output",
                "key": "native/results/b.json",
                "media_type": "application/json",
                "size_bytes": 64,
            },
        ],
    }
    wf = SimpleNamespace(get_result_manifest=lambda execution_id: manifest)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1")) == 0

    out = capsys.readouterr().out
    assert "Execution: wf-1" in out
    assert "alice.demo-output/native/results/a.csv" in out
    assert "media type: text/csv" in out
    assert "size: 128 bytes" in out
    assert "alice.shared-output/native/results/b.json" in out
    assert "media type: application/json" in out
    assert "size: 64 bytes" in out


def test_manifest_text_keeps_output_location_format(capsys):
    manifest = {
        "execution_id": "wf-1",
        "outputs": [
            {
                "name": "detections",
                "role": "result",
                "bucket": "alice.demo-output",
                "key": "native/results/a.csv",
            }
        ],
    }
    wf = SimpleNamespace(get_result_manifest=lambda execution_id: manifest)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1")) == 0

    out = capsys.readouterr().out
    assert "  alice.demo-output/native/results/a.csv\n" in out
    assert "  alice.demo-output/native/results/a.csv (detections)" not in out


def test_manifest_text_lists_checksum_and_verification_state(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/a.csv",
                "media_type": "text/csv",
                "size_bytes": 42,
                "checksum": {"algorithm": "sha256", "value": "abc123"},
                "verification_state": "verified",
            }
        ],
    }
    wf = SimpleNamespace(get_result_manifest=lambda execution_id: manifest)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1")) == 0

    out = capsys.readouterr().out
    assert "    sha256: abc123\n" in out
    assert "    verification state: verified\n" in out


def test_manifest_text_lists_declared_checksum_algorithm(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/a.csv",
                "checksum": {"algorithm": "sha512", "value": "def456"},
            },
            {
                "bucket": "alice.demo-output",
                "key": "native/results/without-checksum.csv",
            },
        ],
    }
    wf = SimpleNamespace(get_result_manifest=lambda execution_id: manifest)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1")) == 0

    lines = capsys.readouterr().out.splitlines()
    assert "    sha512: def456" in lines
    without_checksum = lines.index("  alice.demo-output/native/results/without-checksum.csv")
    assert lines[without_checksum + 1 :] == []


def test_manifest_text_shows_status_and_error(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "status": "failed",
        "error": "segment: run() raised: out of memory",
        "partial": True,
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/mask.png",
                "partial": True,
            }
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    result = _cmd_manifest(wf, Namespace(execution_id="wf-1", download=None))

    assert result == 0
    out = capsys.readouterr().out
    assert "Status: failed" in out
    assert "Error: segment: run() raised: out of memory" in out
    assert "Partial output: yes" in out
    files.download_file.assert_not_called()


def test_manifest_text_shows_execution_identity_and_inputs(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "job_id": "job-0001",
        "attempt_id": "att-0002",
        "attempt_no": 2,
        "models": [{"id": "sam3", "version": "1.0.0"}],
        "inputs": [
            {
                "bucket": "alice.p.cells",
                "key": "inputs/tiles.json",
                "prefix": None,
                "parameter": "tiles",
                "step": "prepare",
            },
            {
                "bucket": "alice.p.cells",
                "key": None,
                "prefix": "inputs/images/",
                "parameter": "images",
                "step": "segment",
            },
        ],
        "outputs": [],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    result = _cmd_manifest(wf, Namespace(execution_id="wf-1", download=None))

    assert result == 0
    out = capsys.readouterr().out
    assert {
        "Execution: wf-1",
        "Job: job-0001",
        "Attempt: att-0002",
        "Attempt number: 2",
        "Model: sam3 (version: 1.0.0)",
        "Input: bucket=alice.p.cells key=inputs/tiles.json parameter=tiles step=prepare",
        "Input: bucket=alice.p.cells prefix=inputs/images/ parameter=images step=segment",
    }.issubset(out.splitlines())
    assert "None" not in out
    files.download_file.assert_not_called()


def test_manifest_text_shows_project_script_image_and_output_identity(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "project_id": "project-a",
        "source": {
            "name": "cell-segmentation",
            "version": "1.2.0",
            "sha256": "script-sha256",
        },
        "steps": [{"name": "segment", "image": "registry.example/step:1"}],
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/mask.png",
                "role": "final",
                "version": "version-7",
                "etag": "etag-7",
            }
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    result = _cmd_manifest(wf, Namespace(execution_id="wf-1", download=None))

    assert result == 0
    out = capsys.readouterr().out
    assert {
        "Project: project-a",
        "Script: cell-segmentation",
        "Script version: 1.2.0",
        "Script sha256: script-sha256",
        "Image: registry.example/step:1 (step: segment)",
        "    role: final",
        "    version: version-7",
        "    etag: etag-7",
    }.issubset(out.splitlines())
    files.download_file.assert_not_called()


def test_manifest_text_lists_native_version_and_role(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "status": "succeeded",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": "native/results/identified.csv",
                "role": "final",
                "version": "native-version-7",
                "etag": "native-etag-7",
            },
            {
                "bucket": "alice.demo-output",
                "key": "native/results/without-identity.csv",
            },
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    result = _cmd_manifest(wf, Namespace(execution_id="wf-1", download=None))

    assert result == 0
    lines = capsys.readouterr().out.splitlines()
    assert "    role: final" in lines
    assert "    version: native-version-7" in lines
    assert "    etag: native-etag-7" in lines
    without_identity = lines.index("  alice.demo-output/native/results/without-identity.csv")
    assert not any(
        line.strip().startswith(("role:", "version:", "etag:"))
        for line in lines[without_identity + 1 :]
    )
    files.download_file.assert_not_called()


def test_manifest_download_uses_verifying_workflow_client(tmp_path, monkeypatch):
    destination = tmp_path / "downloads"
    files = MagicMock()
    monkeypatch.setattr(workflow_cli, "FilesClient", lambda: files, raising=False)
    wf = SimpleNamespace(
        get_result_manifest=MagicMock(return_value={"outputs": []}),
        download_result_outputs=MagicMock(return_value=[]),
    )

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1", download=destination)) == 0

    wf.download_result_outputs.assert_called_once_with(
        "wf-1", destination, manifest={"outputs": []}
    )
    files.download_file.assert_not_called()


def test_manifest_download_json_reports_saved_files(tmp_path, capsys):
    destination = tmp_path / "downloads"
    saved_file = destination / "native/results/a.csv"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [],
    }
    wf = SimpleNamespace(
        get_result_manifest=MagicMock(return_value=manifest),
        download_result_outputs=MagicMock(return_value=[saved_file]),
    )

    args = Namespace(execution_id="wf-1", as_json=True, download=destination)
    assert _cmd_manifest(wf, args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["execution_id"] == "wf-1"
    assert payload["downloaded_files"] == [str(saved_file)]
    wf.download_result_outputs.assert_called_once_with("wf-1", destination, manifest=manifest)


def _manifest_workflow_client(manifest, files):
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=MagicMock(get=MagicMock(return_value=manifest)),
        files=files,
    )
    return WorkflowClient(parent)


def test_manifest_download_uses_native_output_keys(tmp_path, monkeypatch):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "runs/wf-1/detect/a.csv"},
            {"bucket": "alice.shared-output", "key": "native/results/b.csv"},
        ],
    }
    files = MagicMock()
    prefix_download = MagicMock()
    monkeypatch.setattr(workflow_cli.workflow_setup, "mirror_run", prefix_download)
    wf = _manifest_workflow_client(manifest, files)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1", download=tmp_path)) == 0

    assert files.download_file.call_args_list == [
        call(
            "runs/wf-1/detect/a.csv",
            dest=_TemporarySiblingPath(tmp_path / "runs/wf-1/detect/a.csv"),
            bucket="alice.demo-output",
            transfer="relay",
        ),
        call(
            "native/results/b.csv",
            dest=_TemporarySiblingPath(tmp_path / "native/results/b.csv"),
            bucket="alice.shared-output",
            transfer="relay",
        ),
    ]
    prefix_download.assert_not_called()


def test_manifest_download_verifies_declared_sha256(tmp_path):
    payload = b"verified native output\n"
    digest = hashlib.sha256(payload).hexdigest()
    key = "native/results/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {
                "bucket": "alice.demo-output",
                "key": key,
                "sha256": digest,
                "size": len(payload),
            }
        ],
    }
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    wf = _manifest_workflow_client(manifest, files)

    assert _cmd_manifest(wf, Namespace(execution_id="wf-1", download=tmp_path)) == 0

    files.download_file.assert_called_once_with(
        key,
        dest=_TemporarySiblingPath(tmp_path / key),
        bucket="alice.demo-output",
        transfer="relay",
        expected_sha256=digest,
    )
    assert (tmp_path / key).read_bytes() == payload


def test_manifest_download_rejects_unsafe_output_key_before_download(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/valid.csv"},
            {"bucket": "alice.shared-output", "key": "../escape.csv"},
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    with pytest.raises(R4Error, match="escapes the download destination"):
        _cmd_manifest(wf, Namespace(execution_id="wf-1", download=tmp_path))

    files.download_file.assert_not_called()


@pytest.mark.parametrize(
    ("malformed_output", "error"),
    [
        (
            {"key": "native/results/invalid.csv"},
            "missing or non-string bucket",
        ),
        (
            {"bucket": "alice.demo-output"},
            "missing or non-string key",
        ),
        (
            {"bucket": 42, "key": "native/results/invalid.csv"},
            "missing or non-string bucket",
        ),
        (
            {"bucket": "alice.demo-output", "key": 42},
            "missing or non-string key",
        ),
        (
            {"bucket": "alice.demo-output", "key": ""},
            "empty key",
        ),
    ],
    ids=[
        "missing-bucket",
        "missing-key",
        "non-string-bucket",
        "non-string-key",
        "empty-key",
    ],
)
def test_manifest_download_rejects_malformed_output_fields_before_download(
    tmp_path, capsys, malformed_output, error
):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/valid.csv"},
            malformed_output,
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    result = _cmd_manifest(wf, Namespace(execution_id="wf-1", download=tmp_path))

    assert result != 0
    assert error in capsys.readouterr().err
    files.download_file.assert_not_called()


@pytest.mark.parametrize(
    "unsafe_key",
    ["/absolute/output.csv", "../escape.csv"],
    ids=["absolute", "parent-traversal"],
)
def test_manifest_download_rejects_keys_that_escape_destination(tmp_path, unsafe_key):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "wf-1",
        "outputs": [
            {"bucket": "alice.demo-output", "key": "native/results/valid.csv"},
            {"bucket": "alice.shared-output", "key": unsafe_key},
        ],
    }
    files = MagicMock()
    wf = _manifest_workflow_client(manifest, files)

    with pytest.raises(R4Error, match="escapes the download destination") as exc_info:
        _cmd_manifest(wf, Namespace(execution_id="wf-1", download=tmp_path))

    assert unsafe_key in str(exc_info.value)
    files.download_file.assert_not_called()
