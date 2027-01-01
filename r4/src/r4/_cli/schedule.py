"""r4 schedule CLI — manage scheduled jobs.

Usage:
    r4 schedule list
    r4 schedule show <id-or-name>
    r4 schedule add --name <name> --cron <expr> --job-type <type>
    r4 schedule edit <id-or-name> [--name <name>] [--job-type <type>]
        [--cron <expr>] [--param key=value ...] [--unset-param KEY ...]
    r4 schedule next <id-or-name> [--count N] [--from ISO_TIME] [--json]
    r4 schedule missed --at ISO_TIME [--json]
    r4 schedule pause <id>
    r4 schedule resume <id>
    r4 schedule remove <id>
"""

from __future__ import annotations

import json
import logging
import sys
from argparse import ArgumentParser, ArgumentTypeError, Namespace
from datetime import datetime
from typing import TYPE_CHECKING, Any, Callable

from r4._cli.base import CommandHandler
from r4._cli.registry import command

if TYPE_CHECKING:
    from r4.schedule_store import ScheduleStore

logger = logging.getLogger(__name__)

_DEFAULT_PREVIEW_COUNT = 5
_MAX_PREVIEW_COUNT = 20
_VALID_JOB_TYPES = ("connector_sync", "recipe_run", "maintenance")


def _validate_job_type(job_type: str | None) -> None:
    if job_type is None or not job_type.strip() or job_type in _VALID_JOB_TYPES:
        return
    valid_types = ", ".join(_VALID_JOB_TYPES)
    raise ValueError(f"Unknown schedule job type {job_type!r}; valid choices: {valid_types}")


def _preview_count(value: str) -> int:
    try:
        count = int(value)
    except ValueError as exc:
        raise ArgumentTypeError("must be an integer") from exc
    if not 1 <= count <= _MAX_PREVIEW_COUNT:
        raise ArgumentTypeError(f"must be between 1 and {_MAX_PREVIEW_COUNT}")
    return count


def _preview_start(args: Namespace) -> datetime:
    raw = getattr(args, "start_time", None)
    if raw is None:
        return datetime.now()
    try:
        start = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise ValueError(f"Invalid --from value {raw!r}: expected an ISO 8601 local time") from exc
    if start.tzinfo is not None:
        raise ValueError("Invalid --from value: use a local time without a timezone offset")
    return start


def _missed_at(raw: str) -> datetime:
    try:
        at = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise ValueError(f"Invalid --at value {raw!r}: expected an ISO 8601 local time") from exc
    if at.tzinfo is not None:
        raise ValueError("Invalid --at value: use a local time without a timezone offset")
    return at


def _preview_occurrences(cron_expr: str, start: datetime, count: int) -> list[str]:
    from r4_contracts.scheduler import validate_cron

    from r4.schedule_store import _next_run

    errors = validate_cron(cron_expr)
    if errors:
        raise ValueError(f"Invalid cron expression: {'; '.join(errors)}")
    occurrences = []
    cursor = start
    for _ in range(count):
        occurrence = _next_run(cron_expr, cursor)
        if occurrence is None:
            break
        occurrences.append(occurrence.isoformat())
        cursor = occurrence
    return occurrences


def _emit_mutation_json(action: str, record: Any) -> None:
    payload = record.__dict__.copy()
    if "enabled" not in payload:
        payload["enabled"] = record.status == "active"
    print(json.dumps({"action": action, "schedule": payload}))


def _emit_mutation_error_json(action: str, schedule_id: str, error: str | None = None) -> None:
    if error is None:
        error = f"Schedule not found: {schedule_id}"
    print(json.dumps({"action": action, "schedule": None, "error": error}))


def _report_add_error(args: Namespace, exc: ValueError | OSError) -> None:
    if getattr(args, "as_json", False):
        _emit_mutation_error_json("add", "", str(exc))
    else:
        print(f"✗ {exc}", file=sys.stderr)


def _parse_params(parts: list[str]) -> dict[str, Any]:
    params = {}
    for part in parts:
        if "=" not in part:
            raise ValueError(f"Invalid --param value {part!r}: expected KEY=VALUE")
        key, value = part.split("=", 1)
        if not key:
            raise ValueError(f"Invalid --param value {part!r}: key must not be empty")
        params[key] = value
    return params


def _report_invalid_cron(
    args: Namespace, errors: list[str], action: str = "add", schedule_id: str = ""
) -> None:
    if getattr(args, "as_json", False):
        _emit_mutation_error_json(
            action, schedule_id, f"Invalid cron expression: {'; '.join(errors)}"
        )
        return
    print("Invalid cron expression:")
    for error in errors:
        print(f"  - {error}")


