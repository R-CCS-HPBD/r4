"""Workflow result-manifest reads through the Python client (ADR-128 D-3)."""

import hashlib
import json
from argparse import Namespace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, call

import httpx
import pytest

from r4._cli.workflow import _cmd_manifest
from r4.errors import R4Error
from r4.files import FilesClient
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


def test_manifest_text_shows_output_size_and_media_type(capsys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/execution-123/result.csv",
                "media_type": "text/csv",
                "size_bytes": 128,
            }
        ],
    }
    workflow_client = SimpleNamespace(get_result_manifest=MagicMock(return_value=manifest))

    args = Namespace(execution_id="execution-123", as_json=False)
    assert _cmd_manifest(workflow_client, args) == 0

    output = capsys.readouterr().out
    assert "media type: text/csv" in output
    assert "size: 128 bytes" in output
    workflow_client.get_result_manifest.assert_called_once_with("execution-123")


def test_get_result_manifest_uses_execution_route():
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/execution-123/result.csv",
                "media_type": "text/csv",
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    result = WorkflowClient(parent).get_result_manifest("execution-123")

    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/execution-123/manifest",
        timeout=17,
    )
    assert result is manifest


def test_get_result_manifest_rejects_mismatched_execution_id():
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-456",
        "outputs": [],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    with pytest.raises(R4Error, match="execution_id mismatch"):
        WorkflowClient(parent).get_result_manifest("execution-123")


def test_get_result_manifest_percent_encodes_execution_id():
    manifest = {
        "schema_version": "1.0",
        "execution_id": "run/123?part=1&mode=full#result",
        "outputs": [],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    WorkflowClient(parent).get_result_manifest("run/123?part=1&mode=full#result")

    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/"
        "run%2F123%3Fpart%3D1%26mode%3Dfull%23result/manifest",
        timeout=17,
    )


def test_get_result_manifest_rejects_unsupported_schema_version():
    manifest = {
        "schema_version": "2.0",
        "execution_id": "execution-123",
        "outputs": [],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    with pytest.raises(
        R4Error,
        match=r"Unsupported workflow result manifest version.*schema_version='2\.0'",
    ):
        WorkflowClient(parent).get_result_manifest("execution-123")


def test_the_protocol_golden_manifest_is_accepted():
    golden = Path(__file__).resolve().parents[2] / "umrs/protocol/tests/golden/result_manifest.json"
    manifest = json.loads(golden.read_text(encoding="utf-8"))
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )
    execution_id = manifest["execution_id"]

    result = WorkflowClient(parent).get_result_manifest(execution_id)

    assert result == manifest
    http.get.assert_called_once_with(
        f"https://gateway.example/gw/workflows/executions/{execution_id}/manifest",
        timeout=17,
    )


@pytest.mark.parametrize("version", [2, True, None])
def test_get_result_manifest_rejects_unknown_manifest_versions(version):
    manifest = {
        "schema_version": version,
        "execution_id": "execution-123",
        "outputs": [],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    with pytest.raises(R4Error) as exc_info:
        WorkflowClient(parent).get_result_manifest("execution-123")

    assert str(exc_info.value) == (
        f"Unsupported workflow result manifest version (schema_version={version!r}); expected '1.0'"
    )


def test_manifest_download_uses_fetched_manifest(tmp_path, capsys):
    first_payload = b"bytes from the first manifest\n"
    second_payload = b"bytes from a changed execution\n"
    first_key = "runs/execution-123/first.csv"
    second_key = "runs/execution-123/second.csv"
    first_manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": first_key,
                "sha256": hashlib.sha256(first_payload).hexdigest(),
                "size": len(first_payload),
            }
        ],
    }
    second_manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": second_key,
                "sha256": hashlib.sha256(second_payload).hexdigest(),
                "size": len(second_payload),
            }
        ],
    }
    http = MagicMock()
    http.get.side_effect = [first_manifest, second_manifest]
    files = MagicMock()
    files.download_file.side_effect = lambda key, *, dest, **_kwargs: dest.write_bytes(
        first_payload if key == first_key else second_payload
    )
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = _cmd_manifest(
        WorkflowClient(parent),
        Namespace(execution_id="execution-123", download=str(destination), as_json=True),
    )

    assert result == 0
    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/execution-123/manifest",
        timeout=17,
    )
    files.download_file.assert_called_once_with(
        first_key,
        dest=_TemporarySiblingPath(destination / first_key),
        bucket="project-output",
        transfer="relay",
        expected_sha256=hashlib.sha256(first_payload).hexdigest(),
    )
    assert (destination / first_key).read_bytes() == first_payload
    assert not (destination / second_key).exists()
    assert json.loads(capsys.readouterr().out)["downloaded_files"] == [str(destination / first_key)]


