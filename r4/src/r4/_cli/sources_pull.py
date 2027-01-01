"""Import a read-only WebDAV folder through the native intake (ADR-131 S-3).

The S-1 adapter belongs to UMRS, whose internals are not an r4 import
boundary.  The default adapter consequently runs in a short-lived, local
worker process.  By default, only that worker imports the optional UMRS extra
and holds the WebDAV session; an explicitly injected session loads the adapter
in the caller for offline use.  The r4 process sends intake metadata and file
bytes through :class:`r4.files.FilesClient`.  Remote files are spooled privately
so the existing resumable intake engine can replay parts and verify their SHA-256.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from argparse import ArgumentParser, Namespace, _SubParsersAction
from collections.abc import Mapping
from dataclasses import dataclass
from fnmatch import fnmatchcase
from importlib import import_module
from pathlib import Path
from typing import Any, BinaryIO, cast
from urllib.parse import urlsplit

from ..external_sources import SOURCE_ID_RE
from ..files import FilesClient
from .base import CommandHandler
from .intake_push import push_entry
from .registry import command

_DEFAULT_BUCKET = "r4-data"
_READ_CHUNK_BYTES = 1024 * 1024
_LOOKUP_BATCH_SIZE = 1000
_KEYRING_SERVICE = "r4.webdav"
_USERNAME_ENV = ("R4_WEBDAV_USERNAME", "NEXTCLOUD_USERNAME")
_PASSWORD_ENV = ("R4_WEBDAV_PASSWORD", "NEXTCLOUD_PASSWORD", "NEXTCLOUD_APP_PASSWORD")
_WORKER_MODULE = "r4._cli.sources_pull"
_INSTALL_MESSAGE = (
    "r4 sources pull requires the optional UMRS WebDAV adapter and its client "
    "dependencies. Install the UMRS client extra from this checkout: "
    'pip install -e "./umrs/src[client]".'
)


@dataclass(frozen=True)
class _RemoteEntry:
    path: str
    is_dir: bool
    size: int | None
    remote_version: str | None

    @property
    def etag(self) -> str | None:
        return self.remote_version


class _WorkerSource:
    """Parent-side handle for the isolated S-1 adapter worker."""

    def __init__(self, process: subprocess.Popen[bytes]) -> None:
        self._process = process

    def list(self, path: str = "") -> list[_RemoteEntry]:
        response = self._request({"operation": "list", "path": path})
        entries = response.get("entries")
        if not isinstance(entries, list):
            raise ValueError("WebDAV worker returned an invalid listing")
        return [_remote_entry(item) for item in entries]

    def open(self, path: str, destination: Path) -> dict[str, Any]:
        """Stream one remote file into *destination*, returning its intake entry."""
        response = self._request({"operation": "open", "path": path}, destination)
        return _download_entry(path, response)

    def checksum(self, path: str) -> str | None:
        response = self._request({"operation": "checksum", "path": path})
        value = response.get("checksum")
        if value is not None and not isinstance(value, str):
            raise ValueError("WebDAV worker returned an invalid checksum")
        return value

    def close(self) -> None:
        process = self._process
        if process.stdin is not None and not process.stdin.closed:
            process.stdin.close()
        if process.stdout is not None:
            process.stdout.close()
        if process.stderr is not None:
            process.stderr.close()
        if process.poll() is None:
            process.wait(timeout=30)

    def _request(self, request: dict[str, Any], destination: Path | None = None) -> dict[str, Any]:
        process = self._process
        if process.stdin is None or process.stdout is None:
            raise RuntimeError("WebDAV worker pipes are unavailable")
        process.stdin.write(json.dumps(request, separators=(",", ":")).encode() + b"\n")
        process.stdin.flush()
        header = process.stdout.readline()
        if not header:
            raise RuntimeError(_worker_failure(process))
        try:
            response = json.loads(header)
        except (TypeError, ValueError) as exc:
            raise RuntimeError("WebDAV worker returned an invalid response") from exc
        if not isinstance(response, dict):
            raise RuntimeError("WebDAV worker returned an invalid response")
        if response.get("error"):
            raise RuntimeError(str(response["error"]))
        if destination is not None:
            _receive_file(cast(BinaryIO, process.stdout), destination, response)
        return response


def _remote_entry(value: Any) -> _RemoteEntry:
    if not isinstance(value, Mapping):
        raise ValueError("WebDAV worker returned an invalid listing entry")
    path = _relative_path(value.get("path"))
    size = value.get("size")
    version = value.get("remote_version")
    if size is not None and (type(size) is not int or size < 0):
        raise ValueError("WebDAV worker returned an invalid file size")
    if version is not None and not isinstance(version, str):
        raise ValueError("WebDAV worker returned an invalid remote version")
    return _RemoteEntry(path, bool(value.get("is_dir")), size, version)


def _download_entry(path: str, response: Mapping[str, Any]) -> dict[str, Any]:
    size = response.get("size")
    digest = response.get("sha256")
    if type(size) is not int or size < 0 or not isinstance(digest, str):
        raise ValueError("WebDAV worker returned invalid file metadata")
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("WebDAV worker returned an invalid file digest")
    return {"path": path, "size": size, "sha256": digest}


def _receive_file(stream: BinaryIO, destination: Path, response: Mapping[str, Any]) -> None:
    size = response.get("size")
    if type(size) is not int or size < 0:
        raise ValueError("WebDAV worker returned an invalid file size")
    destination.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    remaining = size
    with destination.open("wb") as output:
        while remaining:
            chunk = stream.read(min(_READ_CHUNK_BYTES, remaining))
            if not chunk:
                raise RuntimeError("WebDAV worker ended a file early")
            output.write(chunk)
            digest.update(chunk)
            remaining -= len(chunk)
    if digest.hexdigest() != response.get("sha256"):
        raise ValueError("WebDAV worker file digest does not match its metadata")


def _worker_failure(process: subprocess.Popen[bytes]) -> str:
    if process.poll() is None:
        process.terminate()
    stderr = process.stderr.read().decode(errors="replace") if process.stderr else ""
    process.wait(timeout=30)
    if "ModuleNotFoundError" in stderr or "No module named" in stderr:
        return _INSTALL_MESSAGE
    return "WebDAV worker stopped before returning a response"


def _start_worker(
    webdav_url: str, remote_dir: str, credential: tuple[str, str] | None
) -> _WorkerSource:
    environment = dict(os.environ)
    for name in _PASSWORD_ENV:
        environment.pop(name, None)
    source_root = str(Path(__file__).resolve().parents[2])
    existing_path = environment.get("PYTHONPATH")
    environment["PYTHONPATH"] = os.pathsep.join(
        [source_root, existing_path] if existing_path else [source_root]
    )
    process = subprocess.Popen(
        [sys.executable, "-B", "-m", _WORKER_MODULE],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=environment,
    )
    request = {"webdav_url": webdav_url, "remote_dir": remote_dir, "credential": credential}
    try:
        if process.stdin is None or process.stdout is None:
            raise RuntimeError("WebDAV worker pipes are unavailable")
        process.stdin.write(json.dumps(request, separators=(",", ":")).encode() + b"\n")
        process.stdin.flush()
        response = json.loads(process.stdout.readline())
        if response.get("error"):
            raise RuntimeError(str(response["error"]))
        if response.get("ready") is not True:
            raise RuntimeError("WebDAV worker did not initialize")
    except Exception:
        _stop_process(process)
        raise
    return _WorkerSource(process)


def _stop_process(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is None:
        process.terminate()
    for stream in (process.stdin, process.stdout, process.stderr):
        if stream is not None:
            stream.close()
    process.wait(timeout=30)


def _worker_main() -> int:
    """Run the adapter in a separate process; never call this from the CLI."""
    try:
        request = json.loads(sys.stdin.buffer.readline())
        source = _worker_source(request)
        _worker_write({"ready": True})
        for line in sys.stdin.buffer:
            request = json.loads(line)
            response = _worker_operation(source, request)
            if request.get("operation") != "open":
                _worker_write(response)
    except Exception as exc:  # noqa: BLE001 - the parent renders a safe CLI error
        _worker_write({"error": str(exc) or exc.__class__.__name__})
        return 1
    return 0


def _worker_source(request: Mapping[str, Any]) -> Any:
    try:
        # Dynamic loading keeps the UMRS import in this worker, not r4's process.
        sources = import_module("umrs.sources")
        requests = import_module("requests")
    except ImportError as exc:
        raise RuntimeError(_INSTALL_MESSAGE) from exc
    session = requests.Session()
    credential = request.get("credential")
    if credential is not None:
        session.auth = tuple(credential)
    return sources.WebDAVSource(request["webdav_url"], request["remote_dir"], session=session)


def _worker_operation(source: Any, request: Mapping[str, Any]) -> dict[str, Any]:
    operation = request.get("operation")
    path = request.get("path", "")
    if operation == "list":
        return {"entries": [_source_entry_dict(entry) for entry in source.list(path)]}
    if operation == "open":
        return _worker_open(source, path)
    if operation == "checksum":
        return {"checksum": source.checksum(path)}
    raise ValueError("unknown WebDAV worker operation")


def _worker_open(source: Any, path: str) -> dict[str, Any]:
    digest = hashlib.sha256()
    size = 0
    with tempfile.TemporaryFile() as spool:
        with source.open(path) as stream:
            for chunk in stream:
                spool.write(chunk)
                digest.update(chunk)
                size += len(chunk)
        _worker_write({"size": size, "sha256": digest.hexdigest()})
        spool.seek(0)
        while chunk := spool.read(_READ_CHUNK_BYTES):
            sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
    return {}


def _source_entry_dict(entry: Any) -> dict[str, Any]:
    return {
        "path": entry.path,
        "is_dir": entry.is_dir,
        "size": entry.size,
        "remote_version": entry.remote_version,
    }


def _worker_write(response: Mapping[str, Any]) -> None:
    payload = json.dumps(dict(response), separators=(",", ":")).encode("utf-8") + b"\n"
    sys.stdout.buffer.write(payload)
    sys.stdout.buffer.flush()


@command
class SourcesPullCommand(CommandHandler):
    """``r4 sources``: ``pull`` (the client lane) is here, the server-lane
    verbs are in :mod:`.sources_server`."""

    name = "sources"
    help = "Import files from read-only external sources"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(self.name, help=self.help, description=self.help)
        commands = parser.add_subparsers(dest="sources_command")
        pull_parser = commands.add_parser("pull", help="Import a WebDAV folder through the intake")
        pull_parser.add_argument("webdav_url", help="WebDAV endpoint URL")
        pull_parser.add_argument("remote_dir", help="Remote folder to import recursively")
        pull_parser.add_argument(
            "--source-id", default=None, help="Source identifier for provenance"
        )
        pull_parser.add_argument(
            "--bucket",
            default=None,
            help="Intake bucket (default: R4_SOURCES_BUCKET or r4-data)",
        )
        pull_parser.add_argument(
            "--select",
            action="append",
            default=[],
            metavar="GLOB",
            help="Import only root-relative POSIX paths matching this glob (repeatable)",
        )
        pull_parser.add_argument(
            "--batch",
            "--batch-id",
            dest="batch",
            metavar="BATCH_ID",
            help="Attach this server-side input batch identifier to each upload",
        )
        pull_parser.add_argument(
            "--username",
            default=None,
            help="WebDAV username (otherwise R4_WEBDAV_USERNAME or the keyring entry)",
        )
        from .sources_server import register_server_verbs

        register_server_verbs(commands)
        return parser

    def handle(self, args: Namespace) -> int:
        verb = getattr(args, "sources_command", None)
        if verb is None:
            print("Usage: r4 sources add|ls|tree|import|pull|rm (see --help)", file=sys.stderr)
            return 2
        if verb != "pull":
            from .sources_server import handle_server_verb

            return handle_server_verb(args)
        credential: tuple[str, str] | None = None
        try:
            credential = _credential(args.username, args.webdav_url)
            results = pull(
                args.webdav_url,
                args.remote_dir,
                source_id=args.source_id,
                bucket=args.bucket,
                username=args.username,
                credential=credential,
                select=args.select,
                batch_id=getattr(args, "batch", None),
            )
        except Exception as exc:  # noqa: BLE001 - CLI boundary, with secret redaction
            password = credential[1] if credential is not None else None
            print(f"Error: {_safe_error(exc, password)}", file=sys.stderr)
            return 1
        for result in results:
            print(f"{result['path']}\t{result['status']}")
        return int(any(result["status"].startswith("failed") for result in results))


def pull(
    webdav_url: str,
    remote_dir: str,
    *,
    source_id: str | None = None,
    bucket: str | None = None,
    username: str | None = None,
    client: FilesClient | None = None,
    session: Any = None,
    credential: tuple[str, str] | None = None,
    select: list[str] | None = None,
    batch_id: str | None = None,
) -> list[dict[str, str]]:
    """Import selected files below one WebDAV directory and return their statuses.

    ``client`` and ``session`` are injectable for offline callers and tests.
    The temporary spool is removed before this function returns or raises.
    """
    _validate_webdav_url(webdav_url)
    root_label = _root_label(source_id)
    credential = credential or _credential(username, webdav_url)
    source, http_session = _source_for_pull(webdav_url, remote_dir, session, credential)
    owned_session = False
    intake_client = client or FilesClient()
    destination_bucket = bucket or os.environ.get("R4_SOURCES_BUCKET") or _DEFAULT_BUCKET
    try:
        with tempfile.TemporaryDirectory(prefix="r4-webdav-") as temporary:
            return _pull_records(
                source,
                intake_client,
                Path(temporary),
                destination_bucket,
                root_label,
                source_id,
                select,
                batch_id,
            )
    finally:
        close_source = getattr(source, "close", None)
        if close_source is not None:
            close_source()
        _close_session(http_session, owned=owned_session)


def _pull_records(
    source: Any,
    client: FilesClient,
    root: Path,
    bucket: str,
    root_label: str,
    source_id: str | None,
    select: list[str] | None,
    batch_id: str | None = None,
) -> list[dict[str, str]]:
    records = _remote_records(source, source_id, select)
    entries = [
        entry
        for entry, _origin in records
        if entry["size"] is not None and entry["sha256"] is not None
    ]
    verified = _verified_paths(client, bucket, entries, root_label=root_label, batch_id=batch_id)
    pending = [record for record in records if record[0]["path"] not in verified]
    spooled, unresolved = _spool_files(source, root, pending)
    verified.update(
        _verified_paths(
            client,
            bucket,
            [entry for entry, _origin in unresolved],
            root_label=root_label,
            batch_id=batch_id,
        )
    )
    records = _merge_spooled_records(records, spooled)
    return _push_pending(client, root, records, bucket, root_label, verified, batch_id=batch_id)


def _source_for_pull(
    webdav_url: str,
    remote_dir: str,
    session: Any,
    credential: tuple[str, str] | None,
) -> tuple[Any, Any]:
    if session is None:
        return _start_worker(webdav_url, remote_dir, credential), None
    source_type = _load_webdav_source()
    if credential is not None:
        session.auth = credential
    return source_type(webdav_url, remote_dir, session=session), session


def _close_session(session: Any, *, owned: bool) -> None:
    if not owned:
        return
    close = getattr(session, "close", None)
    if close is not None:
        close()


def _load_webdav_source() -> Any:
    """Load the optional S-1 adapter for an explicitly injected session."""
    try:
        sources = import_module("umrs.sources")
    except ImportError as exc:
        raise RuntimeError(_INSTALL_MESSAGE) from exc
    return sources.WebDAVSource


def _new_session() -> Any:
    """Compatibility hook for injected sessions; the worker owns real sessions."""
    return None


def _validate_webdav_url(url: str) -> None:
    try:
        parts = urlsplit(url)
        valid = parts.scheme in {"http", "https"} and bool(parts.netloc)
        parts.port  # noqa: B018 - validate a malformed port before connecting
    except ValueError as exc:
        raise ValueError("WebDAV URL must be an absolute HTTP(S) URL") from exc
    if not valid or parts.query or parts.fragment or parts.username or parts.password:
        raise ValueError(
            "WebDAV URL must be absolute HTTP(S) without credentials, query, or fragment"
        )


def _credential(username: str | None, webdav_url: str) -> tuple[str, str] | None:
    resolved_username = username or _first_environment(_USERNAME_ENV)
    password = _first_environment(_PASSWORD_ENV)
    if password is None and resolved_username:
        password = _keyring_password(resolved_username)
    if password is None:
        if resolved_username:
            raise ValueError(
                "WebDAV password is missing; set R4_WEBDAV_PASSWORD or store it "
                "in the OS keyring service r4.webdav"
            )
        return None
    if not resolved_username:
        raise ValueError("R4_WEBDAV_USERNAME is required when a WebDAV password is set")
    return resolved_username, password


def _first_environment(names: tuple[str, ...]) -> str | None:
    for name in names:
        value = os.environ.get(name)
        if value:
            return value
    return None


def _keyring_password(username: str) -> str | None:
    try:
        import keyring

        password: str | None = keyring.get_password(_KEYRING_SERVICE, username)
        return password
    except Exception:  # noqa: BLE001 - an unavailable OS keyring means no credential
        return None


def _root_label(source_id: str | None) -> str:
    if source_id is None:
        return "webdav"
    if not SOURCE_ID_RE.fullmatch(source_id):
        raise ValueError("a source id looks like src- and 16 hex digits")
    return source_id


def _remote_records(
    source: Any, source_id: str | None, select: list[str] | None = None
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    records = []
    for remote in _remote_files(source):
        path = _relative_path(remote.path)
        if select and not any(fnmatchcase(path, pattern) for pattern in select):
            continue
        checksum = _remote_checksum(source, remote)
        entry = {
            "path": path,
            "size": remote.size,
            "sha256": _sha256_identity(checksum),
        }
        origin = {
            "kind": "webdav",
            "source_id": source_id,
            "lane": "client",
            "remote_path": path,
            "remote_version": _remote_version(remote),
            "remote_checksum": checksum,
        }
        records.append((entry, origin))
    return records


def _sha256_identity(checksum: Any) -> str | None:
    if not isinstance(checksum, str):
        return None
    algorithm, separator, value = checksum.strip().partition(":")
    if not separator or algorithm.lower() != "sha256":
        return None
    digest = value.strip().lower()
    return digest if re.fullmatch(r"[0-9a-f]{64}", digest) else None


def _spool_files(
    source: Any, root: Path, records: list[tuple[dict[str, Any], dict[str, Any]]]
) -> tuple[
    list[tuple[dict[str, Any], dict[str, Any]]],
    list[tuple[dict[str, Any], dict[str, Any]]],
]:
    spooled = []
    unresolved = []
    for entry, origin in records:
        remote = _RemoteEntry(str(entry["path"]), False, entry["size"], origin["remote_version"])
        record = (_download(source, remote, root, entry["path"]), origin)
        spooled.append(record)
        if entry["sha256"] is None or entry["size"] is None:
            unresolved.append(record)
    return spooled, unresolved


def _merge_spooled_records(
    records: list[tuple[dict[str, Any], dict[str, Any]]],
    spooled: list[tuple[dict[str, Any], dict[str, Any]]],
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    by_path = {entry["path"]: (entry, origin) for entry, origin in spooled}
    return [by_path.get(entry["path"], (entry, origin)) for entry, origin in records]


def _remote_files(source: Any) -> list[Any]:
    pending = [""]
    visited: set[str] = set()
    files: list[Any] = []
    while pending:
        directory = pending.pop()
        if directory in visited:
            continue
        visited.add(directory)
        for entry in source.list(directory):
            path = _relative_path(entry.path)
            if entry.is_dir:
                pending.append(path)
            else:
                files.append(entry)
    return sorted(files, key=lambda entry: entry.path)


def _relative_path(path: Any) -> str:
    if not isinstance(path, str) or not path or path.startswith("/"):
        raise ValueError("WebDAV source returned an invalid relative path")
    if "\x00" in path or "\\" in path:
        raise ValueError("WebDAV source returned an invalid relative path")
    if any(part in {"", ".", ".."} for part in path.split("/")):
        raise ValueError("WebDAV source returned a non-canonical relative path")
    return path


def _download(source: Any, remote: Any, root: Path, path: str) -> dict[str, Any]:
    destination = root / path
    if hasattr(source, "open") and isinstance(source, _WorkerSource):
        return source.open(path, destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    size = 0
    with source.open(remote.path) as stream, destination.open("wb") as output:
        for chunk in stream:
            output.write(chunk)
            digest.update(chunk)
            size += len(chunk)
    if remote.size is not None and remote.size != size:
        raise ValueError("remote file size changed while reading")
    return {"path": path, "size": size, "sha256": digest.hexdigest()}


def _remote_version(remote: Any) -> str | None:
    return getattr(remote, "remote_version", None) or getattr(remote, "etag", None)


def _remote_checksum(source: Any, remote: Any) -> str | None:
    checksum = getattr(source, "checksum", None)
    if checksum is None:
        return getattr(remote, "checksum", None)
    try:
        return cast(str | None, checksum(remote.path))
    except Exception:  # noqa: BLE001 - checksum is optional WebDAV metadata
        return getattr(remote, "checksum", None)


def _verified_paths(
    client: FilesClient,
    bucket: str,
    entries: list[dict[str, Any]],
    *,
    root_label: str,
    batch_id: str | None = None,
) -> set[str]:
    verified: set[str] = set()
    for start in range(0, len(entries), _LOOKUP_BATCH_SIZE):
        verified.update(
            _verified_chunk(
                client,
                bucket,
                entries[start : start + _LOOKUP_BATCH_SIZE],
                root_label=root_label,
                batch_id=batch_id,
            )
        )
    return verified


def _verified_chunk(
    client: FilesClient,
    bucket: str,
    entries: list[dict[str, Any]],
    *,
    root_label: str,
    batch_id: str | None = None,
) -> set[str]:
    batch_kwargs = _batch_kwargs(batch_id)
    response = client.lookup_uploads(bucket, entries, root_label=root_label, **batch_kwargs)
    items = response.get("items") if isinstance(response, Mapping) else None
    if not isinstance(items, list) or len(items) != len(entries):
        raise ValueError("intake lookup returned an incomplete file list")
    expected = {entry["path"]: entry for entry in entries}
    verified: set[str] = set()
    for item in items:
        path = _verified_lookup_path(item, expected)
        if path is not None:
            verified.add(path)
    return verified


def _verified_lookup_path(item: Any, expected: Mapping[str, Mapping[str, Any]]) -> str | None:
    if not isinstance(item, Mapping):
        raise ValueError("intake lookup returned an unexpected file")
    path = item.get("rel_path")
    if not isinstance(path, str):
        raise ValueError("intake lookup returned an unexpected file")
    entry = expected.get(path)
    if entry is None:
        if item.get("state") == "present_verified":
            return None
        raise ValueError("intake lookup returned an unexpected file")
    if not _matches_verified_identity(item, entry):
        return None
    return path


def _matches_verified_identity(item: Mapping[str, Any], entry: Mapping[str, Any]) -> bool:
    """Accept a resume row only when it proves the requested file's identity."""
    return (
        item.get("state") == "present_verified"
        and entry.get("size") is not None
        and entry.get("sha256") is not None
        and item.get("size") == entry["size"]
        and item.get("sha256") == entry["sha256"]
    )


