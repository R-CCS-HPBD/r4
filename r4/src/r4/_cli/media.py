"""``r4 media`` — client-side media lookup commands (ADR-115 D-8).

The playable lookup crosses the existing Client HTTP boundary only. UMRS
owns derivative verification and storage; this module never transcodes,
accesses object storage directly, or issues presigned URLs.
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser, Namespace, _SubParsersAction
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
        playable.add_argument("--json", "-j", action="store_true", dest="as_json")
        return parser

    def handle(self, args: Namespace) -> int:
        if getattr(args, "media_command", None) != "playable":
            print("Usage: r4 media playable --bucket BUCKET --key KEY [--json]", file=sys.stderr)
            return 2

        from ..client import Client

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
        if getattr(args, "as_json", False):
            print(json.dumps(_json_projection(payload), indent=2, default=str))
            return 0
        return _print_playable(payload, source_bucket=args.bucket, source_key=args.key)


def _response_error(message: str) -> int:
    print(f"Media playable lookup failed: {message}", file=sys.stderr)
    return 1


def _is_not_playable(payload: dict[str, Any]) -> bool:
    return payload.get("status") == "not_playable" or payload.get("playable") is False


def _has_playable_status(payload: dict[str, Any]) -> bool:
    return payload.get("status") in (None, "playable") or payload.get("playable") is True


def _review_url(derivative: dict[str, Any], prefix: str = "/gw") -> str | None:
    """Build the ADR-115 browser URL independently of the lookup transport."""
    bucket = derivative.get("bucket")
    key = derivative.get("key")
    if not isinstance(bucket, str) or not isinstance(key, str):
        return None
    query = urlencode({"bucket": bucket, "disposition": "inline"})
    return f"{prefix}/files/download/{quote(key, safe='/')}?{query}"


def _json_projection(payload: dict[str, Any]) -> dict[str, Any]:
    """Add the browser review URL without changing the server response."""
    if _is_not_playable(payload):
        return payload
    derivative = payload.get("derivative")
    if not isinstance(derivative, dict):
        derivative = payload
    review_url = _review_url(derivative)
    if review_url is None:
        return payload
    return {**payload, "review_url": review_url}


def _print_review_url(derivative: dict[str, Any], prefix: str) -> None:
    review_url = _review_url(derivative, prefix)
    if review_url is not None:
        print(f"  review_url: {review_url}")


def _print_playable(
    payload: dict[str, Any],
    prefix: str = "/gw",
    *,
    source_bucket: str,
    source_key: str,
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
    _print_review_url(derivative, prefix)
    return 0


def cmd_media(args: Namespace) -> int:
    """Programmatic entry point used by aliases and tests."""
    return MediaCommand().handle(args)
