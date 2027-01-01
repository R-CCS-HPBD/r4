"""Local research-loop publication export (D-45).

``r4 research publish`` reads an already saved local loop and writes the
existing paper draft and typed Publication record.  By default it has no
client or service dependency; ``--store`` explicitly opts into uploading the
draft and typed record through the R4 client before writing the same local
outputs.  ``--dry-run`` builds and validates the same export without writing
or storing it.
"""

from __future__ import annotations

import json
import os
import sys
from argparse import ArgumentParser, Namespace, _SubParsersAction
from contextlib import suppress
from pathlib import Path
from tempfile import mkstemp
from typing import Any

from ..errors import R4Error
from .base import CommandHandler
from .registry import command


def _stage_publication_output(path: Path, content: str) -> Path:
    """Write one export beside its destination without replacing it yet."""
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = mkstemp(dir=path.parent, prefix=f".{path.name}-", suffix=".tmp")
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as temporary_file:
            temporary_file.write(content)
    except BaseException:
        with suppress(OSError):
            temporary_path.unlink()
        raise
    return temporary_path


def _validate_publication_paths(draft_path: Path, json_path: Path) -> None:
    if draft_path.resolve() == json_path.resolve():
        raise ValueError("draft and JSON output paths must be different")
    for output_path in (draft_path, json_path):
        if output_path.is_dir():
            raise IsADirectoryError(f"publication output path is a directory: {output_path}")


def _rollback_publication_outputs(
    committed: list[Path], backups: list[tuple[Path | None, Path]]
) -> None:
    for output_path in reversed(committed):
        backup = next(path for path, candidate in backups if candidate == output_path)
        if backup is None:
            with suppress(OSError):
                output_path.unlink()
        else:
            os.replace(backup, output_path)


def _remove_publication_temporary_files(
    staged: list[tuple[Path, Path]], backups: list[tuple[Path | None, Path]]
) -> None:
    temporary_paths = [path for _, path in staged]
    temporary_paths.extend(path for path, _ in backups if path is not None)
    for temporary_path in temporary_paths:
        with suppress(OSError):
            temporary_path.unlink()


def _write_publication_outputs(
    draft_path: Path, json_path: Path, draft: str, publication: dict[str, Any]
) -> None:
    """Stage both exports, then replace both destinations or roll back."""
    _validate_publication_paths(draft_path, json_path)

    publication_json = json.dumps(publication, indent=2, default=str) + "\n"
    staged: list[tuple[Path, Path]] = []
    backups: list[tuple[Path | None, Path]] = []
    committed: list[Path] = []
    try:
        for output_path, content in (
            (draft_path, draft),
            (json_path, publication_json),
        ):
            staged.append((output_path, _stage_publication_output(output_path, content)))
        for output_path, _ in staged:
            backup = (
                _stage_publication_output(output_path, output_path.read_text(encoding="utf-8"))
                if output_path.exists()
                else None
            )
            backups.append((backup, output_path))
        for output_path, temporary_path in staged:
            os.replace(temporary_path, output_path)
            committed.append(output_path)
    except BaseException:
        _rollback_publication_outputs(committed, backups)
        raise
    finally:
        _remove_publication_temporary_files(staged, backups)


def _load_publication_claims(path: Path | None) -> list[dict[str, Any]] | None:
    """Load an optional JSON array of typed claims without changing its values."""
    if path is None:
        return None
    claims = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(claims, list):
        raise ValueError("claims JSON must contain an array")
    return claims


def _export_publication(
    args: Namespace,
    draft_path: Path,
    json_path: Path,
    draft: str,
    publication: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, str] | None]:
    """Store and write an export, or leave every side effect out for dry-run."""
    record_receipt: dict[str, str] | None = None
    if getattr(args, "dry_run", False):
        return publication, record_receipt
    if getattr(args, "store", False):
        from ..client import Client
        from ..research_loop.publish import store_publication_body, store_publication_record

        client = Client()
        publication = store_publication_body(client, publication, draft, owner_id=args.owner_id)
        record_receipt = store_publication_record(client, publication, owner_id=args.owner_id)
    _write_publication_outputs(draft_path, json_path, draft, publication)
    return publication, record_receipt


def _report_publication(
    args: Namespace,
    state: Any,
    draft_path: Path,
    json_path: Path,
    publication: dict[str, Any],
    record_receipt: dict[str, str] | None,
) -> None:
    """Report either a planned dry-run export or the completed local export."""
    result = {
        "loop_id": state.loop_id,
        "draft_path": str(draft_path),
        "publication_path": str(json_path),
    }
    if getattr(args, "dry_run", False):
        result["dry_run"] = True
    if getattr(args, "store", False):
        result["artifact_id"] = publication["artifact_id"]
        result["content_uri"] = publication["content_uri"]
        if record_receipt is not None:
            result["record_artifact_id"] = record_receipt["artifact_id"]
            result["record_content_uri"] = record_receipt["content_uri"]
    if getattr(args, "result_json", False):
        print(json.dumps(result))
        return
    if getattr(args, "dry_run", False):
        print(f"Dry run: planned research publication export for loop '{state.loop_id}'")
        print(f"Would write draft to: {draft_path}")
        print(f"Would write publication JSON to: {json_path}")
        return
    print(f"✓ Draft written to: {draft_path}")
    print(f"✓ Publication JSON written to: {json_path}")


