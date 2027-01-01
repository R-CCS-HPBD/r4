"""Batch identity checks for direct resumable intake uploads."""

from __future__ import annotations

import hashlib
import json
import os
from argparse import ArgumentParser
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

import r4._cli.intake_push as intake_push
from r4._cli import intake
from r4._cli.intake_push import push_entry
from r4.config import Config
from r4.files import FilesClient


def _intake_args(*argv: str) -> Any:
    parser = ArgumentParser()
    intake.IntakeCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["intake", *argv])


class _RouterS3:
    def __init__(self) -> None:
        self.parts: list[int] = []

    def create_multipart_upload(self, **_kwargs: Any) -> dict[str, str]:
        return {"UploadId": "s3-upload-1"}

    def upload_part(self, *, PartNumber: int, Body: Any, **_kwargs: Any) -> dict[str, str]:
        Body.read()
        self.parts.append(PartNumber)
        return {"ETag": f"etag-{PartNumber}"}

    def complete_multipart_upload(self, **_kwargs: Any) -> dict[str, str]:
        return {"ETag": "final-etag"}


class _RouterFilesClient(FilesClient):
    def __init__(self, router: Any, store: Any, *, kill_after: int | None = None) -> None:
        super().__init__(
            Config(
                gateway_url="http://umrs.test",
                api_key="test-key",
                project_id="project",
                umrs_username="alice",
            )
        )
        self._prefix = "/umrs"
        self._router = router
        self._http._client = self._client
        self._store = store
        self._kill_after = kill_after
        self.sent_parts: list[int] = []
        self.verification_polls = 0

    def _client(self, _timeout: float | None = None) -> Any:
        return self._router

    def upload_part(
        self, upload_id: str, part_number: int, body: Any, *, sha256: str
    ) -> dict[str, Any]:
        result = super().upload_part(upload_id, part_number, body, sha256=sha256)
        self.sent_parts.append(part_number)
        if self._kill_after == part_number:
            raise RuntimeError("simulated killed push")
        return result

    def get_upload_state(self, upload_id: str) -> dict[str, Any]:
        state = super().get_upload_state(upload_id)
        manifest = state.get("manifest", {})
        if manifest.get("status") == "verifying":
            self.verification_polls += 1
            if self.verification_polls == 1:
                self._store.transition(upload_id, "verifying", status="verified")
        return state


class _FakeUploadClient:
    def __init__(self, *, received: list[int] | None = None) -> None:
        self.received = list(received or [])
        self.created: list[dict[str, Any]] = []
        self.state_requests: list[str] = []
        self.parts: list[tuple[str, int, bytes, str]] = []
        self.completed: list[str] = []

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        self.created.append(dict(metadata))
        return {"status": "ok", "manifest": {"manifest_id": "upload-1", **metadata}}

    def get_received_parts(self, upload_id: str) -> list[int]:
        self.state_requests.append(upload_id)
        return list(self.received)

    def upload_part(
        self, upload_id: str, part_number: int, body: Any, *, sha256: str
    ) -> dict[str, Any]:
        content = b"".join(body)
        self.parts.append((upload_id, part_number, content, sha256))
        self.received.append(part_number)
        return {"part_number": part_number}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.completed.append(upload_id)
        return {"status": "ok", "manifest": {"manifest_id": upload_id, "status": "assembled"}}


class _BatchResumeState:
    def __init__(self) -> None:
        self.manifest: dict[str, Any] | None = None
        self.received: list[int] = []
        self.uploads: list[int] = []
        self.created: list[dict[str, Any]] = []
        self.completed: list[str] = []
        self.lookup_batches: list[str | None] = []


