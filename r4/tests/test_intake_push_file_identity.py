"""Local-file identity checks for first-time intake uploads."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Iterator

import pytest

from r4._cli.intake_push import push_entry


class _ReplacingFilesClient:
    """Upload double that atomically replaces the source after part one."""

    def __init__(self, source: Path, replacement: bytes) -> None:
        self.source = source
        self.replacement = replacement
        self.uploaded_parts: list[int] = []
        self.completed: list[str] = []

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        return {"status": "ok", "manifest": {"manifest_id": "upload-1", **metadata}}

    def get_received_parts(self, upload_id: str) -> list[int]:
        return []

    def upload_part(
        self, upload_id: str, part_number: int, body: Iterator[bytes], *, sha256: str
    ) -> dict[str, Any]:
        b"".join(body)
        self.uploaded_parts.append(part_number)
        replacement_path = self.source.with_name("replacement.bin")
        replacement_path.write_bytes(self.replacement)
        replacement_path.replace(self.source)
        return {"status": "ok"}

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.completed.append(upload_id)
        return {"status": "ok"}


@pytest.mark.parametrize(
    ("content", "replacement"),
    [(b"abcd", b"WXYZ"), (b"abcdefgh", b"ABCDEFGH")],
    ids=["before-completion", "before-next-part"],
)
def test_new_upload_rejects_source_path_replacement(
    tmp_path: Path, content: bytes, replacement: bytes
) -> None:
    source = tmp_path / "data.bin"
    source.write_bytes(content)
    client = _ReplacingFilesClient(source, replacement)
    entry = {
        "path": source.name,
        "size": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }

    with pytest.raises(ValueError, match="local file changed while reading an intake upload"):
        push_entry(client, tmp_path, entry, "bucket", part_size=4)

    assert client.uploaded_parts == [1]
    assert client.completed == []
