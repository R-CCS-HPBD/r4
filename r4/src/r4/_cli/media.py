"""``r4 media`` — client-side media lookup commands (ADR-115 D-8).

The playable lookup crosses the existing Client HTTP boundary only. UMRS
owns derivative verification and storage; this module never transcodes,
accesses object storage directly, or issues presigned URLs.
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser, Namespace, _SubParsersAction
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from .base import CommandHandler
from .registry import command


@command
class MediaCommand(CommandHandler):
    """``r4 media`` — inspect server-verified media derivatives."""

    name = "media"
    help = "Look up server-verified browser-playable media derivatives"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description="Look up media through the configured Gateway or direct-UMRS API.",
        )
        sub = parser.add_subparsers(dest="media_command", required=True)
        playable = sub.add_parser(
            "playable",
            help="Find the best verified browser-playable derivative",
        )
        playable.add_argument("--bucket", required=True, help="Bucket containing the source")
        playable.add_argument("--key", required=True, help="Source object key")
        playable.add_argument(
            "--execution-id",
            help="Workflow execution identity to preserve in the review URL",
        )
        playable.add_argument("--json", "-j", action="store_true", dest="as_json")
        review = sub.add_parser(
            "review",
            help="Create a write-once review record through the files route",
        )
        review.add_argument("path", type=Path, help="Local JSON review document")
        review.add_argument("--bucket", required=True, help="Owned destination bucket")
        review.add_argument("--key", required=True, help="Destination key under reviews/")
        review.set_defaults(handler=self.handle)
        return parser

    def handle(self, args: Namespace) -> int:
        if getattr(args, "media_command", None) == "review":
            return _upload_review(args)
        if getattr(args, "media_command", None) != "playable":
            print("Usage: r4 media playable --bucket BUCKET --key KEY [--json]", file=sys.stderr)
            return 2

        from ..client import Client

        execution_id = getattr(args, "execution_id", None)
        try:
            client = Client()
            # ADR-115 S6 owns the server route; this client slice only names
            # its configured API prefix and query boundary.
            path = "/".join((client._api_prefix, "media", "playable"))
            payload = client.get(
                path,
                params={"bucket": args.bucket, "key": args.key},
            )
        except Exception as exc:  # noqa: BLE001 - concise CLI transport/HTTP boundary
            print(f"Media playable lookup failed: {exc}", file=sys.stderr)
            return 1

        if not isinstance(payload, dict):
            return _response_error("response is not a JSON object.")
        if _playable_derivative_key_missing(payload):
            return _response_error("response has no derivative key.")
        if getattr(args, "as_json", False):
            print(json.dumps(_json_projection(payload, execution_id), indent=2, default=str))
            return 0
        return _print_playable(
            payload,
            source_bucket=args.bucket,
            source_key=args.key,
            execution_id=execution_id,
        )


def _upload_review(args: Namespace) -> int:
    """Upload the caller's document unchanged; UMRS owns conflict handling."""
    if not args.key.startswith("reviews/") or args.key == "reviews/":
        print("Media review key must name an object under reviews/.", file=sys.stderr)
        return 2

    from ..files import FilesClient

    try:
        result = FilesClient().upload_file(
            args.path,
            key=args.key,
            bucket=args.bucket,
            create_only=True,
        )
    except Exception as exc:  # noqa: BLE001 - concise CLI transport/HTTP boundary
        print(f"Media review upload failed: {exc}", file=sys.stderr)
        return 1
    print(f"Review record created: {result.get('uri', result.get('key', ''))}")
    print(f"  bucket: {result.get('bucket', args.bucket)}")
    print(f"  key: {result.get('key', args.key)}")
    return 0


def _response_error(message: str) -> int:
    print(f"Media playable lookup failed: {message}", file=sys.stderr)
    return 1


def _is_not_playable(payload: dict[str, Any]) -> bool:
    return payload.get("status") == "not_playable" or payload.get("playable") is False


def _has_playable_status(payload: dict[str, Any]) -> bool:
    return payload.get("status") in (None, "playable") or payload.get("playable") is True


def _playable_derivative_key_missing(payload: dict[str, Any]) -> bool:
    if _is_not_playable(payload) or not _has_playable_status(payload):
        return False
    derivative = payload.get("derivative")
    if not isinstance(derivative, dict):
        derivative = payload
    return not derivative.get("key")


def _review_url(
    derivative: dict[str, Any], prefix: str = "/gw", execution_id: str | None = None
) -> str | None:
    """Build the ADR-115 browser URL independently of the lookup transport."""
    bucket = derivative.get("bucket")
    key = derivative.get("key")
    if not isinstance(bucket, str) or not isinstance(key, str):
        return None
    query = urlencode({"bucket": bucket, "disposition": "inline"})
    if execution_id:
        query += f"&execution_id={quote(execution_id, safe='')}"
    return f"{prefix}/files/download/{quote(key, safe='/')}?{query}"


def _json_projection(payload: dict[str, Any], execution_id: str | None = None) -> dict[str, Any]:
    """Add the browser review URL without changing the server response."""
    if _is_not_playable(payload):
        return payload
    derivative = payload.get("derivative")
    if not isinstance(derivative, dict):
        derivative = payload
    review_url = _review_url(derivative, execution_id=execution_id)
    if review_url is None:
        return payload
    return {**payload, "review_url": review_url}


def _print_review_url(
    derivative: dict[str, Any], prefix: str, execution_id: str | None = None
) -> None:
    review_url = _review_url(derivative, prefix, execution_id)
    if review_url is not None:
        print(f"  review_url: {review_url}")


def _print_playable(
    payload: dict[str, Any],
    prefix: str = "/gw",
    *,
    source_bucket: str,
    source_key: str,
    execution_id: str | None = None,
) -> int:
    """Render the two ADR-115 D-8 response forms without hiding their type."""
    if _is_not_playable(payload):
        reason = payload.get("reason") or payload.get("reason_code") or "unspecified"
        print(f"Not playable: {reason}")
        return 0
    if not _has_playable_status(payload):
        return _response_error("response has no playable status.")

    derivative = payload.get("derivative")
    if not isinstance(derivative, dict):
        derivative = payload
    if not derivative.get("key"):
        return _response_error("response has no derivative key.")
    print("Requested source:")
    print(f"  bucket: {source_bucket}")
    print(f"  key: {source_key}")
    print("Playable derivative:")
    for field in ("bucket", "key", "content_type", "sha256"):
        value = derivative.get(field)
        if value is not None:
            print(f"  {field}: {value}")
    _print_review_url(derivative, prefix, execution_id)
    return 0


def cmd_media(args: Namespace) -> int:
    """Programmatic entry point used by aliases and tests."""
    return MediaCommand().handle(args)
