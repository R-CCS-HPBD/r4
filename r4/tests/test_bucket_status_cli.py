"""Tests for the ``r4 bucket status`` command."""

from __future__ import annotations

import argparse
import json
from argparse import Namespace

from r4._cli.bucket import BucketCommand, cmd_bucket


class FakeFilesClient:
    """A native bucket-status response and the bucket passed to the client."""

    response = {
        "bucket": "lab/input data",
        "pipeline_configured": True,
        "status": "Running",
        "objects_indexed": 3,
        "server_extension": {"retained": ["unchanged"]},
    }
    calls: list[str] = []

    def bucket_status(self, bucket: str) -> dict:
        self.calls.append(bucket)
        return self.response


def test_status_prints_pipeline_and_object_counts(monkeypatch, capsys) -> None:
    FakeFilesClient.calls = []
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)

    code = cmd_bucket(Namespace(bucket_command="status", bucket="lab/input data", json=False))

    captured = capsys.readouterr()
    assert code == 0
    assert FakeFilesClient.calls == ["lab/input data"]
    assert "Running" in captured.out
    assert "objects_indexed: 3" in captured.out
    assert captured.err == ""


def test_status_json_preserves_the_native_response(monkeypatch, capsys) -> None:
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)

    code = cmd_bucket(Namespace(bucket_command="status", bucket="lab/input data", json=True))

    assert code == 0
    assert json.loads(capsys.readouterr().out) == FakeFilesClient.response


def test_status_returns_one_on_a_gateway_failure(monkeypatch, capsys) -> None:
    class FailingFilesClient:
        def bucket_status(self, bucket: str) -> dict:
            raise RuntimeError("gateway unavailable")

    monkeypatch.setattr("r4._cli.bucket.FilesClient", FailingFilesClient)

    code = cmd_bucket(Namespace(bucket_command="status", bucket="lab/input data", json=False))

    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert "Status failed: gateway unavailable" in captured.err


def test_status_parser_accepts_bucket_and_json() -> None:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers()
    BucketCommand().register(subparsers)

    args = parser.parse_args(["bucket", "status", "lab/input data", "--json"])

    assert args.bucket_command == "status"
    assert args.bucket == "lab/input data"
    assert args.json is True
