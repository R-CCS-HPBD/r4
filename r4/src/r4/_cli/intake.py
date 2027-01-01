"""Local input inventories for ADR-115 D-10 (gap row D-76).

``r4 intake tree`` reads only the selected local directory and never follows
symbolic links. Its optional ``--bucket`` lookup asks the gateway for verified
upload badges. ``r4 intake push`` transfers selected files through resumable
server manifests, and ``r4 intake status`` reads one durable upload manifest.
No verb persists local job state; durable batches and transfers belong to UMRS.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import stat
import sys
import tempfile
import time
from argparse import ArgumentParser, Namespace, _SubParsersAction
from contextlib import suppress
from pathlib import Path
from typing import Any, BinaryIO, Iterator

from ..files import FilesClient
from .base import CommandHandler
from .intake_push import push_entry
from .registry import command

_READ_CHUNK_BYTES = 1024 * 1024
_SHA256_HEX_RE = re.compile(r"[0-9a-f]{64}\Z")
_SELECTION_DIGEST_RE = re.compile(r"sha256:([0-9a-f]{64})\Z")
_VERIFY_POLL_LIMIT = 120
_VERIFY_POLL_INTERVAL_SECONDS = 0.25
_VERIFY_POLL_TIMEOUT_SECONDS = _VERIFY_POLL_LIMIT * _VERIFY_POLL_INTERVAL_SECONDS


@command
class IntakeCommand(CommandHandler):
    """``r4 intake`` — local input inventories and resumable uploads."""

    name = "intake"
    help = "Inspect or upload local input files"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description="Inspect local inputs, upload them, or read durable upload state.",
        )
        verbs = parser.add_subparsers(dest="intake_command", metavar="<command>")
        tree = verbs.add_parser(
            "tree",
            help="List regular files recursively with sizes and SHA-256 digests",
            description=(
                "List regular files below DIRECTORY using stable relative POSIX paths. "
                "Symbolic links, directories, and other file types are not included."
            ),
        )
        tree.add_argument("directory", metavar="DIRECTORY", help="Local directory to inspect")
        tree.add_argument(
            "--select",
            action="append",
            default=[],
            metavar="PATH",
            help="Inventory only this root-relative file or directory (repeatable)",
        )
        tree.add_argument(
            "--json",
            action="store_true",
            help="Emit one JSON document containing the root and file entries",
        )
        tree.add_argument(
            "--manifest",
            metavar="PATH",
            help="Write a canonical selection manifest to this local path",
        )
        tree.add_argument(
            "--bucket",
            metavar="BUCKET",
            help="Annotate files with verified upload state from the gateway lookup",
        )
        tree.add_argument(
            "--batch",
            metavar="NAME",
            help="Scope lookup badges to this upload batch",
        )
        tree.add_argument(
            "--ext",
            action="append",
            metavar="SUFFIX",
            help=(
                "Retain only files with this suffix, case-insensitively "
                "(repeatable; for example .mp4)"
            ),
        )
        status = verbs.add_parser(
            "status",
            help="Read one resumable upload's durable server state",
            description=(
                "Read one existing resumable upload through the gateway without "
                "transferring data or changing its state."
            ),
        )
        status.add_argument("upload_id", metavar="UPLOAD_ID", help="Server upload identifier")
        status.add_argument(
            "--json",
            action="store_true",
            help="Print the decoded server response as JSON",
        )
        push = verbs.add_parser(
            "push",
            help="Upload selected regular files with resumable server manifests",
            description=(
                "Upload selected regular files below DIRECTORY, or the verified entries "
                "in MANIFEST below --root. Existing verified objects are skipped and "
                "exactly matching open manifests are resumed."
            ),
        )
        source = push.add_mutually_exclusive_group(required=True)
        source.add_argument(
            "directory", nargs="?", metavar="DIRECTORY", help="Local input directory"
        )
        source.add_argument(
            "--manifest",
            metavar="PATH",
            help="Upload the verified selection in this schema-1 tree manifest",
        )
        push.add_argument(
            "--root",
            metavar="DIRECTORY",
            help="Local root beneath which manifest paths are resolved (manifest mode only)",
        )
        push.add_argument(
            "--bucket",
            required=True,
            metavar="BUCKET",
            help="Destination bucket (required)",
        )
        push.add_argument(
            "--select",
            action="append",
            metavar="PATH",
            help=(
                "Upload only this root-relative file or directory; repeat to combine "
                "selections (default: the whole tree)"
            ),
        )
        push.add_argument(
            "--ext",
            action="append",
            default=[],
            metavar="SUFFIX",
            help=(
                "Upload only files with this suffix, case-insensitively "
                "(repeatable; for example .mp4)"
            ),
        )
        push.add_argument(
            "--batch",
            "--batch-id",
            dest="batch",
            metavar="NAME",
            help="Attach this server-side input batch identifier to each upload",
        )
        push.add_argument(
            "--json",
            action="store_true",
            help="Emit one JSON document containing the root and upload results",
        )
        push.add_argument(
            "--dry-run",
            action="store_true",
            help="Preview verified, resumable, and pending files without transferring bytes",
        )
        push.add_argument(
            "--transfer",
            choices=("auto", "relay", "direct"),
            default="auto",
            help="Upload transfer: auto uses direct when allowed, relay always uses UMRS",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        if getattr(args, "intake_command", None) == "status":
            return _status(args)
        if getattr(args, "intake_command", None) == "push":
            return _push(args)
        if getattr(args, "intake_command", None) != "tree":
            print("Usage: r4 intake tree|push|status (see --help)", file=sys.stderr)
            return 2
        return _tree(args)


def _push(args: Namespace) -> int:
    option_error = _push_option_error(args)
    if option_error is not None:
        print(f"Error: {option_error}", file=sys.stderr)
        return 2
    try:
        root, entries = _push_inputs(args)
    except (OSError, ValueError) as exc:
        print(f"Error: {_os_error(exc) if isinstance(exc, OSError) else exc}", file=sys.stderr)
        return 1
    as_json = bool(getattr(args, "json", False))
    dry_run = bool(getattr(args, "dry_run", False))
    if not entries:
        if dry_run:
            _print_dry_run_results(root, [], as_json=as_json)
        else:
            _print_push_results(root, [], as_json=as_json)
        return 0

    try:
        return _push_entries(
            FilesClient(),
            root,
            entries,
            args.bucket,
            args.batch,
            as_json=as_json,
            dry_run=dry_run,
            transfer=args.transfer,
        )
    except Exception as exc:  # noqa: BLE001 - gateway errors become clean CLI errors
        print(f"Error: intake push setup failed: {exc}", file=sys.stderr)
        return 1


def _push_option_error(args: Namespace) -> str | None:
    manifest_path = getattr(args, "manifest", None)
    root = getattr(args, "root", None)
    if manifest_path is not None and not root:
        return "--root is required with --manifest"
    if manifest_path is None and root is not None:
        return "--root requires --manifest"
    if manifest_path is not None and getattr(args, "select", None):
        return "--select cannot be used with --manifest"
    return None


def _push_inputs(args: Namespace) -> tuple[Path, list[dict[str, Any]]]:
    manifest_path = getattr(args, "manifest", None)
    if manifest_path is None:
        root = _root_directory(args.directory)
        return root, list(
            _inventory(root, extension=getattr(args, "ext", None), selections=args.select)
        )

    root = _root_directory(args.root)
    entries = load_selection_manifest(Path(manifest_path).expanduser())
    _verify_manifest_entries(root, entries)
    return root, entries


def _verify_manifest_entries(root: Path, entries: list[dict[str, Any]]) -> None:
    """Check selected local files before constructing an upload client."""
    for entry in entries:
        path = _selection_path(root, entry["path"])
        if not _is_regular_file(path):
            raise ValueError(f"intake entry is not a regular file: {entry['path']}")
        actual = _describe_file(path, entry["path"])
        if actual["size"] != entry["size"]:
            raise ValueError(f"local file size changed since inventory: {entry['path']}")
        if actual["sha256"] != entry["sha256"]:
            raise ValueError(f"local file content changed since inventory: {entry['path']}")


def _push_entries(
    client: FilesClient,
    root: Path,
    entries: list[dict[str, Any]],
    bucket: str,
    batch: str | None,
    *,
    as_json: bool = False,
    dry_run: bool = False,
    transfer: str = "relay",
) -> int:
    root_label = root.name or "root"
    states = _lookup_states(client, bucket, entries, root_label=root_label, batch_id=batch)
    pending = [entry for entry in entries if states.get(entry["path"]) != "present_verified"]
    manifests = _open_manifests(client, bucket, root_label) if pending else {}

    if dry_run:
        return _dry_run_entries(
            root,
            entries,
            bucket,
            root_label,
            batch,
            states,
            manifests,
            as_json=as_json,
        )
    return _upload_entries(
        client,
        root,
        entries,
        bucket,
        root_label,
        batch,
        states,
        manifests,
        as_json=as_json,
        transfer=transfer,
    )


def _upload_entries(
    client: FilesClient,
    root: Path,
    entries: list[dict[str, Any]],
    bucket: str,
    root_label: str,
    batch: str | None,
    states: dict[str, str],
    manifests: dict[str, list[dict[str, Any]]],
    *,
    as_json: bool,
    transfer: str = "relay",
) -> int:
    failed = False
    results: list[dict[str, str]] = []
    for entry in entries:
        path = entry["path"]
        status, result_failed = _push_entry_result(
            client, root, entry, bucket, root_label, batch, manifests, states, transfer
        )
        if as_json:
            results.append({"path": path, "status": status})
        else:
            print(f"{path}\t{status}", file=sys.stderr if result_failed else sys.stdout)
        failed = failed or result_failed
    _print_push_results(root, results, as_json=as_json)
    return int(failed)


def _push_entry_result(
    client: FilesClient,
    root: Path,
    entry: dict[str, Any],
    bucket: str,
    root_label: str,
    batch: str | None,
    manifests: dict[str, list[dict[str, Any]]],
    states: dict[str, str],
    transfer: str = "relay",
) -> tuple[str, bool]:
    if states.get(entry["path"]) == "present_verified":
        return "present_verified", False
    return _push_one(client, root, entry, bucket, root_label, batch, manifests, transfer)


def _print_push_results(root: Path, results: list[dict[str, str]], *, as_json: bool) -> None:
    if as_json:
        print(json.dumps({"root": str(root), "files": results}, indent=2))


def _dry_run_entries(
    root: Path,
    entries: list[dict[str, Any]],
    bucket: str,
    root_label: str,
    batch: str | None,
    states: dict[str, str],
    manifests: dict[str, list[dict[str, Any]]],
    *,
    as_json: bool,
) -> int:
    results = [
        _dry_run_entry(entry, bucket, root_label, batch, states, manifests) for entry in entries
    ]
    _print_dry_run_results(root, results, as_json=as_json)
    return 0


def _dry_run_entry(
    entry: dict[str, Any],
    bucket: str,
    root_label: str,
    batch: str | None,
    states: dict[str, str],
    manifests: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    path = entry["path"]
    if states.get(path) == "present_verified":
        return {"path": path, "status": "verified", "action": "skip"}
    manifest = _matching_manifest(manifests, entry, bucket, root_label=root_label, batch_id=batch)
    if manifest is None:
        return {"path": path, "status": "pending", "action": "upload"}
    return {
        "path": path,
        "status": "resumable",
        "action": "resume",
        "manifest_id": manifest.get("manifest_id"),
    }


def _print_dry_run_results(root: Path, results: list[dict[str, Any]], *, as_json: bool) -> None:
    summary = {
        status: sum(result["status"] == status for result in results)
        for status in ("verified", "resumable", "pending")
    }
    if as_json:
        print(
            json.dumps(
                {
                    "root": str(root),
                    "dry_run": True,
                    "files": results,
                    "summary": summary,
                    "bytes_transferred": 0,
                },
                indent=2,
            )
        )
        return
    for result in results:
        detail = {
            "verified": "already verified",
            "resumable": f"would resume upload {result.get('manifest_id')}",
            "pending": "would upload",
        }[result["status"]]
        print(f"{result['status']}\t{result['path']}\t{detail}")
    print(
        "Dry run: "
        f"{summary['verified']} verified, {summary['resumable']} resumable, "
        f"{summary['pending']} pending."
    )
    print("No bytes transferred.")


def _push_one(
    client: FilesClient,
    root: Path,
    entry: dict[str, Any],
    bucket: str,
    root_label: str,
    batch: str | None,
    manifests: dict[str, list[dict[str, Any]]],
    transfer: str = "relay",
) -> tuple[str, bool]:
    try:
        result = push_entry(
            client,
            root,
            entry,
            bucket,
            root_label=root_label,
            batch_id=batch,
            resume_manifest=_matching_manifest(
                manifests, entry, bucket, root_label=root_label, batch_id=batch
            ),
            transfer=transfer,
        )
        return _push_result_status(_settle_upload(client, result))
    except Exception as exc:  # noqa: BLE001 - report this file and continue the batch
        return _push_failure(exc), True


def _push_failure(exc: Exception) -> str:
    details = getattr(exc, "details", {})
    code = details.get("code") if isinstance(details, dict) else None
    if (
        getattr(exc, "status_code", None) == 409
        and isinstance(code, str)
        and code.startswith("intake.")
    ):
        return f"failed: intake upload conflict ({code}): {exc}"
    return f"failed: {exc}"


def _upload_status(result: Any) -> str | None:
    if not isinstance(result, dict):
        return None
    manifest = result.get("manifest")
    status = result.get("status")
    if status == "ok" and isinstance(manifest, dict):
        status = manifest.get("status", "assembled")
    elif status is None and isinstance(manifest, dict):
        status = manifest.get("status")
    return status if isinstance(status, str) else None


def _sleep_before_verification_poll(deadline: float) -> None:
    """Sleep for the next poll without crossing the elapsed-time deadline."""
    remaining = deadline - time.monotonic()
    if remaining > 0:
        time.sleep(min(_VERIFY_POLL_INTERVAL_SECONDS, remaining))


def _settle_upload(client: FilesClient, result: dict[str, Any]) -> dict[str, Any]:
    """Poll a verifying record until its verdict, attempt cap, or time deadline."""
    if _upload_status(result) != "verifying":
        return result
    manifest = result.get("manifest")
    upload_id = (
        manifest.get("manifest_id")
        if isinstance(manifest, dict)
        else result.get("manifest_id", result.get("upload_id"))
    )
    if not isinstance(upload_id, str) or not upload_id:
        return result
    deadline = time.monotonic() + _VERIFY_POLL_TIMEOUT_SECONDS
    for attempt in range(_VERIFY_POLL_LIMIT):
        if time.monotonic() >= deadline:
            break
        state = client.get_upload_state(upload_id)
        if _upload_status(state) in {"verified", "already_present", "failed", "mismatch"}:
            return state
        if attempt + 1 < _VERIFY_POLL_LIMIT:
            _sleep_before_verification_poll(deadline)
    return {
        "status": "failed",
        "manifest": {"manifest_id": upload_id, "status": "failed"},
        "error": "verification did not finish before the polling limit",
    }


def _lookup_states(
    client: FilesClient,
    bucket: str,
    entries: list[dict[str, Any]],
    *,
    root_label: str,
    batch_id: str | None = None,
) -> dict[str, str]:
    states: dict[str, str] = {}
    expected = {entry["path"]: entry for entry in entries}
    for offset in range(0, len(entries), 1000):
        chunk = entries[offset : offset + 1000]
        response = client.lookup_uploads(bucket, chunk, root_label=root_label, batch_id=batch_id)
        returned = response.get("items") if isinstance(response, dict) else None
        if not isinstance(returned, list) or len(returned) != len(chunk):
            raise ValueError("lookup response returned an incomplete file list")
        for item in returned:
            path, state = _validated_lookup_item(item, expected)
            if path in states:
                raise ValueError(f"lookup response contains a duplicate path: {path}")
            states[path] = state
    return states


def _open_manifests(
    client: FilesClient, bucket: str, root_label: str
) -> dict[str, list[dict[str, Any]]]:
    response = client.list_upload_manifests(
        bucket, prefix=f"intake/local/{root_label}/", status="uploading"
    )
    returned = response.get("manifests") if isinstance(response, dict) else None
    if not isinstance(returned, list):
        raise ValueError("manifest listing response must contain a 'manifests' list")
    manifests: dict[str, list[dict[str, Any]]] = {}
    for manifest in returned:
        if not isinstance(manifest, dict):
            raise ValueError("manifest listing contains an invalid entry")
        if manifest.get("status", "uploading") != "uploading":
            continue
        key = manifest.get("key")
        if isinstance(key, str):
            manifests.setdefault(key, []).append(manifest)
    return manifests


def _matching_manifest(
    manifests: dict[str, list[dict[str, Any]]],
    entry: dict[str, Any],
    bucket: str,
    *,
    root_label: str,
    batch_id: str | None = None,
) -> dict[str, Any] | None:
    key = f"intake/local/{root_label}/{entry['path']}"
    expected = {
        "bucket": bucket,
        "key": key,
        "size": entry["size"],
        "sha256_declared": entry["sha256"],
        "client_relpath": entry["path"],
        "root_label": root_label,
        "batch_id": batch_id,
    }
    for manifest in manifests.get(key, []):
        if all(manifest.get(field) == value for field, value in expected.items()):
            return manifest
    return None


def _push_result_status(result: Any) -> tuple[str, bool]:
    if not isinstance(result, dict):
        return "failed: upload did not complete", True
    status = _upload_status(result)
    if not isinstance(status, str) or not status:
        return "failed: upload did not complete", True
    if status == "verifying":
        return "verifying (in progress)", False
    if status == "failed" and result.get("error"):
        return f"failed: {result['error']}", True
    successful = {
        "ok",
        "success",
        "assembled",
        "verified",
        "already_present",
        "present_verified",
        "uploaded",
        "completed",
    }
    if status in successful:
        return status, False
    return f"failed: server returned {status}", True


def _status(args: Namespace) -> int:
    try:
        response = FilesClient().get_upload_state(args.upload_id)
    except Exception as exc:  # noqa: BLE001 - gateway errors become clean CLI errors
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(response, indent=2, sort_keys=True))
    else:
        _print_upload_status(args.upload_id, response)
    return 0


def _print_upload_status(upload_id: str, response: dict[str, Any]) -> None:
    manifest = response.get("manifest")
    if not isinstance(manifest, dict):
        manifest = response
    print(f"Upload: {upload_id}")
    state = manifest.get("status", manifest.get("state"))
    if state is not None:
        print(f"State: {state}")
    if "received_parts" in manifest:
        print(f"Received parts: {_received_parts_summary(manifest['received_parts'])}")


def _received_parts_summary(parts: Any) -> str:
    if isinstance(parts, int) and not isinstance(parts, bool):
        return str(parts)
    if isinstance(parts, list):
        return ", ".join(str(part) for part in parts) if parts else "none"
    return json.dumps(parts)


def _tree(args: Namespace) -> int:
    manifest_path = getattr(args, "manifest", None)
    try:
        root = _root_directory(args.directory)
        _validate_manifest_destination(manifest_path)
        entries = list(_inventory(root, args.ext, args.select, manifest_path))
    except (OSError, ValueError) as exc:
        detail = _os_error(exc) if isinstance(exc, OSError) else str(exc)
        print(f"r4 intake tree: {detail}", file=sys.stderr)
        return 1

    if manifest_path is not None:
        try:
            manifest_bytes = _manifest_bytes(entries)
            _write_manifest(Path(manifest_path).expanduser(), manifest_bytes)
        except OSError as exc:
            detail = _manifest_write_error(exc)
            print(f"r4 intake tree: cannot write manifest: {detail}", file=sys.stderr)
            return 1

    bucket = getattr(args, "bucket", None)
    if bucket is not None:
        try:
            entries = _lookup_entries(
                bucket,
                entries,
                root_label=root.name or "root",
                batch_id=getattr(args, "batch", None),
            )
        except Exception as exc:  # noqa: BLE001 - gateway errors become clean CLI errors
            print(f"r4 intake tree: upload lookup failed: {exc}", file=sys.stderr)
            return 1

    if args.json:
        print(json.dumps({"root": str(root), "files": entries}, indent=2))
    else:
        _print_text_entries(entries, bucket=bucket is not None)
    return 0


def _validate_manifest_destination(manifest_path: str | None) -> None:
    if manifest_path is None:
        return
    path = Path(manifest_path).expanduser()
    if path.is_symlink():
        raise ValueError(f"manifest destination must not be a symbolic link: {path}")


def _write_manifest(destination: Path, manifest_bytes: bytes) -> None:
    """Write completed bytes to a sibling, then atomically replace the destination."""
    descriptor, temporary_name = tempfile.mkstemp(
        dir=destination.parent, prefix=f".{destination.name}-", suffix=".tmp"
    )
    try:
        remaining = memoryview(manifest_bytes)
        while remaining:
            written = os.write(descriptor, remaining)
            if written <= 0:
                raise OSError("manifest temporary file write made no progress")
            remaining = remaining[written:]
        os.close(descriptor)
        descriptor = -1
        os.replace(temporary_name, destination)
    except BaseException:
        if descriptor >= 0:
            with suppress(OSError):
                os.close(descriptor)
        with suppress(OSError):
            os.unlink(temporary_name)
        raise


def _manifest_write_error(exc: OSError) -> str:
    if exc.filename2:
        return f"{exc.filename2}: {exc.strerror or exc}"
    return _os_error(exc)


def _root_directory(raw_path: str) -> Path:
    root = Path(raw_path).expanduser().absolute()
    if root.is_symlink():
        raise NotADirectoryError(f"directory must not be a symbolic link: {root}")
    if not root.exists():
        raise FileNotFoundError(f"directory does not exist: {root}")
    if not root.is_dir():
        raise NotADirectoryError(f"path is not a directory: {root}")
    return root


def _inventory(
    root: Path,
    extension: str | list[str] | None,
    selections: list[str] | None = None,
    manifest_path: str | None = None,
) -> Iterator[dict[str, Any]]:
    suffixes = _extension_suffixes(extension)
    paths = _selected_paths(root, selections) if selections else _regular_files(root)
    excluded_path = (
        Path(os.path.abspath(Path(manifest_path).expanduser()))
        if manifest_path is not None
        else None
    )
    for path in paths:
        if Path(os.path.abspath(path)) == excluded_path:
            continue
        relative_path = path.relative_to(root).as_posix()
        if not suffixes or path.name.lower().endswith(suffixes):
            yield _describe_file(path, relative_path)


def _extension_suffixes(extension: str | list[str] | None) -> tuple[str, ...]:
    extensions = [extension] if isinstance(extension, str) else extension or []
    suffixes = []
    for item in extensions:
        suffix = _extension_suffix(item)
        if suffix is not None:
            suffixes.append(suffix)
    return tuple(suffixes)


def _extension_suffix(extension: str | None) -> str | None:
    suffix = extension.lower() if extension else None
    if suffix and not suffix.startswith("."):
        return f".{suffix}"
    return suffix


def _regular_files(root: Path) -> list[Path]:
    return sorted(
        (path for path in root.rglob("*") if _is_regular_file(path)),
        key=lambda path: path.relative_to(root).as_posix(),
    )


def _selected_paths(root: Path, selections: list[str]) -> list[Path]:
    """Return the sorted union of regular files named by root-relative selections."""
    selected: dict[str, Path] = {}
    for raw_path in selections:
        path = _selection_path(root, raw_path)
        candidates = [path] if _is_regular_file(path) else path.rglob("*")
        for candidate in candidates:
            if _is_regular_file(candidate):
                relative_path = candidate.relative_to(root).as_posix()
                selected[relative_path] = candidate
    return [selected[relative_path] for relative_path in sorted(selected)]


def _selection_path(root: Path, raw_path: str) -> Path:
    """Validate a selection without resolving or following symbolic links."""
    relative = Path(raw_path)
    if not raw_path or relative.is_absolute() or relative.drive:
        raise ValueError(f"selection must be root-relative, not absolute: {raw_path}")
    if ".." in relative.parts:
        raise ValueError(f"selection must not contain parent traversal '..': {raw_path}")

    selected = root / relative
    _validate_selection_components(root, relative, raw_path)
    mode = selected.lstat().st_mode
    if not stat.S_ISREG(mode) and not stat.S_ISDIR(mode):
        raise ValueError(f"selection is not a regular file or directory: {raw_path}")
    return selected


def _validate_selection_components(root: Path, relative: Path, raw_path: str) -> None:
    current = root
    for part in relative.parts:
        current = current / part
        try:
            mode = current.lstat().st_mode
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"selection does not exist: {raw_path}") from exc
        if stat.S_ISLNK(mode):
            raise ValueError(f"selection must not contain symbolic links: {raw_path}")
        if current != root / relative and not stat.S_ISDIR(mode):
            raise NotADirectoryError(f"selection has a non-directory parent: {raw_path}")


def _is_regular_file(path: Path) -> bool:
    """Inspect the directory entry itself, never a symbolic-link target."""
    return stat.S_ISREG(path.lstat().st_mode)


def _open_regular_for_hash(path: Path) -> BinaryIO:
    """Open a regular file without following a final symlink."""
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if not nofollow and not _is_regular_file(path):
        raise ValueError(f"intake entry is not a regular file: {path}")
    descriptor = os.open(path, os.O_RDONLY | nofollow)
    try:
        opened = os.fstat(descriptor)
        if not stat.S_ISREG(opened.st_mode):
            raise ValueError(f"intake entry is not a regular file: {path}")
        if not nofollow:
            current = path.lstat()
            if not stat.S_ISREG(current.st_mode) or (
                current.st_dev,
                current.st_ino,
            ) != (opened.st_dev, opened.st_ino):
                raise ValueError(f"intake entry changed while opening: {path}")
        stream = os.fdopen(descriptor, "rb")
        descriptor = -1
        return stream
    finally:
        if descriptor >= 0:
            os.close(descriptor)


def _describe_file(path: Path, relative_path: str) -> dict[str, Any]:
    digest = hashlib.sha256()
    size = 0
    with _open_regular_for_hash(path) as stream:
        while chunk := stream.read(_READ_CHUNK_BYTES):
            digest.update(chunk)
            size += len(chunk)
    return {"path": relative_path, "size": size, "sha256": digest.hexdigest()}


def _manifest_bytes(entries: list[dict[str, Any]]) -> bytes:
    """Serialize selected records and digest their canonical JSON files array."""
    files_bytes = json.dumps(entries, sort_keys=True, separators=(",", ":")).encode("utf-8")
    manifest = {
        "schema_version": 1,
        "files": entries,
        "selection_digest": f"sha256:{hashlib.sha256(files_bytes).hexdigest()}",
    }
    return json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")


def load_selection_manifest(manifest_path: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """Load and validate a schema-1 selection manifest without accessing its files."""
    try:
        raw_manifest = Path(manifest_path).read_bytes()
    except (OSError, ValueError) as exc:
        raise ValueError(f"cannot read selection manifest {manifest_path}: {exc}") from exc
    try:
        manifest = json.loads(raw_manifest)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"selection manifest is not valid UTF-8 JSON: {exc}") from exc
    files = _validated_manifest_root(manifest)
    entries = [_validated_manifest_entry(entry) for entry in files]
    paths = [entry["path"] for entry in entries]
    if len(set(paths)) != len(paths):
        raise ValueError("selection manifest contains a duplicate path")
    _validate_selection_digest(manifest.get("selection_digest"), files)
    return entries


def _validated_manifest_root(manifest: Any) -> list[Any]:
    if not isinstance(manifest, dict):
        raise ValueError("selection manifest root must be a JSON object")
    if type(manifest.get("schema_version")) is not int or manifest["schema_version"] != 1:
        raise ValueError("selection manifest schema_version must be the integer 1")

    files = manifest.get("files")
    if not isinstance(files, list):
        raise ValueError("selection manifest files must be an array")
    return files


def _validated_manifest_entry(entry: Any) -> dict[str, Any]:
    if not isinstance(entry, dict):
        raise ValueError("selection manifest file entries must be JSON objects")
    path = entry.get("path")
    if not isinstance(path, str):
        raise ValueError("selection manifest file path must be a string")
    _validate_manifest_path(path)
    size = entry.get("size")
    if type(size) is not int or size < 0:
        raise ValueError(f"selection manifest size must be a non-negative integer: {path}")
    sha256 = entry.get("sha256")
    if not isinstance(sha256, str) or _SHA256_HEX_RE.fullmatch(sha256) is None:
        raise ValueError(f"selection manifest sha256 must be 64 lowercase hex characters: {path}")
    return {"path": path, "size": size, "sha256": sha256}


def _validate_manifest_path(path: str) -> None:
    if not path or any(character in path for character in ("\x00", "\\")):
        raise ValueError(
            f"selection manifest path is not a canonical relative POSIX path: {path!r}"
        )
    relative = Path(path)
    if relative.is_absolute() or relative.drive:
        raise ValueError(f"selection manifest path must be relative: {path}")
    if ".." in relative.parts:
        raise ValueError(f"selection manifest path must not contain parent traversal: {path}")
    if any(part in {"", "."} for part in path.split("/")):
        raise ValueError(f"selection manifest path is not canonical: {path}")


def _validate_selection_digest(digest: Any, files: list[Any]) -> None:
    if not isinstance(digest, str):
        raise ValueError("selection manifest selection_digest must be a string")
    match = _SELECTION_DIGEST_RE.fullmatch(digest)
    if match is None:
        raise ValueError("selection manifest selection_digest must be sha256:<64 lowercase hex>")
    canonical_files = json.dumps(files, sort_keys=True, separators=(",", ":")).encode("utf-8")
    expected = hashlib.sha256(canonical_files).hexdigest()
    if not hmac.compare_digest(match.group(1), expected):
        raise ValueError("selection manifest selection_digest does not match its files array")


def _print_text_entries(entries: list[dict[str, Any]], *, bucket: bool) -> None:
    for entry in entries:
        line = f"{entry['path']}\t{entry['size']}\t{entry['sha256']}"
        if bucket:
            line += f"\t{entry['state']}"
        print(line)


def _lookup_entries(
    bucket: str,
    entries: list[dict[str, Any]],
    *,
    root_label: str = "root",
    batch_id: str | None = None,
) -> list[dict[str, Any]]:
    """Attach states only after validating the complete server response."""
    if not entries:
        return entries

    client = FilesClient()
    states: dict[str, str] = {}
    for start in range(0, len(entries), 1000):
        states.update(
            _lookup_chunk(
                client,
                bucket,
                entries[start : start + 1000],
                root_label,
                batch_id=batch_id,
            )
        )
    return [{**entry, "state": states[entry["path"]]} for entry in entries]


def _lookup_chunk(
    client: FilesClient,
    bucket: str,
    entries: list[dict[str, Any]],
    root_label: str,
    *,
    batch_id: str | None = None,
) -> dict[str, str]:
    lookup_kwargs: dict[str, Any] = {"root_label": root_label}
    if batch_id is not None:
        lookup_kwargs["batch_id"] = batch_id
    response = client.lookup_uploads(bucket, entries, **lookup_kwargs)
    returned = response.get("items") if isinstance(response, dict) else None
    if not isinstance(returned, list):
        raise ValueError("lookup response must contain an 'items' list")
    if len(returned) != len(entries):
        raise ValueError(f"lookup response returned {len(returned)} files; expected {len(entries)}")

    expected = {entry["path"]: entry for entry in entries}
    states: dict[str, str] = {}
    for item in returned:
        path, state = _validated_lookup_item(item, expected)
        if path in states:
            raise ValueError(f"lookup response contains a duplicate path: {path}")
        states[path] = state
    return states


def _validated_lookup_item(item: Any, expected: dict[str, dict[str, Any]]) -> tuple[str, str]:
    if not isinstance(item, dict) or not isinstance(item.get("rel_path"), str):
        raise ValueError("lookup response contains an invalid file entry")
    path = item["rel_path"]
    local = expected.get(path)
    if local is None:
        raise ValueError(f"lookup response contains an unexpected path: {path}")
    state = item.get("state")
    if state not in {"absent", "in_progress", "present_verified", "present_changed"}:
        raise ValueError(f"lookup response has no valid state for: {path}")
    if state == "present_verified":
        for field in ("size", "sha256"):
            if item.get(field) != local[field]:
                raise ValueError(f"lookup response {field} mismatch for: {path}")
    return path, state


def _os_error(exc: OSError) -> str:
    if exc.filename:
        return f"{exc.filename}: {exc.strerror or exc}"
    return str(exc)