def test_download_result_outputs_uses_native_output_keys(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/execution-123/results/result.csv",
            },
            {
                "bucket": "shared-output",
                "key": "runs/execution-123/plots/summary.png",
            },
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    expected = [destination / output["key"] for output in manifest["outputs"]]
    assert result == expected
    assert files.download_file.call_args_list == [
        call(
            output["key"],
            dest=_TemporarySiblingPath(path),
            bucket=output["bucket"],
            transfer="relay",
        )
        for output, path in zip(manifest["outputs"], expected)
    ]
    assert all(path.parent.is_dir() for path in expected)
    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/execution-123/manifest",
        timeout=17,
    )


@pytest.mark.parametrize(
    "keys",
    [
        ("runs/execution-123/result.csv", "runs/execution-123/result.csv"),
        ("runs/execution-123/results", "runs/execution-123/results/result.csv"),
        ("runs/execution-123/results/result.csv", "runs/execution-123/results"),
    ],
    ids=["duplicate", "parent-directory", "child-before-parent"],
)
def test_download_result_outputs_rejects_colliding_destination_paths(tmp_path, keys):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [{"bucket": "project-output", "key": key} for key in keys],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="destination paths collide"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_result_outputs_rejects_mismatched_execution_id(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-456",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-456/result.csv"},
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="execution_id mismatch"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_result_outputs_rejects_mismatched_supplied_manifest(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-456",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-456/result.csv"},
        ],
    }
    http = MagicMock()
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(b"stale")
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="execution_id mismatch"):
        WorkflowClient(parent).download_result_outputs(
            "execution-123", destination, manifest=manifest
        )

    http.get.assert_not_called()
    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_result_outputs_rejects_supplied_manifest_without_execution_id(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-123/result.csv"},
        ],
    }
    http = MagicMock()
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(b"stale")
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="execution_id mismatch"):
        WorkflowClient(parent).download_result_outputs(
            "execution-123", destination, manifest=manifest
        )

    http.get.assert_not_called()
    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_result_outputs_uses_valid_supplied_manifest_without_refetch(tmp_path):
    payload = b"native result\n"
    key = "runs/execution-123/result.csv"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [{"bucket": "project-output", "key": key}],
    }
    http = MagicMock()
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = WorkflowClient(parent).download_result_outputs(
        "execution-123", destination, manifest=manifest
    )

    assert result == [destination / key]
    assert (destination / key).read_bytes() == payload
    http.get.assert_not_called()


def test_download_result_outputs_rejects_non_list_outputs(tmp_path):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": {
            "result.csv": {
                "bucket": "project-output",
                "key": "runs/execution-123/result.csv",
            }
        },
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="outputs must be a list"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    files.download_file.assert_not_called()
    assert not destination.exists()


def test_get_result_manifest_rejects_non_object_output():
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [None],
    }
    http = MagicMock()
    http.get.return_value = manifest
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
    )

    with pytest.raises(R4Error, match="output entries must be objects"):
        WorkflowClient(parent).get_result_manifest("execution-123")


def test_download_result_outputs_verifies_sha256_and_size(tmp_path):
    payload = b"verified native output\n"
    digest = hashlib.sha256(payload).hexdigest()
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "sha256": digest,
                "size": len(payload),
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [destination / key]
    assert result[0].read_bytes() == payload
    files.download_file.assert_called_once_with(
        key,
        dest=_TemporarySiblingPath(destination / key),
        bucket="project-output",
        transfer="relay",
        expected_sha256=digest,
    )
    http.get.assert_called_once_with(
        "https://gateway.example/gw/workflows/executions/execution-123/manifest",
        timeout=17,
    )


