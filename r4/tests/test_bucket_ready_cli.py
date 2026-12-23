"""Tests for the ``r4 bucket ready`` command."""

from __future__ import annotations

import argparse
import json
from argparse import Namespace
from typing import Any

from r4._cli.bucket import BucketCommand, cmd_bucket


class FakeFilesClient:
    """Return a native data-ready response and record each submission."""

    response = {
        "request_id": "request-123",
        "job_id": "job-456",
        "server_extension": {"retained": ["unchanged"]},
    }
    calls: list[tuple[str, list[dict[str, Any]]]] = []

    def data_ready(self, bucket: str, objects: list[dict[str, Any]]) -> dict[str, Any]:
        self.calls.append((bucket, objects))
        return self.response


def _parse_ready(*arguments: str) -> Namespace:
    parser = argparse.ArgumentParser()
    BucketCommand().register(parser.add_subparsers())
    return parser.parse_args(["bucket", "ready", *arguments])


def test_ready_prints_request_and_job_identity(monkeypatch, capsys) -> None:
    FakeFilesClient.calls = []
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)
    args = _parse_ready(
        "lab/input data",
        "--key",
        "inputs/already uploaded.txt",
        "--size",
        "42",
        "--sha256",
        "a" * 64,
    )

    assert cmd_bucket(args) == 0

    assert FakeFilesClient.calls == [
        (
            "lab/input data",
            [{"key": "inputs/already uploaded.txt", "size": 42, "sha256": "a" * 64}],
        )
    ]
    captured = capsys.readouterr()
    assert "request_id: request-123" in captured.out
    assert "job_id: job-456" in captured.out
    assert captured.err == ""


def test_ready_json_preserves_the_native_response(monkeypatch, capsys) -> None:
    FakeFilesClient.calls = []
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)

    code = cmd_bucket(
        Namespace(
            bucket_command="ready",
            bucket="lab/input data",
            key=["input.txt"],
            size=[42],
            sha256=["b" * 64],
            json=True,
        )
    )

    assert code == 0
    assert json.loads(capsys.readouterr().out) == FakeFilesClient.response


def test_ready_pairs_repeated_declarations_by_index(monkeypatch, capsys) -> None:
    FakeFilesClient.calls = []
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)
    args = _parse_ready(
        "bucket",
        "--key",
        "first.txt",
        "--size",
        "1",
        "--sha256",
        "c" * 64,
        "--key",
        "second.txt",
        "--size",
        "2",
        "--sha256",
        "d" * 64,
    )

    assert cmd_bucket(args) == 0
    assert FakeFilesClient.calls[0][1] == [
        {"key": "first.txt", "size": 1, "sha256": "c" * 64},
        {"key": "second.txt", "size": 2, "sha256": "d" * 64},
    ]
    capsys.readouterr()


def test_ready_rejects_unpaired_declarations(monkeypatch, capsys) -> None:
    FakeFilesClient.calls = []
    monkeypatch.setattr("r4._cli.bucket.FilesClient", FakeFilesClient)

    code = cmd_bucket(
        Namespace(
            bucket_command="ready",
            bucket="bucket",
            key=["first.txt", "second.txt"],
            size=[1],
            sha256=["a" * 64],
            json=False,
        )
    )

    captured = capsys.readouterr()
    assert code == 2
    assert FakeFilesClient.calls == []
    assert "one --key, --size, and --sha256 per object" in captured.err


def test_ready_returns_one_on_a_gateway_failure(monkeypatch, capsys) -> None:
    class FailingFilesClient:
        def data_ready(self, bucket: str, objects: list[dict[str, Any]]) -> dict[str, Any]:
            raise RuntimeError("gateway unavailable")

    monkeypatch.setattr("r4._cli.bucket.FilesClient", FailingFilesClient)

    code = cmd_bucket(
        Namespace(
            bucket_command="ready",
            bucket="bucket",
            key=["input.txt"],
            size=[42],
            sha256=["a" * 64],
            json=False,
        )
    )

    captured = capsys.readouterr()
    assert code == 1
    assert captured.out == ""
    assert "Ready failed: gateway unavailable" in captured.err
