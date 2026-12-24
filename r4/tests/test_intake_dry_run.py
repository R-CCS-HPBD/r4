"""Read-only previews for resumable intake pushes (D-76)."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import Any
from unittest.mock import Mock, patch

import pytest

from r4._cli import intake
from r4._cli.intake import IntakeCommand


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    IntakeCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["intake", *argv])


def _entry(path: str, content: bytes) -> dict[str, Any]:
    return {
        "path": path,
        "size": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }


def _manifest(root: Path, entry: dict[str, Any], batch_id: str) -> dict[str, Any]:
    return {
        "manifest_id": "upload-resume",
        "status": "uploading",
        "bucket": "bucket",
        "key": f"intake/local/{root.name}/{entry['path']}",
        "size": entry["size"],
        "sha256_declared": entry["sha256"],
        "client_relpath": entry["path"],
        "root_label": root.name,
        "batch_id": batch_id,
    }


class _ReadOnlyClient:
    """Server double that permits only the two reads used to plan a push."""

    def __init__(
        self,
        *,
        states: dict[str, str] | None = None,
        manifests: list[dict[str, Any]] | None = None,
    ) -> None:
        self.states = states or {}
        self.manifests = manifests or []
        self.lookup_calls: list[tuple[str, list[dict[str, Any]], str, str | None]] = []
        self.list_calls: list[tuple[str, str, str | None]] = []
        self.create_multipart_upload = Mock(side_effect=AssertionError("created an upload"))
        self.upload_part = Mock(side_effect=AssertionError("uploaded a part"))
        self.complete_multipart_upload = Mock(side_effect=AssertionError("completed an upload"))
        self.abort_multipart_upload = Mock(side_effect=AssertionError("aborted an upload"))
        self.get_received_parts = Mock(side_effect=AssertionError("read received parts"))
        self.get_upload_state = Mock(side_effect=AssertionError("polled verification"))

    def lookup_uploads(
        self,
        bucket: str,
        files: list[dict[str, Any]],
        *,
        root_label: str,
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        self.lookup_calls.append((bucket, list(files), root_label, batch_id))
        return {
            "items": [
                {
                    "rel_path": entry["path"],
                    "state": self.states.get(entry["path"], "absent"),
                    "size": entry["size"],
                    "sha256": entry["sha256"],
                }
                for entry in files
            ]
        }

    def list_upload_manifests(
        self, bucket: str, *, prefix: str, status: str = "uploading"
    ) -> dict[str, Any]:
        self.list_calls.append((bucket, prefix, status))
        return {"manifests": list(self.manifests)}

    def assert_no_upload_activity(self) -> None:
        operations = (
            self.create_multipart_upload,
            self.upload_part,
            self.complete_multipart_upload,
            self.abort_multipart_upload,
            self.get_received_parts,
            self.get_upload_state,
        )
        for operation in operations:
            operation.assert_not_called()


def _invoke(client: _ReadOnlyClient, *argv: str) -> tuple[int, Mock]:
    with (
        patch.object(intake, "FilesClient", return_value=client),
        patch.object(intake, "push_entry") as push,
    ):
        code = IntakeCommand().handle(_parse(*argv))
    return code, push


def test_push_dry_run_reports_pending_without_creating_an_upload(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    content = b"pending"
    (root / "pending.txt").write_bytes(content)
    before = set(tmp_path.iterdir())
    client = _ReadOnlyClient()

    with patch.object(intake, "_write_manifest") as write_manifest:
        code, push = _invoke(
            client,
            "push",
            str(root),
            "--bucket",
            "bucket",
            "--dry-run",
            "--json",
        )

    assert code == 0
    write_manifest.assert_not_called()
    assert json.loads(capsys.readouterr().out) == {
        "root": str(root),
        "dry_run": True,
        "files": [{"path": "pending.txt", "status": "pending", "action": "upload"}],
        "summary": {"verified": 0, "resumable": 0, "pending": 1},
        "bytes_transferred": 0,
    }
    assert client.lookup_calls == [("bucket", [_entry("pending.txt", content)], root.name, None)]
    assert client.list_calls == [("bucket", f"intake/local/{root.name}/", "uploading")]
    push.assert_not_called()
    client.assert_no_upload_activity()
    assert set(tmp_path.iterdir()) == before


def test_push_dry_run_reports_verified_reuse(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    (root / "verified.txt").write_bytes(b"verified")
    client = _ReadOnlyClient(states={"verified.txt": "present_verified"})

    code, push = _invoke(client, "push", str(root), "--bucket", "bucket", "--dry-run", "--json")

    assert code == 0
    result = json.loads(capsys.readouterr().out)
    assert result["files"] == [{"path": "verified.txt", "status": "verified", "action": "skip"}]
    assert result["summary"] == {"verified": 1, "resumable": 0, "pending": 0}
    assert result["bytes_transferred"] == 0
    push.assert_not_called()
    client.assert_no_upload_activity()


def test_push_dry_run_reports_open_manifest_resume(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    content = b"resume"
    (root / "resume.txt").write_bytes(content)
    entry = _entry("resume.txt", content)
    batch_id = "batch-resume"
    client = _ReadOnlyClient(
        states={"resume.txt": "in_progress"},
        manifests=[_manifest(root, entry, batch_id)],
    )

    code, push = _invoke(
        client,
        "push",
        str(root),
        "--bucket",
        "bucket",
        "--batch",
        batch_id,
        "--dry-run",
        "--json",
    )

    assert code == 0
    result = json.loads(capsys.readouterr().out)
    assert result["files"] == [
        {
            "path": "resume.txt",
            "status": "resumable",
            "action": "resume",
            "manifest_id": "upload-resume",
        }
    ]
    assert result["summary"] == {"verified": 0, "resumable": 1, "pending": 0}
    assert client.lookup_calls == [("bucket", [entry], root.name, batch_id)]
    assert client.list_calls == [("bucket", f"intake/local/{root.name}/", "uploading")]
    push.assert_not_called()
    client.assert_no_upload_activity()


def test_push_dry_run_empty_selection_performs_no_server_reads_or_manifest_write(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    root.mkdir()
    before = set(tmp_path.iterdir())
    client = _ReadOnlyClient()

    code, push = _invoke(
        client,
        "push",
        str(root),
        "--bucket",
        "bucket",
        "--dry-run",
        "--json",
    )

    assert code == 0
    assert json.loads(capsys.readouterr().out) == {
        "root": str(root),
        "dry_run": True,
        "files": [],
        "summary": {"verified": 0, "resumable": 0, "pending": 0},
        "bytes_transferred": 0,
    }
    assert client.lookup_calls == []
    assert client.list_calls == []
    push.assert_not_called()
    client.assert_no_upload_activity()
    assert set(tmp_path.iterdir()) == before


def test_push_dry_run_text_uses_filters_and_reports_every_classification(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = tmp_path / "inputs"
    selected = root / "selected"
    selected.mkdir(parents=True)
    contents = {"pending.txt": b"pending", "resume.txt": b"resume", "verified.txt": b"verified"}
    for name, content in contents.items():
        (selected / name).write_bytes(content)
    (selected / "ignored.bin").write_bytes(b"ignored")
    (root / "outside.txt").write_bytes(b"outside")
    resume_entry = _entry("selected/resume.txt", contents["resume.txt"])
    client = _ReadOnlyClient(
        states={
            "selected/resume.txt": "in_progress",
            "selected/verified.txt": "present_verified",
        },
        manifests=[_manifest(root, resume_entry, "batch-text")],
    )

    code, push = _invoke(
        client,
        "push",
        str(root),
        "--select",
        "selected",
        "--ext",
        "txt",
        "--bucket",
        "bucket",
        "--batch",
        "batch-text",
        "--dry-run",
    )

    assert code == 0
    assert capsys.readouterr().out.splitlines() == [
        "pending\tselected/pending.txt\twould upload",
        "resumable\tselected/resume.txt\twould resume upload upload-resume",
        "verified\tselected/verified.txt\talready verified",
        "Dry run: 1 verified, 1 resumable, 1 pending.",
        "No bytes transferred.",
    ]
    assert [entry["path"] for entry in client.lookup_calls[0][1]] == [
        "selected/pending.txt",
        "selected/resume.txt",
        "selected/verified.txt",
    ]
    push.assert_not_called()
    client.assert_no_upload_activity()