class _BatchResumeClient:
    """Offline upload service whose manifest and received parts survive clients."""

    def __init__(
        self, state: _BatchResumeState | None = None, *, interrupt_after: int | None = None
    ) -> None:
        self.state = state or _BatchResumeState()
        self.interrupt_after = interrupt_after
        self.sent_parts: list[int] = []

    def lookup_uploads(
        self,
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str,
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        self.state.lookup_batches.append(batch_id)
        upload_state = "in_progress" if self.state.manifest is not None else "absent"
        return {
            "items": [
                {
                    "rel_path": entry["path"],
                    "state": upload_state,
                    "size": entry["size"],
                    "sha256": entry["sha256"],
                }
                for entry in files
            ]
        }

    def list_upload_manifests(self, bucket: str, *, prefix: str, status: str) -> dict[str, Any]:
        manifest = self.state.manifest
        if manifest is None or manifest["status"] != status:
            return {"manifests": []}
        return {"manifests": [dict(manifest)]}

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        if self.state.manifest is not None:
            raise RuntimeError("resume created a second manifest")
        self.state.created.append(dict(metadata))
        self.state.manifest = {
            "manifest_id": "upload-1",
            "status": "uploading",
            **metadata,
        }
        return {"status": "ok", "manifest": dict(self.state.manifest)}

    def get_received_parts(self, upload_id: str) -> list[int]:
        return list(self.state.received)

    def upload_part(
        self, upload_id: str, part_number: int, body: Any, *, sha256: str
    ) -> dict[str, Any]:
        content = b"".join(body)
        self.sent_parts.append(part_number)
        self.state.uploads.append(part_number)
        self.state.received.append(part_number)
        if self.interrupt_after == part_number:
            raise RuntimeError("simulated interrupted batch upload")
        return {"part_number": part_number, "sha256": sha256, "size": len(content)}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.state.completed.append(upload_id)
        assert self.state.manifest is not None
        self.state.manifest["status"] = "verified"
        return {"status": "verified", "manifest": dict(self.state.manifest)}


def _resume_inputs(tmp_path: Path, batch_id: str) -> tuple[Path, dict[str, Any], dict[str, Any]]:
    root = tmp_path / "inputs"
    root.mkdir()
    content = b"abcdefghij"
    (root / "data.bin").write_bytes(content)
    digest = hashlib.sha256(content).hexdigest()
    entry = {"path": "data.bin", "size": len(content), "sha256": digest}
    manifest = {
        "manifest_id": "resume-1",
        "bucket": "bucket",
        "key": "intake/local/inputs/data.bin",
        "client_relpath": "data.bin",
        "root_label": "inputs",
        "status": "uploading",
        "size": len(content),
        "sha256_declared": digest,
        "batch_id": batch_id,
    }
    return root, entry, manifest


def test_push_entry_rejects_resume_from_another_batch(tmp_path: Path) -> None:
    root, entry, manifest = _resume_inputs(tmp_path, "batch-old")
    client = _FakeUploadClient(received=[1])

    with pytest.raises(ValueError, match="batch_id"):
        push_entry(
            client,
            root,
            entry,
            "bucket",
            batch_id="batch-new",
            resume_manifest=manifest,
            part_size=4,
        )

    assert client.created == []
    assert client.state_requests == []
    assert client.parts == []
    assert client.completed == []


def test_push_entry_rejects_changed_content_before_resuming(tmp_path: Path) -> None:
    root, entry, manifest = _resume_inputs(tmp_path, "batch-new")
    (root / "data.bin").write_bytes(b"ABCDEFGHIJ")
    client = _FakeUploadClient(received=[1, 2, 3])

    with pytest.raises(ValueError, match="local file content changed"):
        push_entry(
            client,
            root,
            entry,
            "bucket",
            batch_id="batch-new",
            resume_manifest=manifest,
            part_size=4,
        )

    assert client.created == []
    assert client.state_requests == []
    assert client.parts == []
    assert client.completed == []


def test_push_entry_rejects_file_replaced_after_verification(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, entry, manifest = _resume_inputs(tmp_path, "batch-new")
    replacement = tmp_path / "replacement.bin"
    replacement.write_bytes(b"ABCDEFGHIJ")
    client = _FakeUploadClient(received=[1, 2, 3])
    real_hash_part = intake_push._hash_part

    def replace_after_hash(stream: Any, offset: int, length: int, size: int) -> str:
        digest = real_hash_part(stream, offset, length, size)
        os.replace(replacement, root / "data.bin")
        return digest

    monkeypatch.setattr(intake_push, "_hash_part", replace_after_hash)

    with pytest.raises(ValueError, match="local file changed"):
        push_entry(
            client,
            root,
            entry,
            "bucket",
            batch_id="batch-new",
            resume_manifest=manifest,
            part_size=4,
        )

    assert client.created == []
    assert client.state_requests == []
    assert client.parts == []
    assert client.completed == []


def test_push_entry_resume_with_matching_batch_uses_existing_upload(tmp_path: Path) -> None:
    root, entry, manifest = _resume_inputs(tmp_path, "batch-new")
    client = _FakeUploadClient(received=[1])

    push_entry(
        client,
        root,
        entry,
        "bucket",
        batch_id="batch-new",
        resume_manifest=manifest,
        part_size=4,
    )

    assert client.created == []
    assert client.state_requests == ["resume-1"]
    assert [(number, content) for _, number, content, _ in client.parts] == [
        (2, b"efgh"),
        (3, b"ij"),
    ]
    assert client.completed == ["resume-1"]


def test_push_entries_resume_after_interrupted_batch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, entry, _ = _resume_inputs(tmp_path, "batch-B")
    monkeypatch.setattr(intake, "push_entry", partial(push_entry, part_size=4))
    first = _BatchResumeClient(interrupt_after=1)

    assert intake._push_entries(first, root, [entry], "bucket", "batch-B") == 1
    _assert_interrupted_batch(first)

    second = _BatchResumeClient(first.state)
    assert intake._push_entries(second, root, [entry], "bucket", "batch-B") == 0
    _assert_resumed_batch(second)


def _assert_interrupted_batch(client: _BatchResumeClient) -> None:
    assert client.sent_parts == [1]
    assert client.state.received == [1]
    assert client.state.completed == []


def _assert_resumed_batch(client: _BatchResumeClient) -> None:
    state = client.state
    assert (client.sent_parts, state.uploads, state.received) == (
        [2, 3],
        [1, 2, 3],
        [1, 2, 3],
    )
    assert len(state.uploads) == len(set(state.uploads))
    assert state.completed == ["upload-1"]
    assert state.manifest is not None
    assert (state.manifest["status"], state.manifest["batch_id"]) == ("verified", "batch-B")
    assert len(state.created) == 1
    assert state.created[0]["batch_id"] == "batch-B"
    assert state.lookup_batches == ["batch-B", "batch-B"]


def test_cli_killed_multipart_push_resumes_only_missing_parts_against_umrs_router(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The real router retains part one; the resumed CLI sends only part two."""
    pytest.importorskip("fastapi.testclient")
    pytest.importorskip("umrs")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from umrs.api import _intake_complete as complete
    from umrs.api import _intake_record as record
    from umrs.api import files as files_api
    from umrs.api import intake_uploads as router_module
    from umrs.data_catalog.intake_uploads import InMemoryIntakeUploadStore
    from umrs.shared.storage import project_storage

    monkeypatch.setenv("UMRS_AUTH_MODE", "mvp")
    store = InMemoryIntakeUploadStore()
    s3 = _RouterS3()
    # Keep the real router independent of any configured storage registry.
    monkeypatch.setattr(
        project_storage,
        "_resolver",
        project_storage.ProjectStorageResolver(pool_getter=lambda: None),
    )
    monkeypatch.setattr(router_module, "_store", store)
    monkeypatch.setattr(
        router_module,
        "get_s3_config",
        lambda: SimpleNamespace(get_client=lambda: s3),
    )
    monkeypatch.setattr(files_api, "_require_owned_bucket", lambda _bucket, _user: None)
    monkeypatch.setattr(record, "require_mode", lambda _mode: "relay")
    monkeypatch.setattr(complete, "_queue_verify", lambda _manifest, _etag: "verify-job")
    app = FastAPI()
    app.include_router(router_module.router)
    router = TestClient(app)
    router.headers.update({"X-User-ID": "alice", "X-Verified-Project-ID": "project"})
    root = tmp_path / "inputs"
    root.mkdir()
    with (root / "data.bin").open("wb") as stream:
        stream.truncate(intake_push.MAX_PART_BYTES + 1)
        stream.seek(-1, os.SEEK_END)
        stream.write(b"x")

    killed = _RouterFilesClient(router, store, kill_after=1)
    argv = ("push", str(root), "--bucket", "alice-data", "--json", "--transfer", "relay")
    with patch.object(intake, "FilesClient", return_value=killed):
        assert intake.IntakeCommand().handle(_intake_args(*argv)) == 1
    captured = capsys.readouterr()
    assert captured.out, captured.err
    first = json.loads(captured.out)
    records = store.list(owner="alice", bucket="alice-data", status="uploading", limit=20)
    _assert_interrupted_upload(first, killed, records)

    resumed = _RouterFilesClient(router, store)
    with patch.object(intake, "FilesClient", return_value=resumed):
        assert intake.IntakeCommand().handle(_intake_args(*argv)) == 0
    second = json.loads(capsys.readouterr().out)
    _assert_resumed_upload(second, resumed, s3, store, records[0].manifest_id)


def _assert_interrupted_upload(first: dict[str, Any], killed: Any, records: list[Any]) -> None:
    assert "simulated killed push" in first["files"][0]["status"]
    assert killed.sent_parts == [1]
    assert len(records) == 1
    assert records[0].received_parts == [1]


def _assert_resumed_upload(
    second: dict[str, Any], resumed: Any, s3: _RouterS3, store: Any, manifest_id: str
) -> None:
    assert second["files"] == [{"path": "data.bin", "status": "verified"}]
    assert resumed.sent_parts == [2]
    assert s3.parts == [1, 2]
    assert resumed.verification_polls == 1
    assert store.get(manifest_id).status == "verified"