def _publication_error(args: Namespace, message: str, exc: Exception | None = None) -> None:
    """Report an expected export failure on the selected result channel."""
    if (
        exc is not None
        and isinstance(exc, (AttributeError, R4Error))
        and not getattr(args, "result_json", False)
    ):
        raise exc
    if getattr(args, "result_json", False):
        print(json.dumps({"status": "error", "loop_id": args.loop_id, "error": message}))
    else:
        print(f"Error: {message}", file=sys.stderr)


def _publication_option_error(args: Namespace) -> int | None:
    if getattr(args, "dry_run", False) and getattr(args, "store", False):
        print("Error: --store cannot be used with --dry-run", file=sys.stderr)
        return 2
    if getattr(args, "store", False) and not getattr(args, "owner_id", None):
        print("Error: --store requires --owner-id", file=sys.stderr)
        return 2
    return None


def _publish(args: Namespace) -> int:
    """Load one saved loop and export its draft and Publication locally."""
    from ..research_loop.publish import (
        build_publication,
        generate_paper_draft,
    )
    from ..research_loop.state import ResearchLoopState

    option_error = _publication_option_error(args)
    if option_error is not None:
        return option_error

    try:
        state = ResearchLoopState.load(args.loop_id)
    except FileNotFoundError:
        _publication_error(
            args, f"research loop '{args.loop_id}' not found in the local config home."
        )
        return 1
    except (OSError, TypeError, ValueError, KeyError, AttributeError) as exc:
        _publication_error(args, f"could not load research loop '{args.loop_id}': {exc}", exc)
        return 1

    draft_path = Path(args.draft_path)
    json_path = Path(args.json_path)
    try:
        claims = _load_publication_claims(getattr(args, "claims_path", None))
        draft = generate_paper_draft(state)
        publication = build_publication(
            state,
            authors=args.authors,
            catalog_ids=args.catalog_ids,
            claims=claims,
        )
        _validate_publication_paths(draft_path, json_path)
        publication, record_receipt = _export_publication(
            args, draft_path, json_path, draft, publication
        )
    except (OSError, TypeError, ValueError, AttributeError, R4Error) as exc:
        _publication_error(args, f"could not write publication outputs: {exc}", exc)
        return 1

    _report_publication(args, state, draft_path, json_path, publication, record_receipt)
    return 0


@command
class ResearchCommand(CommandHandler):
    """``r4 research publish`` — export a saved loop without a service."""

    name = "research"
    help = "Export a saved local research-loop publication"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description="Export a saved local research loop without contacting a service.",
        )
        sub = parser.add_subparsers(dest="research_command", metavar="subcommand")
        publish = sub.add_parser(
            "publish",
            help="Write a loop's paper draft and typed Publication JSON",
            description=(
                "Load <config home>/research_loops/LOOP_ID/state.json and write "
                "the existing generated draft and Publication record locally."
            ),
        )
        publish.add_argument("loop_id", help="Saved local research-loop ID")
        publish.add_argument(
            "--catalog-id",
            dest="catalog_ids",
            action="append",
            default=[],
            metavar="ID",
            help="Record a pinned catalog in the Publication; repeat for multiple catalogs",
        )
        publish.add_argument(
            "--draft",
            dest="draft_path",
            type=Path,
            required=True,
            metavar="PATH",
            help="Write the generated paper draft to this local file",
        )
        publish.add_argument(
            "--json",
            dest="json_path",
            type=Path,
            required=True,
            metavar="PATH",
            help="Write the typed Publication record to this local JSON file",
        )
        publish.add_argument(
            "--result-json",
            dest="result_json",
            action="store_true",
            help="Print the export destinations as JSON instead of human success lines",
        )
        publish.add_argument(
            "--claims",
            dest="claims_path",
            type=Path,
            metavar="PATH",
            help="Read a JSON array of typed claims and their evidence into the Publication",
        )
        publish.add_argument(
            "--author",
            dest="authors",
            action="append",
            metavar="NAME",
            help="Add a publication author (repeatable; command-line order is preserved)",
        )
        publish.add_argument(
            "--store",
            action="store_true",
            help=(
                "Store the Markdown and typed JSON through the R4 client "
                "before exporting (requires --owner-id)"
            ),
        )
        publish.add_argument(
            "--dry-run",
            action="store_true",
            help="Build and validate the export, report planned paths, and write nothing",
        )
        publish.add_argument(
            "--owner-id",
            dest="owner_id",
            metavar="ID",
            help="Explicit owner id for --store artifact registration",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        if getattr(args, "research_command", None) == "publish":
            return _publish(args)
        print("Usage: r4 research publish LOOP_ID --draft PATH --json PATH", file=sys.stderr)
        return 2
