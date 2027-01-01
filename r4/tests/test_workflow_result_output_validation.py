"""Native result-output location validation in the Python workflow client."""

import hashlib
from types import SimpleNamespace
from unittest.mock import ANY, MagicMock

import pytest

from r4.errors import R4Error
from r4.workflows import WorkflowClient


def _client_with_output(output, files):
    http = MagicMock()
    http.get.return_value = {
        "schema_version": "1.0",
        "execution_id": "execution-123",
        "outputs": [output],
    }
    parent = SimpleNamespace(
        config=SimpleNamespace(gateway_url="https://gateway.example", timeout=17),
        http=http,
        files=files,
    )
    return WorkflowClient(parent)


@pytest.mark.parametrize(
    ("output", "field"),
    [
        ({"bucket": "project-output"}, "key"),
        ({"bucket": "project-output", "key": ""}, "key"),
        ({"key": "runs/execution-123/result.csv"}, "bucket"),
        ({"bucket": "", "key": "runs/execution-123/result.csv"}, "bucket"),
    ],
    ids=["missing-key", "empty-key", "missing-bucket", "empty-bucket"],
)
def test_download_rejects_missing_output_location(tmp_path, output, field):
    files = MagicMock()
    client = _client_with_output(output, files)
    destination = tmp_path / "downloads"
    message = f"Malformed workflow result manifest: output location {field}"

    with pytest.raises(R4Error, match=message) as exc_info:
        client.download_result_outputs("execution-123", destination)

    assert "must be a non-empty string" in str(exc_info.value)
    files.download_file.assert_not_called()
    assert not destination.exists()


def test_download_accepts_valid_output_location(tmp_path):
    payload = b"native result\n"
    key = "runs/execution-123/result.csv"
    output = {
        "bucket": "project-output",
        "key": key,
        "sha256": hashlib.sha256(payload).hexdigest(),
        "size": len(payload),
    }
    files = MagicMock()

    def download(_key, *, dest, **_kwargs):
        dest.write_bytes(payload)

    files.download_file.side_effect = download
    client = _client_with_output(output, files)
    destination = tmp_path / "downloads"

    downloaded = client.download_result_outputs("execution-123", destination)

    target = destination / key
    assert downloaded == [target]
    assert target.read_bytes() == payload
    files.download_file.assert_called_once_with(
        key,
        dest=ANY,
        bucket="project-output",
        transfer="relay",
        expected_sha256=output["sha256"],
    )