def test_download_result_outputs_redownloads_size_only_existing_output(tmp_path):
    payload = b"fresh native output\n"
    stale = b"stale native output\n"
    assert len(stale) == len(payload)
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "size": len(payload),
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"
    target = destination / key
    target.parent.mkdir(parents=True)
    target.write_bytes(stale)

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [target]
    files.download_file.assert_called_once_with(
        key,
        dest=_TemporarySiblingPath(target),
        bucket="project-output",
        transfer="relay",
    )
    assert target.read_bytes() == payload


def test_download_result_outputs_verifies_declared_sha256(tmp_path):
    payload = b"verified native output\n"
    digest = hashlib.sha256(payload).hexdigest()
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "checksum": {
                    "algorithm": "sha256",
                    "value": digest,
                    "state": "verified",
                },
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [destination / key]
    files.download_file.assert_called_once_with(
        key,
        dest=_TemporarySiblingPath(destination / key),
        bucket="project-output",
        transfer="relay",
        expected_sha256=digest,
    )


def test_download_result_outputs_verifies_declared_sha512(tmp_path):
    payload = b"verified native output with SHA-512\n"
    digest = hashlib.sha512(payload).hexdigest()
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "checksum": {
                    "algorithm": "sha512",
                    "value": digest,
                    "state": "verified",
                },
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [destination / key]
    assert result[0].read_bytes() == payload
    files.download_file.assert_called_once_with(
        key,
        dest=_TemporarySiblingPath(destination / key),
        bucket="project-output",
        transfer="relay",
    )

    manifest["outputs"][0]["checksum"]["value"] = "0" * 128
    mismatch_destination = tmp_path / "mismatch-downloads"
    with pytest.raises(R4Error, match="sha512 mismatch"):
        WorkflowClient(parent).download_result_outputs("execution-123", mismatch_destination)

    assert files.download_file.call_count == 2
    files.download_file.assert_called_with(
        key,
        dest=_TemporarySiblingPath(mismatch_destination / key),
        bucket="project-output",
        transfer="relay",
    )


def test_download_result_outputs_skips_existing_verified_output(tmp_path):
    payload = b"already downloaded native output\n"
    digest = hashlib.sha256(payload).hexdigest()
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "sha256": digest,
                "size": len(payload),
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"
    target = destination / key
    target.parent.mkdir(parents=True)
    target.write_bytes(payload)

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [target]
    assert target.read_bytes() == payload
    files.download_file.assert_not_called()


def _write_local_outputs(destination, keys, contents):
    for name, content in contents.items():
        target = destination / keys[name]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)


def test_download_result_outputs_resumes_mixed_batch(tmp_path):
    keys = {
        name: f"runs/execution-123/{name}.bin"
        for name in ("verified", "corrupt", "missing", "unverified")
    }
    payloads = {
        keys["verified"]: b"verified local output\n",
        keys["corrupt"]: b"replacement for partial output\n",
        keys["missing"]: b"newly downloaded output\n",
        keys["unverified"]: b"replacement without declared integrity\n",
    }
    outputs = [
        {
            "bucket": "project-output",
            "key": keys[name],
            "sha256": hashlib.sha256(payloads[keys[name]]).hexdigest(),
            "size": len(payloads[keys[name]]),
        }
        for name in ("verified", "corrupt", "missing")
    ]
    outputs.append({"bucket": "project-output", "key": keys["unverified"]})
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": outputs,
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()

    def download(key, *, dest, **_kwargs):
        dest.write_bytes(payloads[key])

    files.download_file.side_effect = download
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"
    _write_local_outputs(
        destination,
        keys,
        {
            "verified": payloads[keys["verified"]],
            "corrupt": b"partial",
            "unverified": b"untrusted local content",
        },
    )

    result = WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert result == [destination / output["key"] for output in outputs]
    expected_calls = [
        call(
            keys[name],
            dest=_TemporarySiblingPath(destination / keys[name]),
            bucket="project-output",
            transfer="relay",
            expected_sha256=hashlib.sha256(payloads[keys[name]]).hexdigest(),
        )
        for name in ("corrupt", "missing")
    ] + [
        call(
            keys["unverified"],
            dest=_TemporarySiblingPath(destination / keys["unverified"]),
            bucket="project-output",
            transfer="relay",
        )
    ]
    assert files.download_file.call_args_list == expected_calls
    assert all((destination / key).read_bytes() == content for key, content in payloads.items())