def _report_list_error(args: Namespace | None, exc: OSError) -> None:
    if args and getattr(args, "as_json", False):
        print(json.dumps({"action": "list", "schedule": None, "error": str(exc)}))
    else:
        print(f"✗ {exc}", file=sys.stderr)


def _report_next_error(args: Namespace, error: str | None = None) -> None:
    if getattr(args, "as_json", False):
        _emit_mutation_error_json("next", args.schedule_id, error)
    else:
        diagnostic = error or f"Schedule not found: {args.schedule_id}"
        print(f"✗ {diagnostic}", file=sys.stderr)


def _emit_next(record: Any, start: datetime, occurrences: list[str], as_json: bool) -> None:
    if as_json:
        payload = record.to_dict()
        payload["enabled"] = record.status == "active"
        document = {
            "action": "next",
            "schedule": payload,
            "start": start.isoformat(),
            "count": len(occurrences),
            "occurrences": occurrences,
        }
        print(json.dumps(document, indent=2))
        return
    print(f"Upcoming runs: {record.schedule_id} ({record.name})")
    print(f"  Cron: {record.cron}")
    print(f"  From: {start.isoformat()}")
    if not occurrences:
        print("  (no occurrences within the cron search horizon)")
        return
    for index, occurrence in enumerate(occurrences, start=1):
        print(f"  {index}. {occurrence}")


def _emit_missed(at: datetime, records: list[Any], as_json: bool) -> None:
    if as_json:
        schedules = [
            {
                "schedule_id": record.schedule_id,
                "name": record.name,
                "cron": record.cron,
                "next_run": record.next_run,
            }
            for record in records
        ]
        print(
            json.dumps(
                {
                    "action": "missed",
                    "at": at.isoformat(),
                    "schedules": schedules,
                    "count": len(schedules),
                },
                indent=2,
            )
        )
        return
    print(f"Missed schedule runs before {at.isoformat()}:")
    if not records:
        print("  (none)")
        return
    print(f"{'ID':<10} {'NAME':<20} {'CRON':<18} NEXT RUN")
    print("-" * 72)
    for record in records:
        row = f"{record.schedule_id:<10} {record.name[:20]:<20} {record.cron:<18}"
        print(f"{row} {record.next_run}")


def _report_missed_error(args: Namespace, message: str) -> None:
    if getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "action": "missed",
                    "at": args.at,
                    "schedules": [],
                    "count": 0,
                    "error": message,
                },
                indent=2,
            )
        )
    else:
        print(f"✗ {message}", file=sys.stderr)


def _print_schedule_list(records: list[Any], store_path: Any) -> None:
    print(f"Schedules (local store: {store_path}):")
    if not records:
        print("  (none yet — add one with `r4 schedule add`)")
        return
    print(f"{'ID':<10} {'NAME':<20} {'CRON':<18} {'STATUS':<8} {'NEXT RUN':<20}")
    print("-" * 80)
    for record in records:
        next_run = record.next_run or "-"
        row = (
            f"{record.schedule_id:<10} {record.name[:20]:<20} {record.cron:<18} {record.status:<8}"
        )
        print(f"{row} {next_run:<20}")
    print("\nnote: schedules are persisted locally; UMRS server-side scheduler")
    print("routing is not yet exposed via the platform API")


