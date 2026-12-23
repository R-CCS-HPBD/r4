"""Resumable uploads for one collected intake entry (ADR-115 D-5).

The caller supplies the entry produced by :mod:`r4._cli.intake`; this module
does not walk the tree or maintain local upload state.  All durable state and
object transfer remains behind ``FilesClient``.
"""

from __future__ import annotations

import hashlib
import os
import stat
from collections.abc import Mapping
from pathlib import Path
from typing import Any, BinaryIO, Iterator

from ..files import FilesClient

MAX_PART_BYTES = 64 * 1024 * 1024
_READ_CHUNK_BYTES = 1024 * 1024


def push_entry(
    client: FilesClient,
    root: Path,
    entry: Mapping[str, Any],
    bucket: str,
    *,
    root_label: str | None = None,
    batch_id: str | None = None,
    resume_manifest: Mapping[str, Any] | None = None,
    part_size: int = MAX_PART_BYTES,
    origin: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Upload *entry*, resuming *resume_manifest* when one is supplied.

    ``part_size`` is injectable for offline tests; production callers use the
    ADR-115 maximum.  ``origin`` is optional ADR-131 source metadata and must
    never contain a source credential.  The returned mapping is the create
    response for an already-present object, otherwise the completion response.
    """
    if type(part_size) is not int or not 0 < part_size <= MAX_PART_BYTES:
        raise ValueError(f"part_size must be between 1 and {MAX_PART_BYTES} bytes")

    root = Path(root)
    relative_path = entry["path"]
    path = root / relative_path
    file_stat = path.lstat()
    if not stat.S_ISREG(file_stat.st_mode):
        raise ValueError(f"intake entry is not a regular file: {relative_path}")
    if file_stat.st_size != entry["size"]:
        raise ValueError(f"local file size changed since inventory: {relative_path}")

    label = root_label or root.name or "root"
    key = f"intake/local/{label}/{relative_path}"
    if resume_manifest is None:
        response = client.create_multipart_upload(
            _create_metadata(entry, bucket, key, label, file_stat.st_mtime, batch_id, origin)
        )
        if _already_present(response):
            return response
        manifest = _manifest(response)
    else:
        manifest = _manifest(resume_manifest)
        _validate_resume_manifest(manifest, entry, bucket, key, batch_id=batch_id)

    upload_id = _upload_id(manifest)
    with _open_regular(path) as stream:
        _verify_resume_content(stream, manifest, resume_manifest)
        file_binding = _resume_file_binding(path, file_stat, stream, resume_manifest)
        received = _received_parts(client.get_received_parts(upload_id))
        _upload_missing_parts(
            client,
            stream,
            upload_id,
            entry["size"],
            received,
            part_size,
            file_binding=file_binding,
        )
        _verify_file_identity(file_binding, stream)
    return client.complete_multipart_upload(upload_id)


# A descriptive alias for callers that prefer the operation over the CLI verb.
upload_entry = push_entry


def _create_metadata(
    entry: Mapping[str, Any],
    bucket: str,
    key: str,
    root_label: str,
    client_mtime: float,
    batch_id: str | None,
    origin: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    metadata = {
        "bucket": bucket,
        "key": key,
        "size": entry["size"],
        "sha256_declared": entry["sha256"],
        "client_relpath": entry["path"],
        "root_label": root_label,
        "client_mtime": client_mtime,
    }
    if batch_id is not None:
        metadata["batch_id"] = batch_id
    if origin is not None:
        metadata["origin"] = dict(origin)
    return metadata


def _manifest(response: Mapping[str, Any]) -> Mapping[str, Any]:
    manifest = response.get("manifest", response)
    if not isinstance(manifest, Mapping):
        raise ValueError("upload response does not contain a manifest object")
    return manifest


def _already_present(response: Mapping[str, Any]) -> bool:
    if response.get("status") == "already_present" or response.get("already_present") is True:
        return True
    manifest = response.get("manifest")
    return isinstance(manifest, Mapping) and (
        manifest.get("status") == "already_present" or manifest.get("already_present") is True
    )


def _validate_resume_manifest(
    manifest: Mapping[str, Any],
    entry: Mapping[str, Any],
    bucket: str,
    key: str,
    batch_id: str | None = None,
) -> None:
    expected = {
        "bucket": bucket,
        "key": key,
        "size": entry["size"],
        "sha256_declared": entry["sha256"],
    }
    if batch_id is not None:
        expected["batch_id"] = batch_id
    for field, value in expected.items():
        if manifest.get(field) != value:
            raise ValueError(f"resume manifest {field} does not match the local entry")


def _upload_id(manifest: Mapping[str, Any]) -> str:
    upload_id = manifest.get("manifest_id", manifest.get("upload_id"))
    if not isinstance(upload_id, str) or not upload_id:
        raise ValueError("upload manifest does not contain a manifest_id")
    return upload_id


def _received_parts(parts: list[Any]) -> set[int]:
    received: set[int] = set()
    for part in parts:
        if type(part) is not int or part < 1:
            raise ValueError("received part numbers must be positive integers")
        received.add(part)
    return received


def _open_regular(path: Path) -> BinaryIO:
    """Open without following a final symlink, then verify the opened file."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    if not stat.S_ISREG(os.fstat(descriptor).st_mode):
        os.close(descriptor)
        raise ValueError(f"intake entry is not a regular file: {path}")
    return os.fdopen(descriptor, "rb")


def _upload_missing_parts(
    client: FilesClient,
    stream: BinaryIO,
    upload_id: str,
    size: int,
    received: set[int],
    part_size: int,
    *,
    file_binding: tuple[Path, os.stat_result] | None = None,
) -> None:
    expected_parts = max(1, (size + part_size - 1) // part_size)
    for part_number in range(1, expected_parts + 1):
        if part_number in received:
            continue
        offset = (part_number - 1) * part_size
        part_length = min(part_size, size - offset)
        digest = _hash_part(stream, offset, part_length, size)
        content = _iter_part(stream, offset, part_length, size)
        _verify_file_identity(file_binding, stream)
        client.upload_part(upload_id, part_number, content, sha256=digest)


def _hash_part(stream: BinaryIO, offset: int, length: int, size: int) -> str:
    """Hash one declared part without retaining its contents."""
    digest = hashlib.sha256()
    for chunk in _iter_part(stream, offset, length, size):
        digest.update(chunk)
    return digest.hexdigest()


def _verify_resume_content(
    stream: BinaryIO,
    manifest: Mapping[str, Any],
    resume_manifest: Mapping[str, Any] | None,
) -> None:
    """Verify a resumed file before trusting received parts or completing."""
    if resume_manifest is None:
        return
    size = manifest["size"]
    if _hash_part(stream, 0, size, size) != manifest["sha256_declared"]:
        raise ValueError("local file content changed since inventory")


def _resume_file_binding(
    path: Path,
    expected: os.stat_result,
    stream: BinaryIO,
    resume_manifest: Mapping[str, Any] | None,
) -> tuple[Path, os.stat_result] | None:
    """Bind upload operations to the path and descriptor that were verified."""
    binding = (path, expected)
    _verify_file_identity(binding, stream)
    return binding


def _verify_file_identity(
    file_binding: tuple[Path, os.stat_result] | None, stream: BinaryIO
) -> None:
    """Check that the path and descriptor still refer to the verified file."""
    if file_binding is None:
        return
    path, expected = file_binding
    try:
        path_stat = path.lstat()
        stream_stat = os.fstat(stream.fileno()) if hasattr(stream, "fileno") else expected
    except OSError as exc:
        raise ValueError("local file changed while reading an intake upload") from exc
    identities = {
        (path_stat.st_dev, path_stat.st_ino, path_stat.st_size),
        (stream_stat.st_dev, stream_stat.st_ino, stream_stat.st_size),
        (expected.st_dev, expected.st_ino, expected.st_size),
    }
    if (
        not stat.S_ISREG(path_stat.st_mode)
        or not stat.S_ISREG(stream_stat.st_mode)
        or len(identities) != 1
    ):
        raise ValueError("local file changed while reading an intake upload")


def _iter_part(stream: BinaryIO, offset: int, length: int, size: int) -> Iterator[bytes]:
    """Replay exactly one part, checking for truncation and local-file growth."""
    stream.seek(offset)
    remaining = length
    while remaining:
        chunk = stream.read(min(_READ_CHUNK_BYTES, remaining))
        if not chunk or len(chunk) > remaining:
            raise ValueError("local file changed while reading an intake upload")
        remaining -= len(chunk)
        yield chunk
    if offset + length == size and stream.read(1):
        raise ValueError("local file changed while reading an intake upload")
