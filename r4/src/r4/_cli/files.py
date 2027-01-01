"""``r4 files`` — Gateway file transfer surface.

Commands:

    r4 files upload PATH [--key KEY] [--purpose PURPOSE]    Upload one file
    r4 files upload DIR --bucket B --recursive [--key PFX]  Upload a folder to your bucket
    r4 files upload-state UPLOAD_ID                         Inspect resumable upload state
    r4 files list --bucket B [--prefix P]                   List your bucket
    r4 files tree --bucket B [--prefix P] [--recursive] [--provenance]
                                                            One level or a subtree (ADR-115)
    r4 files stat KEY --bucket B                            Raw-key metadata + provenance
    r4 files download KEY [-o PATH] [--bucket BUCKET]       Download one object
    r4 files download PFX --bucket B --recursive -o DIR     Download everything under PFX

Uploads use the Phase-2l Gateway routes. Downloads follow site transfer
policy: the UMRS relay remains available, while an allowed direct download
uses only UMRS's short-lived object capability (never store credentials).
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import Any

from ..files import FilesClient, _validate_tree_level
from .base import CommandHandler
from .registry import command


@command
class FilesCommand(CommandHandler):
    """``r4 files`` — upload/download files through the Gateway."""

    name = "files"
    help = "Upload and download files through the Gateway (project-namespace safe)"

    # ------------------------------------------------------------------
    def register(self, subparsers) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Transfer data files through the Gateway. Uploads land under "
                "the active project namespace (r4-data/<project>/<key>); "
                "downloads stream from any permitted bucket (usually "
                "r4-data-output for workflow artifacts)."
            ),
            epilog=(
                "Examples:\n"
                "  r4 files upload sample.mp4 --key clips/sample.mp4 --purpose video-feed\n"
                "  r4 files download runs/wf-xxx/outputs/results.csv -o results.csv "
                "--bucket r4-data-output\n"
                "  r4 files upload ./videos --bucket alice.example-project-b.videos --recursive\n"
                "  r4 files list --bucket alice.example-project-b.videos-output --prefix runs/\n"
                "  r4 files tree --bucket alice.example-project-b.videos-output --prefix runs/\n"
                "  r4 files stat runs/wf-xxx/detect/clip.mp4 "
                "--bucket alice.example-project-b.videos-output\n"
                "  r4 files download runs/wf-xxx/ --bucket alice.example-project-b.videos-output "
                "--recursive -o results/\n"
            ),
        )
        sub = parser.add_subparsers(dest="files_command", metavar="<files_command>")

        up = sub.add_parser("upload", help="Upload one local file")
        up.add_argument("path", help="Local file path to upload")
        up.add_argument("--key", help="S3 key under the project (default: basename)")
        up.add_argument("--purpose", default="general", help="Purpose tag (default: general)")
        up.add_argument("--bucket", help="A bucket you own (r4 bucket list); keys keep your layout")
        up.add_argument(
            "--recursive",
            "-r",
            action="store_true",
            help="PATH is a folder: upload every file under it (needs --bucket; --key = prefix)",
        )
        up.add_argument("--json", "-j", action="store_true", help="Emit JSON")

        upload_state = sub.add_parser(
            "upload-state", help="Inspect a resumable upload manifest and resume metadata"
        )
        upload_state.add_argument("upload_id", help="Server upload identifier")

        ls = sub.add_parser("list", help="List objects in a bucket you own")
        ls.add_argument("--bucket", required=True, help="Your bucket or its -output pair")
        ls.add_argument("--prefix", default="", help="Key prefix")
        ls.add_argument("--json", "-j", action="store_true", help="Emit JSON")

        tree = sub.add_parser("tree", help="One folder level, or every descendant with --recursive")
        tree.add_argument("--bucket", required=True, help="Your bucket or its -output pair")
        tree.add_argument("--prefix", default="", help="Folder to open (e.g. runs/)")
        tree.add_argument("--recursive", action="store_true", help="Visit every descendant folder")
        tree.add_argument(
            "--provenance",
            action="store_true",
            help="Show each object's server SHA-256 state (verified, pending, legacy)",
        )
        tree.add_argument("--json", "-j", action="store_true", help="Emit JSON")

        stat = sub.add_parser("stat", help="Metadata and provenance of one raw key")
        stat.add_argument("key", help="The key exactly as the bucket holds it")
        stat.add_argument("--bucket", required=True, help="Your bucket or one shared with you")
        stat.add_argument("--json", "-j", action="store_true", help="Emit JSON")

        dl = sub.add_parser("download", help="Download one object")
        dl.add_argument("key", help="S3 key to download")
        dl.add_argument("-o", "--output", help="Local destination (default: basename of key)")
        dl.add_argument(
            "--bucket",
            help="Bucket to read from (default upload bucket; outputs use r4-data-output)",
        )
        dl.add_argument(
            "--recursive",
            "-r",
            action="store_true",
            help="KEY is a prefix: download every object under it into -o DIR (needs --bucket)",
        )
        dl.add_argument(
            "--json", "-j", action="store_true", help="Emit JSON metadata only (no file write)"
        )
        dl.add_argument(
            "--sha256", metavar="HEX", help="Verify a single-object download against this SHA-256"
        )
        dl.add_argument(
            "--transfer",
            choices=("auto", "relay", "direct"),
            default="auto",
            help="Transfer mode: auto asks site policy, relay never asks, direct fails if refused",
        )

        return parser

    def handle(self, args: Namespace) -> int:
        sub = getattr(args, "files_command", None)
        if sub == "upload":
            return self._cmd_upload(args)
        if sub == "upload-state":
            return self._cmd_upload_state(args)
        if sub == "download":
            if getattr(args, "recursive", False):
                return self._cmd_download_tree(args)
            return self._cmd_download(args)
        if sub == "list":
            return self._cmd_list(args)
        if sub == "tree":
            return self._cmd_tree(args)
        if sub == "stat":
            return self._cmd_stat(args)
        print(
            "Usage: r4 files upload|upload-state|list|tree|stat|download (see --help)",
            file=sys.stderr,
        )
        return 2

    # ------------------------------------------------------------------
    def _cmd_upload(self, args: Namespace) -> int:
        path = Path(args.path)
        if not path.exists():
            print(f"✗ File not found: {path}", file=sys.stderr)
            return 1
        if path.is_dir():
            return self._cmd_upload_tree(args, path)

        client = FilesClient()
        try:
            result = client.upload_file(
                path, key=args.key, purpose=args.purpose, bucket=getattr(args, "bucket", None)
            )
        except Exception as exc:  # noqa: BLE001 - surface the gateway error message
            print(f"✗ Upload failed: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(json.dumps(result, indent=2, default=str))
            return 0

        key = result.get("key", args.key or path.name)
        size = result.get("size") or path.stat().st_size
        uri = result.get("uri") or result.get("bucket", "?")
        print(f"✓ Uploaded {path.name} ({size} bytes) → {uri}")
        print(f"  key: {key}")
        return 0

    def _cmd_upload_state(self, args: Namespace) -> int:
        try:
            state = FilesClient().get_upload_state(args.upload_id)
        except Exception as exc:  # noqa: BLE001 - surface the gateway error message
            print(f"✗ Upload state failed: {exc}", file=sys.stderr)
            return 1
        print(json.dumps(state, indent=2, default=str))
        return 0

    def _cmd_download(self, args: Namespace) -> int:
        verification: dict[str, Any] = {}
        if getattr(args, "sha256", None) is not None:
            verification["expected_sha256"] = args.sha256
        transfer = getattr(args, "transfer", None)
        if transfer is not None:
            verification["transfer"] = transfer
        dest = Path(args.output or Path(args.key).name)

        client = FilesClient()
        try:
            if args.json:
                data = client.download_file(args.key, bucket=args.bucket, **verification)
                meta = {"key": args.key, "bucket": args.bucket, "size": len(data), "dest": None}
                print(json.dumps(meta, indent=2))
                return 0
            # Streams to disk and creates missing parent folders (2026-10-02:
            # `-o videos/cam/x.mp4` failed, and the body was held in memory).
            client.download_file(args.key, dest=dest, bucket=args.bucket, **verification)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ Download failed: {exc}", file=sys.stderr)
            return 1
        print(f"✓ Downloaded {dest.stat().st_size} bytes → {dest}")
        return 0

    def _cmd_upload_tree(self, args: Namespace, root: Path) -> int:
        if not (getattr(args, "recursive", False) and getattr(args, "bucket", None)):
            print("✗ PATH is a folder: add --bucket <yours> --recursive", file=sys.stderr)
            return 2
        prefix = (args.key or "").strip("/")
        files, rejected = _collect_upload_files(root)
        client = FilesClient()
        failed = sum(
            not _upload_one(client, args.bucket, path, root, prefix, i, len(files))
            for i, path in enumerate(files, 1)
        )
        print(f"{len(files) - failed}/{len(files)} file(s) uploaded to {args.bucket}")
        return 1 if failed or rejected else 0

    def _cmd_list(self, args: Namespace) -> int:
        try:
            objects = FilesClient().list_objects(args.bucket, args.prefix)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ List failed: {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(objects, indent=2))
            return 0
        for obj in objects:
            print(f"{obj.get('size', 0):>14}  {obj.get('key')}")
        print(f"{len(objects)} object(s) in {args.bucket}/{args.prefix}")
        return 0

    def _cmd_tree(self, args: Namespace) -> int:
        """Show one level by default, or the whole subtree with ``--recursive``."""
        args.prefix = _folder(args.prefix)
        if getattr(args, "recursive", False):
            return self._cmd_tree_recursive(args)
        try:
            level = FilesClient().list_level(
                args.bucket, args.prefix, provenance=bool(args.provenance)
            )
            _validate_tree_level(level)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ Tree failed: {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(level, indent=2))
            return 0
        print(f"{args.bucket}/{args.prefix}")
        for folder in level["prefixes"]:
            print(f"  {_leaf(folder, args.prefix)}")
        for obj in level["objects"]:
            print(_tree_row(obj, args.prefix, bool(args.provenance)))
        print(f"{len(level['prefixes'])} folder(s), {len(level['objects'])} object(s)")
        return 0

    def _cmd_tree_recursive(self, args: Namespace) -> int:
        """Print every unique folder level below the requested prefix."""
        try:
            levels = _walk_tree(
                FilesClient(), args.bucket, args.prefix, provenance=bool(args.provenance)
            )
        except Exception as exc:  # noqa: BLE001
            print(f"✗ Tree failed: {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps({"bucket": args.bucket, "levels": levels}, indent=2))
            return 0
        for index, level in enumerate(levels):
            if index:
                print()
            _print_tree_level(args.bucket, level, bool(args.provenance))
        return 0

    def _cmd_stat(self, args: Namespace) -> int:
        try:
            meta = FilesClient().metadata(args.bucket, args.key)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ Stat failed: {exc}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(meta, indent=2, default=str))
            return 0
        prov = meta.get("provenance") or {}
        print(f"s3://{meta.get('bucket')}/{meta.get('key')}")
        print(f"  size:         {meta.get('size')}")
        print(f"  content-type: {meta.get('content_type')}")
        print(f"  etag:         {meta.get('etag')}")
        print(f"  sha256:       {prov.get('sha256') or '-'} ({_state(prov)})")
        print(f"  source:       {prov.get('source_kind') or 'legacy'}")
        return 0

    def _cmd_download_tree(self, args: Namespace) -> int:
        if getattr(args, "sha256", None) is not None:
            print("✗ --sha256 cannot be used with --recursive", file=sys.stderr)
            return 2
        if not args.bucket:
            print("✗ --recursive needs --bucket <yours>", file=sys.stderr)
            return 2
        prefix = args.key
        dest_root = Path(args.output or ".")
        client = FilesClient()
        try:
            objects = client.list_objects(args.bucket, prefix)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ List failed: {exc}", file=sys.stderr)
            return 1
        failed = sum(
            not _download_one(
                client,
                args.bucket,
                str(obj.get("key")),
                prefix,
                dest_root,
                i,
                len(objects),
                getattr(args, "transfer", None),
            )
            for i, obj in enumerate(objects, 1)
        )
        print(f"{len(objects) - failed}/{len(objects)} object(s) downloaded to {dest_root}")
        return 1 if failed else 0


def _folder(prefix: str) -> str:
    """The folder *prefix* names: ``runs`` and ``/runs`` are ``runs/``;
    the bucket root stays ``""``."""
    cleaned = str(prefix or "").lstrip("/")
    return cleaned if not cleaned or cleaned.endswith("/") else f"{cleaned}/"


def _leaf(key: str, prefix: str) -> str:
    """*key* relative to the folder being shown."""
    return key[len(prefix) :] if prefix and key.startswith(prefix) else key


def _state(prov: dict[str, Any]) -> str:
    """``verified`` / ``pending`` / ``mismatch``; ``legacy`` when UMRS
    holds no provenance for the object."""
    if not prov or prov.get("source_kind") == "legacy":
        return "legacy"
    return str(prov.get("sha256_state") or "pending")


def _tree_row(obj: dict[str, Any], prefix: str, provenance: bool) -> str:
    row = f"  {_leaf(str(obj.get('key')), prefix):<48} {obj.get('size', 0):>14}"
    if provenance:
        row += f"  {_state(obj.get('provenance') or {})}"
    return row


def _walk_tree(
    client: FilesClient, bucket: str, root: str, *, provenance: bool
) -> list[dict[str, Any]]:
    """List a subtree depth-first without revisiting a server folder prefix."""
    levels: list[dict[str, Any]] = []
    pending = [root]
    visited: set[str] = set()
    while pending:
        prefix = pending.pop()
        if prefix in visited:
            continue
        visited.add(prefix)
        level = client.list_level(bucket, prefix, provenance=provenance)
        _validate_tree_level(level)
        levels.append(
            {"prefix": prefix, "prefixes": level["prefixes"], "objects": level["objects"]}
        )
        children = _child_prefixes(level["prefixes"], root, visited)
        pending.extend(reversed(children))
    return levels


def _child_prefixes(prefixes: list[Any], root: str, visited: set[str]) -> list[str]:
    """Return sorted, unique descendants; never treat an object key as a folder."""
    children = {_folder(prefix) for prefix in prefixes if isinstance(prefix, str)}
    return sorted(
        prefix
        for prefix in children
        if prefix.startswith(root) and prefix.endswith("/") and prefix not in visited
    )


def _print_tree_level(bucket: str, level: dict[str, Any], provenance: bool) -> None:
    """Print one recursive level using the one-level command's row format."""
    prefix = level["prefix"]
    print(f"{bucket}/{prefix or ''}")
    for folder in level["prefixes"]:
        print(f"  {_leaf(folder, prefix)}")
    for obj in level["objects"]:
        print(_tree_row(obj, prefix, provenance))
    print(f"{len(level['prefixes'])} folder(s), {len(level['objects'])} object(s)")


