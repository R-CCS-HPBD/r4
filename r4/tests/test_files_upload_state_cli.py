"""Regression coverage for the read-only ``r4 files upload-state`` command."""

from __future__ import annotations

import json
from argparse import ArgumentParser

from r4._cli.files import FilesCommand, cmd_files


class FakeFilesClient:
    """Return a native server manifest without opening files or sockets."""

    def __init__(self, manifest: dict) -> None:
        self.manifest = manifest
        self.upload_ids: list[str] = []

    def get_upload_state(self, upload_id: str) -> dict:
        self.upload_ids.append(upload_id)
        return self.manifest


def test_upload_state_prints_native_manifest(monkeypatch, capsys) -> None:
    manifest = {
        "manifest": {
            "manifest_id": "upload/one",
            "status": "uploading",
            "expected_parts": 4,
            "received_parts": [1, 3],
            "resume": {"next_part": 2, "part_size": 8388608},
        },
        "server_field": {"retained": True},
    }
    client = FakeFilesClient(manifest)
    monkeypatch.setattr("r4._cli.files.FilesClient", lambda: client)

    parser = ArgumentParser()
    FilesCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["files", "upload-state", "upload/one"])

    assert cmd_files(args) == 0
    assert client.upload_ids == ["upload/one"]
    assert json.loads(capsys.readouterr().out) == manifest