@command
class ScheduleCommand(CommandHandler):
    name = "schedule"
    help = "Manage scheduled jobs"

    def register(self, subparsers: Any) -> ArgumentParser:
        parser = subparsers.add_parser(self.name, help=self.help)
        sub = parser.add_subparsers(dest="schedule_action")

        # list
        list_p = sub.add_parser("list", help="List active schedules")
        list_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")
        list_p.add_argument(
            "--status",
            choices=("active", "paused"),
            help="Show only schedules with this status",
        )

        # show
        show_p = sub.add_parser("show", help="Show one schedule")
        show_p.add_argument("schedule_id", help="Schedule ID or name")
        show_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # add
        add_p = sub.add_parser("add", help="Add a scheduled job")
        add_p.add_argument("--name", required=True, help="Schedule name")
        add_p.add_argument("--cron", required=True, help="Cron expression (5-field)")
        add_p.add_argument(
            "--job-type",
            required=True,
            help="Job type (connector_sync, recipe_run, maintenance)",
        )
        add_p.add_argument(
            "--param",
            "-p",
            action="append",
            default=[],
            help="Job parameter in key=value format",
        )
        add_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # edit
        edit_p = sub.add_parser("edit", help="Edit schedule identity, timing and parameters")
        edit_p.add_argument("schedule_id", help="Schedule ID or name")
        edit_p.add_argument("--name", help="New schedule name")
        edit_p.add_argument("--job-type", help="New job type")
        edit_p.add_argument("--cron", help="Cron expression (5-field)")
        edit_p.add_argument(
            "--param",
            "-p",
            action="append",
            default=[],
            help="Replace job parameters; with --unset-param, update existing entries first",
        )
        edit_p.add_argument(
            "--unset-param",
            action="append",
            default=None,
            metavar="KEY",
            help="Remove a job parameter (repeatable; wins over --param for the same key)",
        )
        edit_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # next
        next_p = sub.add_parser("next", help="Preview upcoming runs without changing the schedule")
        next_p.add_argument("schedule_id", help="Schedule ID or name")
        next_p.add_argument(
            "--count",
            type=_preview_count,
            default=_DEFAULT_PREVIEW_COUNT,
            metavar="N",
            help=(
                f"Occurrences to preview (1-{_MAX_PREVIEW_COUNT}; "
                f"default: {_DEFAULT_PREVIEW_COUNT})"
            ),
        )
        next_p.add_argument(
            "--from",
            "--start",
            dest="start_time",
            metavar="ISO_TIME",
            help="Preview after this ISO 8601 local time (default: now)",
        )
        next_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # missed
        missed_p = sub.add_parser("missed", help="Report active schedules with overdue runs")
        missed_p.add_argument("--at", required=True, help="Report next runs before this ISO time")
        missed_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # pause
        pause_p = sub.add_parser("pause", help="Pause a schedule")
        pause_p.add_argument("schedule_id", help="Schedule ID")
        pause_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # resume
        resume_p = sub.add_parser("resume", help="Resume a paused schedule")
        resume_p.add_argument("schedule_id", help="Schedule ID")
        resume_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # remove
        rm_p = sub.add_parser("remove", help="Remove a schedule")
        rm_p.add_argument("schedule_id", help="Schedule ID")
        rm_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        return parser

    def handle(self, args: Namespace) -> int:
        action = getattr(args, "schedule_action", "")
        handlers: dict[str, Callable[[Namespace], int]] = {
            "list": self._list,
            "show": self._show,
            "add": self._add,
            "edit": self._edit,
            "next": self._next,
            "missed": self._missed,
            "pause": self._pause,
            "resume": self._resume,
            "remove": self._remove,
        }
        handler = handlers.get(action)
        if handler is not None:
            return handler(args)
        print(
            "Usage: r4 schedule {list|show|add|edit|next|missed|pause|resume|remove}",
            file=sys.stderr,
        )
        return 1

    def _store(self) -> ScheduleStore:
        from r4.schedule_store import ScheduleStore

        return ScheduleStore()

    def _list(self, args: Namespace | None = None) -> int:
        try:
            records = self._store().list()
        except OSError as exc:
            _report_list_error(args, exc)
            return 1
        status = getattr(args, "status", None)
        if status is not None:
            records = [record for record in records if record.status == status]
        if args and getattr(args, "as_json", False):
            schedules = []
            for record in records:
                payload = record.to_dict()
                payload["enabled"] = record.status == "active"
                schedules.append(payload)
            document = {
                "action": "list",
                "schedules": schedules,
                "count": len(schedules),
            }
            print(json.dumps(document, indent=2))
            return 0
        _print_schedule_list(records, self._store().path)
        return 0

    def _show(self, args: Namespace) -> int:
        try:
            record = self._store().get(args.schedule_id)
        except OSError as exc:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("show", args.schedule_id, str(exc))
            else:
                print(f"✗ {exc}", file=sys.stderr)
            return 1
        if record is None:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("show", args.schedule_id)
            else:
                print(f"✗ Schedule not found: {args.schedule_id}", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            payload = record.to_dict()
            payload["enabled"] = record.status == "active"
            print(json.dumps(payload, indent=2))
            return 0
        print(f"Schedule: {record.schedule_id} ({record.name})")
        print(f"  Cron: {record.cron}")
        print(f"  Job type: {record.job_type}")
        print(f"  Params: {record.params}")
        print(f"  Status: {record.status}")
        print(f"  Enabled: {record.status == 'active'}")
        print(f"  Next run: {record.next_run or '(none within 1 year)'}")
        print(f"  Created at: {record.created_at or '(unknown)'}")
        return 0

    def _next(self, args: Namespace) -> int:
        try:
            record = self._store().get(args.schedule_id)
        except OSError as exc:
            _report_next_error(args, str(exc))
            return 1
        if record is None:
            _report_next_error(args)
            return 1
        if record.status != "active":
            _report_next_error(args, f"Schedule is paused: {record.schedule_id}")
            return 1
        try:
            start = _preview_start(args)
            occurrences = _preview_occurrences(record.cron, start, args.count)
        except (ValueError, OverflowError) as exc:
            _report_next_error(args, str(exc))
            return 1
        _emit_next(record, start, occurrences, getattr(args, "as_json", False))
        return 0

    def _missed(self, args: Namespace) -> int:
        try:
            at = _missed_at(args.at)
            records = self._store().missed(at)
        except (OSError, ValueError) as exc:
            _report_missed_error(args, str(exc))
            return 1
        _emit_missed(at, records, getattr(args, "as_json", False))
        return 0

    def _add(self, args: Namespace) -> int:
        # Validate cron locally using the shared schema in r4-contracts.
        from r4_contracts.scheduler import validate_cron

        errors = validate_cron(args.cron)
        if errors:
            _report_invalid_cron(args, errors)
            return 1

        try:
            _validate_job_type(args.job_type)
            params = _parse_params(args.param)
            record = self._store().add(args.name, args.cron, args.job_type, params)
        except (ValueError, OSError) as exc:
            _report_add_error(args, exc)
            return 1
        if getattr(args, "as_json", False):
            _emit_mutation_json("add", record)
            return 0
        print(f"✓ Schedule added: {record.schedule_id}")
        print(f"  Name: {record.name}")
        print(f"  Cron: {record.cron}")
        print(f"  Job type: {record.job_type}")
        print(f"  Params: {record.params}")
        print(f"  Next run: {record.next_run or '(none within 1 year)'}")
        print(f"  Store: {self._store().path} (local; not yet synced to UMRS scheduler)")
        return 0

    def _edit(self, args: Namespace) -> int:
        from r4_contracts.scheduler import validate_cron

        if args.cron is not None:
            errors = validate_cron(args.cron)
            if errors:
                _report_invalid_cron(args, errors, "edit", args.schedule_id)
                return 1

        try:
            _validate_job_type(getattr(args, "job_type", None))
            params = _parse_params(args.param) if args.param else None
            record = self._store().edit(
                args.schedule_id,
                name=getattr(args, "name", None),
                job_type=getattr(args, "job_type", None),
                cron=args.cron,
                params=params,
                unset_params=getattr(args, "unset_param", None),
            )
        except (ValueError, OSError) as exc:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("edit", args.schedule_id, str(exc))
            else:
                print(f"✗ {exc}", file=sys.stderr)
            return 1
        if record is None:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("edit", args.schedule_id)
            else:
                print(f"✗ Schedule not found: {args.schedule_id}", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            _emit_mutation_json("edit", record)
            return 0
        print(f"✓ Edited schedule: {record.schedule_id} ({record.name})")
        return 0

    def _pause(self, args: Namespace) -> int:
        try:
            record = self._store().pause(args.schedule_id)
        except (OSError, ValueError) as exc:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("pause", args.schedule_id, str(exc))
            else:
                print(f"✗ {exc}", file=sys.stderr)
            return 1
        if record is None:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("pause", args.schedule_id)
            else:
                print(f"✗ Schedule not found: {args.schedule_id}", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            _emit_mutation_json("pause", record)
            return 0
        print(f"✓ Paused schedule: {record.schedule_id} ({record.name})")
        return 0

    def _resume(self, args: Namespace) -> int:
        try:
            record = self._store().resume(args.schedule_id)
        except (ValueError, OSError) as exc:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("resume", args.schedule_id, str(exc))
            else:
                print(f"✗ {exc}", file=sys.stderr)
            return 1
        if record is None:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("resume", args.schedule_id)
            else:
                print(f"✗ Schedule not found: {args.schedule_id}", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            _emit_mutation_json("resume", record)
            return 0
        print(f"✓ Resumed schedule: {record.schedule_id} ({record.name})")
        return 0

    def _remove(self, args: Namespace) -> int:
        try:
            record = self._store().remove(args.schedule_id)
        except (OSError, ValueError) as exc:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("remove", args.schedule_id, str(exc))
            else:
                print(f"✗ {exc}", file=sys.stderr)
            return 1
        if record is None:
            if getattr(args, "as_json", False):
                _emit_mutation_error_json("remove", args.schedule_id)
            else:
                print(f"✗ Schedule not found: {args.schedule_id}", file=sys.stderr)
            return 1
        if getattr(args, "as_json", False):
            _emit_mutation_json("remove", record)
            return 0
        print(f"✓ Removed schedule: {record.schedule_id} ({record.name})")
        return 0