def test_download_result_outputs_rejects_sha256_mismatch(tmp_path):
    payload = b"downloaded bytes"
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "sha256": "0" * 64,
                "size": len(payload),
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )

    with pytest.raises(R4Error, match="sha256 mismatch"):
        WorkflowClient(parent).download_result_outputs("execution-123", tmp_path / "downloads")

    files.download_file.assert_called_once()
    http.get.assert_called_once()


def test_download_result_outputs_preserves_existing_file_when_verification_fails(tmp_path):
    expected = b"good bytes"
    downloaded = b"evil bytes"
    original = b"original bytes"
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "sha256": hashlib.sha256(expected).hexdigest(),
                "size": len(expected),
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(downloaded)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"
    target = destination / key
    target.parent.mkdir(parents=True)
    target.write_bytes(original)

    with pytest.raises(R4Error, match="sha256 mismatch"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert target.read_bytes() == original
    temporary = files.download_file.call_args.kwargs["dest"]
    assert temporary != target
    assert temporary.parent == target.parent
    assert not temporary.exists()
    assert list(target.parent.iterdir()) == [target]


def test_download_result_outputs_cleans_nested_partial_after_stream_failure(tmp_path, monkeypatch):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": "runs/execution-123/result.bin",
                "size": 4,
                "sha256": "0" * 64,
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    config = SimpleNamespace(
        gateway_url="https://gateway.example",
        timeout=17,
        connect_timeout=5.0,
        verify_ssl=True,
        bound_source="test-source",
    )
    files = FilesClient(config=config)
    response = MagicMock()
    response.status_code = 200

    def fail_stream(*args, **kwargs):
        yield b"partial"
        raise httpx.ReadError("stream interrupted")

    response.iter_bytes.side_effect = fail_stream
    http_client = MagicMock()
    http_client.__enter__.return_value = http_client
    http_client.stream.return_value.__enter__.return_value = response
    monkeypatch.setattr(files._http, "_client", lambda timeout: http_client)
    monkeypatch.setattr(files, "_prefix", "/gw")
    parent = SimpleNamespace(config=config, http=http, files=files)
    destination = tmp_path / "downloads"
    target = destination / "runs/execution-123/result.bin"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"original bytes")

    with pytest.raises(R4Error, match="stream interrupted"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    assert target.read_bytes() == b"original bytes"
    assert list(destination.rglob("*.part*")) == []


def test_download_result_outputs_rejects_size_mismatch(tmp_path):
    payload = b"downloaded bytes"
    key = "runs/execution-123/result.bin"
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {
                "bucket": "project-output",
                "key": key,
                "sha256": hashlib.sha256(payload).hexdigest(),
                "size": len(payload) + 1,
            }
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.write_bytes(payload)
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )

    with pytest.raises(R4Error, match="size mismatch"):
        WorkflowClient(parent).download_result_outputs("execution-123", tmp_path / "downloads")

    files.download_file.assert_called_once()
    http.get.assert_called_once()


@pytest.mark.parametrize(
    "unsafe_key",
    ["/absolute/output.csv", "../escape.csv"],
    ids=["absolute", "parent-traversal"],
)
def test_download_result_outputs_rejects_unsafe_keys_before_downloading(tmp_path, unsafe_key):
    manifest = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-123/result.csv"},
            {"bucket": "shared-output", "key": unsafe_key},
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )

    with pytest.raises(R4Error, match="escapes the download destination"):
        WorkflowClient(parent).download_result_outputs("execution-123", tmp_path / "downloads")

    files.download_file.assert_not_called()


def test_download_result_outputs_rejects_unsupported_manifest_version(tmp_path):
    manifest = {
        "schema_version": "2.0",
        "execution_id": "execution-123",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-123/result.csv"},
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="Unsupported workflow result manifest version"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_result_outputs_rejects_missing_manifest_version(tmp_path):
    manifest = {
        "execution_id": "execution-123",
        "outputs": [
            {"bucket": "project-output", "key": "runs/execution-123/result.csv"},
        ],
    }
    http = MagicMock()
    http.get.return_value = manifest
    files = MagicMock()
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    destination = tmp_path / "downloads"

    with pytest.raises(R4Error, match="schema_version=None"):
        WorkflowClient(parent).download_result_outputs("execution-123", destination)

    files.download_file.assert_not_called()
    assert not destination.exists()
