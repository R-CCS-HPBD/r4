"""Direct and automatic transfer selection for resumable intake pushes."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import Any, Iterable
from unittest.mock import patch

import pytest

from r4._cli.intake import IntakeCommand
from r4._cli.intake_push import push_entry
from r4.errors import APIError

_CONTENT = b"abcdefghij"


def _entry(path: Path = Path("data.bin"), content: bytes = _CONTENT) -> dict[str, Any]:
    return {"path": str(path), "size": len(content), "sha256": hashlib.sha256(content).hexdigest()}


def _api_error(
    code: str | None,
    *,
    status: int = 409,
    missing_parts: list[int] | None = None,
    nested: bool = True,
    body_only: bool = False,
    top_level_missing_parts: list[int] | None = None,
) -> APIError:
    detail: dict[str, Any] = {"error": "request refused"}
    if code is not None:
        detail["code"] = code
    if missing_parts is not None:
        detail["missing_parts"] = missing_parts
    body = {"detail": detail} if nested else detail
    if top_level_missing_parts is not None:
        body["missing_parts"] = top_level_missing_parts
    return APIError(
        "request refused",
        status_code=status,
        response_body=json.dumps(body),
        error_code=None if body_only else code,
    )


class _RecordingClient:
    """In-memory upload service that records every transfer decision."""

    def __init__(
        self,
        *,
        create_errors: list[APIError] | None = None,
        capability_errors: dict[int, APIError] | None = None,
        capability_sizes: dict[int, int] | None = None,
        complete_errors: list[APIError] | None = None,
        direct_error_at: int | None = None,
        received: list[int] | None = None,
    ) -> None:
        self.create_errors = list(create_errors or [])
        self.capability_errors = dict(capability_errors or {})
        self.capability_sizes = dict(capability_sizes or {})
        self.complete_errors = list(complete_errors or [])
        self.direct_error_at = direct_error_at
        self.received = list(received or [])
        self.calls: list[tuple[Any, ...]] = []
        self.created: list[dict[str, Any]] = []
        self.relay_parts: list[tuple[int, bytes]] = []
        self.direct_parts: list[tuple[int, bytes]] = []
        self.capabilities: list[int] = []
        self.completed: list[str] = []

    def create_multipart_upload(self, metadata: dict[str, Any]) -> dict[str, Any]:
        self.created.append(dict(metadata))
        self.calls.append(("create", dict(metadata)))
        if self.create_errors:
            raise self.create_errors.pop(0)
        return {"status": "ok", "manifest": {"manifest_id": "upload-1", **metadata}}

    def get_received_parts(self, upload_id: str) -> list[int]:
        self.calls.append(("received", upload_id))
        return list(self.received)

    def upload_part(
        self, upload_id: str, part_number: int, body: Iterable[bytes], *, sha256: str
    ) -> dict[str, Any]:
        content = b"".join(body)
        self.calls.append(("relay", part_number, content))
        self.relay_parts.append((part_number, content))
        return {"part_number": part_number}

    def part_capability(self, upload_id: str, part_number: int) -> dict[str, Any]:
        self.calls.append(("capability", part_number))
        self.capabilities.append(part_number)
        if part_number in self.capability_errors:
            raise self.capability_errors[part_number]
        return {
            "mode": "direct",
            "method": "PUT",
            "manifest_id": upload_id,
            "part_number": part_number,
            "size_bytes": self.capability_sizes.get(part_number, 4 if part_number < 3 else 2),
            "url": "https://objects.invalid/signed",
            "headers": {},
        }

    def put_direct_part(self, capability: dict[str, Any], body: Iterable[bytes]) -> None:
        part_number = capability["part_number"]
        content = b"".join(body)
        self.calls.append(("direct", part_number, content))
        self.direct_parts.append((part_number, content))
        if self.direct_error_at == part_number:
            raise RuntimeError("direct PUT failed")

    def complete_multipart_upload(self, upload_id: str) -> dict[str, Any]:
        self.calls.append(("complete", upload_id))
        self.completed.append(upload_id)
        if self.complete_errors:
            raise self.complete_errors.pop(0)
        return {"status": "ok", "manifest": {"manifest_id": upload_id, "status": "assembled"}}


class _ReplacingDirectClient(_RecordingClient):
    """Replace the source only after the completion-repair PUT."""

    def __init__(self, source: Path, replacement: bytes) -> None:
        super().__init__(complete_errors=[_api_error("intake.conflict", missing_parts=[2])])
        self.source = source
        self.replacement = replacement

    def put_direct_part(self, capability: dict[str, Any], body: Iterable[bytes]) -> None:
        super().put_direct_part(capability, body)
        if len(self.direct_parts) == 4:
            replacement_path = self.source.with_name("replacement.bin")
            replacement_path.write_bytes(self.replacement)
            replacement_path.replace(self.source)


def _push(
    client: _RecordingClient,
    tmp_path: Path,
    *,
    transfer: str = "auto",
    resume_manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    (tmp_path / "data.bin").write_bytes(_CONTENT)
    return push_entry(
        client,
        tmp_path,
        _entry(),
        "bucket",
        root_label="inputs",
        resume_manifest=resume_manifest,
        part_size=4,
        transfer=transfer,
    )


def _resume_manifest() -> dict[str, Any]:
    return {
        "manifest": {
            "manifest_id": "upload-1",
            "mode": "direct",
            "bucket": "bucket",
            "key": "intake/local/inputs/data.bin",
            "sha256_declared": _entry()["sha256"],
            **_entry(),
        }
    }


def _parse(*argv: str) -> Namespace:
    parser = ArgumentParser()
    IntakeCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["intake", *argv])


def _assert_direct_call_order(client: _RecordingClient) -> None:
    assert [call[0] for call in client.calls] == [
        "create",
        "capability",
        "direct",
        "capability",
        "direct",
        "capability",
        "direct",
        "complete",
    ]


def test_auto_sends_every_part_direct(tmp_path: Path) -> None:
    client = _RecordingClient()

    _push(client, tmp_path)

    assert client.created[0]["mode"] == "direct"
    assert client.capabilities == [1, 2, 3]
    assert client.direct_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij")]
    assert b"".join(content for _, content in client.direct_parts) == _CONTENT
    assert client.relay_parts == []
    assert client.completed == ["upload-1"]
    _assert_direct_call_order(client)


def test_auto_create_refusal_recreates_as_relay(tmp_path: Path) -> None:
    client = _RecordingClient(create_errors=[_api_error("intake.transfer_mode_not_allowed")])

    _push(client, tmp_path)

    assert client.created[0]["mode"] == "direct"
    assert "mode" not in client.created[1]
    assert client.capabilities == []
    assert client.direct_parts == []
    assert client.relay_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij")]
    assert client.completed == ["upload-1"]


def test_auto_create_refusal_reads_typed_code_from_body(tmp_path: Path) -> None:
    client = _RecordingClient(
        create_errors=[_api_error("intake.transfer_mode_not_allowed", body_only=True)]
    )

    _push(client, tmp_path)

    assert client.created[0]["mode"] == "direct"
    assert "mode" not in client.created[1]
    assert client.capabilities == []
    assert client.relay_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij")]


def test_auto_capability_refusal_uses_relay_for_remaining_parts(tmp_path: Path) -> None:
    client = _RecordingClient(capability_errors={1: _api_error("files.direct_not_configured")})

    _push(client, tmp_path)

    assert client.capabilities == [1]
    assert client.direct_parts == []
    assert client.relay_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij")]
    assert client.completed == ["upload-1"]


def test_auto_relay_fallback_persists_through_completion_repair(tmp_path: Path) -> None:
    client = _RecordingClient(
        capability_errors={1: _api_error("files.direct_not_configured")},
        complete_errors=[_api_error("intake.conflict", missing_parts=[2])],
    )

    _push(client, tmp_path)

    assert client.capabilities == [1]
    assert client.direct_parts == []
    assert client.relay_parts == [
        (1, b"abcd"),
        (2, b"efgh"),
        (3, b"ij"),
        (2, b"efgh"),
    ]
    assert client.completed == ["upload-1", "upload-1"]


@pytest.mark.parametrize("refusal", ["create", "capability"])
def test_direct_refusals_are_raised_without_sending_parts(tmp_path: Path, refusal: str) -> None:
    error = _api_error(
        "intake.transfer_mode_not_allowed" if refusal == "create" else "files.direct_not_configured"
    )
    client = _RecordingClient(
        create_errors=[error] if refusal == "create" else None,
        capability_errors={1: error} if refusal == "capability" else None,
    )

    with pytest.raises(APIError) as caught:
        _push(client, tmp_path, transfer="direct")

    assert caught.value is error
    assert client.relay_parts == []
    assert client.direct_parts == []


def test_capability_size_mismatch_sends_nothing(tmp_path: Path) -> None:
    client = _RecordingClient(capability_sizes={1: 3})

    with pytest.raises(ValueError, match="capability size does not match the local part"):
        _push(client, tmp_path)

    assert client.direct_parts == []
    assert client.relay_parts == []
    assert client.completed == []


def test_direct_completion_repairs_only_missing_part(tmp_path: Path) -> None:
    client = _RecordingClient(complete_errors=[_api_error("intake.conflict", missing_parts=[2])])

    _push(client, tmp_path)

    assert client.direct_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij"), (2, b"efgh")]
    assert client.completed == ["upload-1", "upload-1"]


def test_direct_completion_deduplicates_missing_parts(tmp_path: Path) -> None:
    client = _RecordingClient(complete_errors=[_api_error("intake.conflict", missing_parts=[2, 2])])

    _push(client, tmp_path)

    assert client.direct_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij"), (2, b"efgh")]
    assert client.completed == ["upload-1", "upload-1"]


def test_direct_completion_reads_top_level_missing_parts(tmp_path: Path) -> None:
    client = _RecordingClient(
        complete_errors=[_api_error("intake.conflict", top_level_missing_parts=[2])]
    )

    _push(client, tmp_path)

    assert client.direct_parts == [(1, b"abcd"), (2, b"efgh"), (3, b"ij"), (2, b"efgh")]
    assert client.completed == ["upload-1", "upload-1"]


def test_second_direct_completion_conflict_is_raised(tmp_path: Path) -> None:
    error = _api_error("intake.conflict", missing_parts=[2])
    client = _RecordingClient(complete_errors=[error, error])

    with pytest.raises(APIError) as caught:
        _push(client, tmp_path)

    assert caught.value is error
    assert client.completed == ["upload-1", "upload-1"]


def test_direct_resume_completes_before_sending_reported_missing_part(tmp_path: Path) -> None:
    client = _RecordingClient(complete_errors=[_api_error("intake.conflict", missing_parts=[3])])

    _push(client, tmp_path, resume_manifest=_resume_manifest())

    assert client.calls == [
        ("complete", "upload-1"),
        ("capability", 3),
        ("direct", 3, b"ij"),
        ("complete", "upload-1"),
    ]


def test_direct_resume_with_complete_store_sends_no_part(tmp_path: Path) -> None:
    client = _RecordingClient()

    _push(client, tmp_path, resume_manifest=_resume_manifest())

    assert client.calls == [("complete", "upload-1")]


def test_direct_transfer_rejects_a_relay_resume_manifest(tmp_path: Path) -> None:
    manifest = _resume_manifest()
    manifest["manifest"]["mode"] = "relay"
    client = _RecordingClient()

    with pytest.raises(ValueError, match="cannot resume a relay"):
        _push(client, tmp_path, resume_manifest=manifest, transfer="direct")

    assert client.calls == []


def test_relay_resume_uses_relay_for_reported_missing_part(tmp_path: Path) -> None:
    client = _RecordingClient(complete_errors=[_api_error("intake.conflict", missing_parts=[3])])

    _push(client, tmp_path, resume_manifest=_resume_manifest(), transfer="relay")

    assert client.calls == [
        ("complete", "upload-1"),
        ("relay", 3, b"ij"),
        ("complete", "upload-1"),
    ]
    assert client.capabilities == []
    assert client.direct_parts == []


def test_direct_completion_rechecks_identity_after_repair(tmp_path: Path) -> None:
    client = _ReplacingDirectClient(tmp_path / "data.bin", b"ZYXWVUTSRQ")

    with pytest.raises(ValueError, match="local file changed while reading an intake upload"):
        _push(client, tmp_path)

    assert client.completed == ["upload-1"]


def test_failed_direct_put_is_not_retried_or_relayed(tmp_path: Path) -> None:
    client = _RecordingClient(direct_error_at=2)

    with pytest.raises(RuntimeError, match="direct PUT failed"):
        _push(client, tmp_path)

    assert client.direct_parts == [(1, b"abcd"), (2, b"efgh")]
    assert client.relay_parts == []
    assert client.completed == []


def test_explicit_relay_preserves_the_original_call_sequence(tmp_path: Path) -> None:
    client = _RecordingClient()

    _push(client, tmp_path, transfer="relay")

    assert "mode" not in client.created[0]
    assert client.calls == [
        ("create", client.created[0]),
        ("received", "upload-1"),
        ("relay", 1, b"abcd"),
        ("relay", 2, b"efgh"),
        ("relay", 3, b"ij"),
        ("complete", "upload-1"),
    ]


def test_cli_transfer_defaults_to_auto() -> None:
    args = _parse("push", "inputs", "--bucket", "bucket")

    assert args.transfer == "auto"


def test_cli_forwards_explicit_relay(tmp_path: Path) -> None:
    (tmp_path / "data.bin").write_bytes(_CONTENT)
    args = _parse("push", str(tmp_path), "--bucket", "bucket", "--transfer", "relay")

    with (
        patch("r4._cli.intake.FilesClient"),
        patch("r4._cli.intake._lookup_states", return_value={}),
        patch("r4._cli.intake._open_manifests", return_value={}),
        patch("r4._cli.intake.push_entry", return_value={"status": "assembled"}) as upload,
    ):
        assert IntakeCommand().handle(args) == 0

    assert upload.call_args.kwargs["transfer"] == "relay"


def test_cli_rejects_unknown_transfer(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as caught:
        _parse("push", "inputs", "--bucket", "bucket", "--transfer", "bogus")

    assert caught.value.code == 2
    assert "invalid choice" in capsys.readouterr().err