def _upload_one(
    client: FilesClient, bucket: str, path: Path, root: Path, prefix: str, i: int, n: int
) -> bool:
    """Upload *path* at ``<prefix>/<path relative to root>``; False on failure."""
    rel = path.relative_to(root).as_posix()
    key = f"{prefix}/{rel}" if prefix else rel
    try:
        client.upload_file(path, key=key, bucket=bucket)
    except Exception as exc:  # noqa: BLE001 - keep going, report at the end
        print(f"✗ [{i}/{n}] {rel}: {exc}", file=sys.stderr)
        return False
    print(f"✓ [{i}/{n}] {rel} → s3://{bucket}/{key}")
    return True


def _collect_upload_files(root: Path) -> tuple[list[Path], int]:
    """Collect in-root regular files and count entries that escape *root*."""
    resolved_root = root.resolve()
    files: list[Path] = []
    rejected = 0
    for path in sorted(root.rglob("*")):
        if not _resolves_within(path, resolved_root):
            print(f"✗ {path}: refusing a path outside the selected root", file=sys.stderr)
            rejected += 1
        elif path.is_file():
            files.append(path)
    return files, rejected


def _resolves_within(path: Path, root: Path) -> bool:
    """Return whether *path* resolves inside the already resolved *root*."""
    try:
        path.resolve().relative_to(root)
    except (OSError, RuntimeError, ValueError):
        return False
    return True