def _batch_kwargs(batch_id: str | None) -> dict[str, Any]:
    return {"batch_id": batch_id} if batch_id is not None else {}


def _push_pending(
    client: FilesClient,
    root: Path,
    records: list[tuple[dict[str, Any], dict[str, Any]]],
    bucket: str,
    root_label: str,
    verified: set[str],
    *,
    batch_id: str | None = None,
) -> list[dict[str, str]]:
    results = []
    for entry, origin in records:
        path = entry["path"]
        if path in verified:
            results.append({"path": path, "status": "present_verified"})
            continue
        batch_kwargs = _batch_kwargs(batch_id)
        response = push_entry(
            client,
            root,
            entry,
            bucket,
            root_label=root_label,
            origin=origin,
            **batch_kwargs,
        )
        results.append({"path": path, "status": _response_status(response)})
    return results


def _response_status(response: Any) -> str:
    if not isinstance(response, Mapping):
        return "failed: upload did not complete"
    manifest = response.get("manifest")
    status = response.get("status")
    if status is None and isinstance(manifest, Mapping):
        status = manifest.get("status")
    return str(status or "uploaded")


def _safe_error(exc: Any, password: Any = None) -> str:
    text = str(exc) or exc.__class__.__name__
    if password:
        text = text.replace(str(password), "[redacted]")
    for name in _PASSWORD_ENV:
        secret = os.environ.get(name)
        if secret:
            text = text.replace(secret, "[redacted]")
    return text


# A descriptive alias for callers that use the command-group naming convention.
SourcesCommand = SourcesPullCommand


if __name__ == "__main__":  # pragma: no cover - exercised by the worker process
    raise SystemExit(_worker_main())
