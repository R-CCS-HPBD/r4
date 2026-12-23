"""Hermetic end-to-end acceptance evidence for resumable intake pushes (D-76)."""

from __future__ import annotations

import hashlib
import json
import time
from argparse import ArgumentParser, Namespace
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any, BinaryIO, Iterable
from unittest.mock import Mock, patch

import pytest

from r4._cli import intake
from r4._cli.intake import IntakeCommand
from r4._cli.intake_push import push_entry

_BUCKET = "bucket"
_BATCH = "batch-acceptance"
_UPLOAD_ID = "upload-acceptance"
_PART_SIZE = 4


class _StatefulFilesClient:
    """Small server double retaining one manifest and its accepted parts."""

    def __init__(self) -> None:
        self.manifest: dict[str, Any] | None = None
        self.received: dict[int, bytes] = {}
        self.created: list[dict[str, Any]] = []
        self.upload_attempts: list[tuple[str, int, bytes, str]] = []
        self.completed: list[str] = []
        self.state_requests: list[str] = []
        self.state_observations: list[str] = []
        self.received_requests: list[str] = []
        self.lookup_calls: list[dict[str, Any]] = []
        self.manifest_lists: list[tuple[str, str, str]] = []
        self.interrupt = True
        self.verdicts = iter(("verifying", "verified"))

    def lookup_uploads(
        self,
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str = "root",
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        self.lookup_calls.append(
            {
                "bucket": bucket,
                "files": [dict(entry) for entry in files],
                "root_label": root_label,
                "batch_id": batch_id,
            }
        )
        state = "absent"
        if self.manifest is not None:
            state = "present_verified" if self.manifest["status"] == "verified" else "in_progress"
        items = []
        for entry in files:
            item = {"rel_path": entry["path"], "state": state, "size": None, "sha256": None}
            if state == "present_verified":
                item.update(size=entry["size"], sha256=entry["sha256"])
            items.append(item)
        return {"items": items}

    def list_upload_manifests(
        self, bucket: str, *, prefix: str = "", status: str = "uploading"
    ) -> dict[str, Any]:
        self.manifest_lists.append((bucket, prefix, status))
        manifests = []
        if self.manifest is not None and self.manifest["status"] == status:
            manifests.append(dict(self.manifest))
        return {"manifests": manifests}

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        metadata = dict(metadata)
        self.created.append(metadata)
        self.manifest = {"manifest_id": _UPLOAD_ID, "status": "uploading", **metadata}
        return {"status": "created", "manifest": dict(self.manifest)}

    def get_received_parts(self, upload_id: str) -> list[int]:
        self.received_requests.append(upload_id)
        return sorted(self.received)

    def upload_part(
        self,
        upload_id: str,
        part_number: int,
        body: Iterable[bytes] | BinaryIO,
        *,
        sha256: str,
    ) -> dict[str, str]:
        content = body.read() if hasattr(body, "read") else b"".join(body)
        self.upload_attempts.append((upload_id, part_number, content, sha256))
        if self.interrupt and part_number == 2:
            self.interrupt = False
            raise RuntimeError("interrupted after an accepted part")
        self.received[part_number] = content
        return {"status": "ok"}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.completed.append(upload_id)
        assert self.manifest is not None
        self.manifest["status"] = "verifying"
        return {"status": "verifying", "manifest": dict(self.manifest)}

    def get_upload_state(self, upload_id: str) -> dict[str, Any]:
        self.state_requests.append(upload_id)
        assert self.manifest is not None
        self.manifest["status"] = next(self.verdicts)
        self.state_observations.append(self.manifest["status"])
        return {
            "manifest": {
                **self.manifest,
                "received_parts": sorted(self.received),
            }
        }


def _push_args(root: Path) -> Namespace:
    parser = ArgumentParser()
    IntakeCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(
        [
            "intake",
            "push",
            str(root),
            "--bucket",
            _BUCKET,
            "--batch",
            _BATCH,
            "--json",
        ]
    )


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _assert_interrupted(
    client: _StatefulFilesClient,
    output: dict[str, Any],
    content: bytes,
    path: Path,
    digest: str,
) -> None:
    assert output["files"] == [
        {"path": "data.bin", "status": "failed: interrupted after an accepted part"}
    ]
    assert client.created == [
        {
            "bucket": _BUCKET,
            "key": "intake/local/inputs/data.bin",
            "size": len(content),
            "sha256_declared": digest,
            "client_relpath": "data.bin",
            "root_label": "inputs",
            "client_mtime": path.lstat().st_mtime,
            "batch_id": _BATCH,
        }
    ]
    assert client.received == {1: b"abcd"}
    assert client.upload_attempts == [
        (_UPLOAD_ID, 1, b"abcd", _digest(b"abcd")),
        (_UPLOAD_ID, 2, b"efgh", _digest(b"efgh")),
    ]
    assert client.completed == []
    assert client.state_requests == []


def _assert_resumed(client: _StatefulFilesClient, output: dict[str, Any], sleep: Any) -> None:
    assert output["files"] == [{"path": "data.bin", "status": "verified"}]
    assert client.received == {1: b"abcd", 2: b"efgh", 3: b"ij"}
    assert client.upload_attempts[2:] == [
        (_UPLOAD_ID, 2, b"efgh", _digest(b"efgh")),
        (_UPLOAD_ID, 3, b"ij", _digest(b"ij")),
    ]
    assert client.received_requests == [_UPLOAD_ID, _UPLOAD_ID]
    assert client.completed == [_UPLOAD_ID]
    assert client.state_requests == [_UPLOAD_ID, _UPLOAD_ID]
    assert client.state_observations == ["verifying", "verified"]
    sleep.assert_called_once_with(intake._VERIFY_POLL_INTERVAL_SECONDS)


def _assert_verified_reuse(
    client: _StatefulFilesClient, output: dict[str, Any], before_reuse: tuple[int, ...]
) -> None:
    assert output["files"] == [{"path": "data.bin", "status": "present_verified"}]
    assert (
        len(client.created),
        len(client.upload_attempts),
        len(client.completed),
        len(client.received_requests),
        len(client.state_requests),
    ) == before_reuse


def _assert_batch_identity(
    client: _StatefulFilesClient, path: Path, content: bytes, digest: str
) -> None:
    assert path.read_bytes() == content
    manifest = client.manifest
    assert manifest is not None
    assert (manifest["batch_id"], manifest["sha256_declared"]) == (_BATCH, digest)
    assert (
        [call["batch_id"] for call in client.lookup_calls],
        [call["files"][0]["sha256"] for call in client.lookup_calls],
        [call["root_label"] for call in client.lookup_calls],
    ) == ([_BATCH] * 3, [digest] * 3, ["inputs"] * 3)


def _assert_one_manifest(client: _StatefulFilesClient) -> None:
    assert len(client.created) == 1
    assert len(client.upload_attempts) == 4
    assert client.completed == [_UPLOAD_ID]


def _assert_status(
    command: IntakeCommand,
    args: Namespace,
    capsys: pytest.CaptureFixture[str],
    client: _StatefulFilesClient,
    state: str,
    received_parts: str,
) -> None:
    assert command.handle(args) == 0
    assert capsys.readouterr().out == (
        f"Upload: {_UPLOAD_ID}\nState: {state}\nReceived parts: {received_parts}\n"
    )
    assert client.manifest is not None
    assert client.manifest["status"] == state
    assert len(client.created) == 1


def _assert_resumed_status(
    command: IntakeCommand,
    args: Namespace,
    capsys: pytest.CaptureFixture[str],
    client: _StatefulFilesClient,
    clock: SimpleNamespace,
) -> None:
    assert command.handle(args) == 0
    resumed = json.loads(capsys.readouterr().out)
    assert resumed["files"] == [{"path": "data.bin", "status": "verified"}]
    assert client.state_observations == ["uploading", "verifying", "verified"]
    clock.sleep.assert_called_once_with(intake._VERIFY_POLL_INTERVAL_SECONDS)


def test_interrupted_push_resumes_polls_and_skips_verified_batch(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    content = b"abcdefghij"
    path = root / "data.bin"
    path.write_bytes(content)
    digest = _digest(content)
    client = _StatefulFilesClient()
    command = IntakeCommand()
    args = _push_args(root)
    # The module's own clock: patching time.sleep itself counts other threads' sleeps.
    clock = SimpleNamespace(monotonic=time.monotonic, sleep=Mock())

    with (
        patch("r4._cli.intake.FilesClient", return_value=client),
        patch("r4._cli.intake.push_entry", new=partial(push_entry, part_size=_PART_SIZE)),
        patch("r4._cli.intake.time", clock),
    ):
        assert command.handle(args) == 1
        _assert_interrupted(client, json.loads(capsys.readouterr().out), content, path, digest)

        assert command.handle(args) == 0
        _assert_resumed(client, json.loads(capsys.readouterr().out), clock.sleep)

        before_reuse = (
            len(client.created),
            len(client.upload_attempts),
            len(client.completed),
            len(client.received_requests),
            len(client.state_requests),
        )
        assert command.handle(args) == 0
        _assert_verified_reuse(client, json.loads(capsys.readouterr().out), before_reuse)

    _assert_batch_identity(client, path, content, digest)
    _assert_one_manifest(client)


def test_interrupted_push_status_reads_the_same_durable_manifest(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    content = b"abcdefghij"
    path = root / "data.bin"
    path.write_bytes(content)
    digest = _digest(content)
    client = _StatefulFilesClient()
    # Status and polling share get_upload_state in this double; include the
    # interrupted status read in its deterministic verification sequence.
    client.verdicts = iter(("uploading", "verifying", "verified", "verified"))
    command = IntakeCommand()
    args = _push_args(root)
    status_args = Namespace(intake_command="status", upload_id=_UPLOAD_ID, json=False)
    clock = SimpleNamespace(monotonic=time.monotonic, sleep=Mock())

    with (
        patch("r4._cli.intake.FilesClient", return_value=client),
        patch("r4._cli.intake.push_entry", new=partial(push_entry, part_size=_PART_SIZE)),
        patch("r4._cli.intake.time", clock),
    ):
        assert command.handle(args) == 1
        _assert_interrupted(client, json.loads(capsys.readouterr().out), content, path, digest)

        _assert_status(command, status_args, capsys, client, "uploading", "1")
        _assert_resumed_status(command, args, capsys, client, clock)

        before_reuse = (
            len(client.created),
            len(client.upload_attempts),
            len(client.completed),
            len(client.received_requests),
            len(client.state_requests),
        )
        assert command.handle(args) == 0
        _assert_verified_reuse(client, json.loads(capsys.readouterr().out), before_reuse)

        _assert_status(command, status_args, capsys, client, "verified", "1, 2, 3")
        assert client.state_requests == [_UPLOAD_ID] * 4

    _assert_batch_identity(client, path, content, digest)
    _assert_one_manifest(client)