def _download_one(
    client: FilesClient,
    bucket: str,
    key: str,
    prefix: str,
    dest_root: Path,
    i: int,
    n: int,
    transfer: str | None = None,
) -> bool:
    """Mirror *key* (minus *prefix*) under *dest_root*; False on failure."""
    rel = key[len(prefix) :].lstrip("/") if key.startswith(prefix) else key
    if ".." in Path(rel).parts:
        print(f"✗ [{i}/{n}] {key}: refusing a key that leaves the target folder", file=sys.stderr)
        return False
    target = dest_root / (rel or Path(key).name)
    if not _resolves_within(target, dest_root.resolve()):
        print(f"✗ [{i}/{n}] {key}: refusing a key that leaves the target folder", file=sys.stderr)
        return False
    try:
        options: dict[str, Any] = {"dest": target, "bucket": bucket}
        if transfer is not None:
            options["transfer"] = transfer
        client.download_file(key, **options)
    except Exception as exc:  # noqa: BLE001 - keep going, report at the end
        print(f"✗ [{i}/{n}] {key}: {exc}", file=sys.stderr)
        return False
    print(f"✓ [{i}/{n}] {key} → {target}")
    return True


def cmd_files(args: Namespace) -> int:
    """Programmatic entry point used by aliases/tests."""
    return FilesCommand().handle(args)
