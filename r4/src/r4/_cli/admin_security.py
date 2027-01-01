"""``r4 admin security`` — label shadow actions and read measured precision.

These ADR-088 operator routes are mounted by UMRS, not by the gateway edge.
The commands only label and measure: enabling an action remains a site
configuration change.
"""

from __future__ import annotations

import json
import sys
from argparse import ArgumentParser, Namespace, _SubParsersAction
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

from .base import CommandHandler

if TYPE_CHECKING:
    from ..client import Client

_VERDICTS = frozenset({"correct", "wrong", "unclear"})
_MAX_LABEL_NOTE = 500


def _new_client() -> Client:
    from ..client import Client
    from ..config import get_config

    return Client(config=get_config())


def _status_code(exc: Exception) -> int | None:
    status = getattr(exc, "status_code", None)
    if status is None:
        details = getattr(exc, "details", None)
        status = details.get("status_code") if isinstance(details, dict) else None
    return status if isinstance(status, int) else None


def _request_error(exc: Exception) -> str:
    status = _status_code(exc)
    if status == 403:
        return "admin security: caller is not an admin at this venue"
    if status == 404:
        return "admin security: this gateway does not serve the admin security routes"
    return f"admin security request failed: {exc}"


def _run_label(args: Namespace) -> int:
    verdict = args.verdict
    note = args.note
    if verdict not in _VERDICTS:
        print(
            "admin security label: verdict must be one of correct, wrong, unclear",
            file=sys.stderr,
        )
        return 1
    if note is not None and len(note) > _MAX_LABEL_NOTE:
        print(
            f"admin security label: note must be at most {_MAX_LABEL_NOTE} characters",
            file=sys.stderr,
        )
        return 1

    body = {"verdict": verdict}
    if note is not None:
        body["note"] = note
    client = _new_client()
    incident = quote(args.incident, safe="")
    action = quote(args.action, safe="")
    path = (
        f"{getattr(client, '_api_prefix', '/gw')}/admin/security/incidents/"
        f"{incident}/actions/{action}/label"
    )
    try:
        label = client.post(path, json=body)
    except Exception as exc:  # noqa: BLE001 — CLI boundary prints the request failure
        print(_request_error(exc), file=sys.stderr)
        return 1

    if args.as_json:
        print(json.dumps(label))
    else:
        _print_label(label)
    return 0


def _print_label(label: dict[str, Any]) -> None:
    for field in (
        "label_id",
        "action_id",
        "incident_id",
        "verdict",
        "labelled_by",
        "labelled_ts",
        "note",
    ):
        print(f"{field}: {label.get(field, '')}")


def _run_precision(args: Namespace) -> int:
    client = _new_client()
    path = f"{getattr(client, '_api_prefix', '/gw')}/admin/security/precision"
    params = {"venue": args.venue} if args.venue is not None else {}
    try:
        report = client.get(path, params=params)
    except Exception as exc:  # noqa: BLE001 — CLI boundary prints the request failure
        print(_request_error(exc), file=sys.stderr)
        return 1

    if args.as_json:
        print(json.dumps(report))
    else:
        _print_precision(report)
    return 0


def _print_precision(report: dict[str, Any]) -> None:
    if not report.get("watch_on", False):
        print("Security Watch is off; nothing is eligible.")
        return
    actions = report.get("actions") or []
    if not actions:
        print("There are no shadow actions yet.")
        return

    rows = [
        (
            "action",
            "shadow_days",
            "would_be_actions",
            "labelled",
            "correct",
            "wrong",
            "unclear",
            "precision",
            "eligible",
            "blockers",
        )
    ]
    rows.extend(_precision_row(row) for row in actions)
    widths = [max(len(row[index]) for row in rows) for index in range(len(rows[0]))]
    for row in rows:
        print("  ".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip())


_TableRow = tuple[str, str, str, str, str, str, str, str, str, str]


def _precision_row(row: dict[str, Any]) -> _TableRow:
    precision = row.get("precision")
    return (
        str(row.get("action", "")),
        str(row.get("shadow_days", "")),
        str(row.get("would_be_actions", "")),
        str(row.get("labelled", "")),
        str(row.get("correct", "")),
        str(row.get("wrong", "")),
        str(row.get("unclear", "")),
        "-" if precision is None else str(precision),
        "yes" if row.get("eligible") else "no",
        ",".join(row.get("blockers") or []) or "-",
    )


class SecurityCommand(CommandHandler):
    """Operator-only Security Watch labels and precision measurements."""

    name = "security"
    help = "Security Watch labels and precision (operator-only)"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(self.name, help=self.help, description=self.help)
        verbs = parser.add_subparsers(dest="security_command", required=True)

        label = verbs.add_parser("label", help="Label one shadow action")
        label.add_argument("incident", help="Incident ID")
        label.add_argument("action", help="Shadow action ID")
        label.add_argument("verdict", help="Human verdict: correct, wrong, or unclear")
        label.add_argument("--note", help="Optional note (at most 500 characters)")
        label.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        precision = verbs.add_parser("precision", help="Read measured shadow precision")
        precision.add_argument("--venue", help="Only incidents at this venue")
        precision.add_argument("--json", dest="as_json", action="store_true", help="JSON output")
        return parser

    def handle(self, args: Namespace) -> int:
        if args.security_command == "label":
            return _run_label(args)
        if args.security_command == "precision":
            return _run_precision(args)
        print("Usage: r4 admin security {label|precision}", file=sys.stderr)
        return 1
