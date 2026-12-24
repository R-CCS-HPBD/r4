"""r4 schedule CLI — manage scheduled jobs.

Usage:
    r4 schedule list
    r4 schedule show <id-or-name>
    r4 schedule add --name <name> --cron <expr> --job-type <type>
    r4 schedule edit <id-or-name> [--name <name>] [--job-type <type>]
        [--cron <expr>] [--param key=value ...]
    r4 schedule pause <id>
    r4 schedule resume <id>
    r4 schedule remove <id>
"""

from __future__ import annotations

import json
import logging
import sys
from argparse import ArgumentParser, Namespace
from typing import TYPE_CHECKING, Any

from r4._cli.base import CommandHandler
from r4._cli.registry import command

if TYPE_CHECKING:
    from r4.schedule_store import ScheduleStore

logger = logging.getLogger(__name__)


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
            help="Replace job parameters with key=value entries",
        )
        edit_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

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
        action = getattr(args, "schedule_action", None)
        if action == "list":
            return self._list(args)
        if action == "show":
            return self._show(args)
        if action == "add":
            return self._add(args)
        if action == "edit":
            return self._edit(args)
        if action == "pause":
            return self._pause(args)
        if action == "resume":
            return self._resume(args)
        if action == "remove":
            return self._remove(args)
        print("Usage: r4 schedule {list|show|add|edit|pause|resume|remove}", file=sys.stderr)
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
        if args and getattr(args, "as_json", False):
            import json as _json

            schedules = []
            for record in records:
                payload = record.to_dict()
                payload["enabled"] = record.status == "active"
                schedules.append(payload)
            print(_json.dumps(schedules, indent=2))
            return 0
        print(f"Schedules (local store: {self._store().path}):")
        if not records:
            print("  (none yet — add one with `r4 schedule add`)")
            return 0
        print(f"{'ID':<10} {'NAME':<20} {'CRON':<18} {'STATUS':<8} {'NEXT RUN':<20}")
        print("-" * 80)
        for r in records:
            next_run = r.next_run or "-"
            row = f"{r.schedule_id:<10} {r.name[:20]:<20} {r.cron:<18} {r.status:<8}"
            print(f"{row} {next_run:<20}")
        print("\nnote: schedules are persisted locally; UMRS server-side scheduler")
        print("routing is not yet exposed via the platform API")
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

    def _add(self, args: Namespace) -> int:
        # Validate cron locally using the shared schema in r4-contracts.
        from r4_contracts.scheduler import validate_cron

        errors = validate_cron(args.cron)
        if errors:
            _report_invalid_cron(args, errors)
            return 1

        try:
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
            params = _parse_params(args.param) if args.param else None
            record = self._store().edit(
                args.schedule_id,
                name=getattr(args, "name", None),
                job_type=getattr(args, "job_type", None),
                cron=args.cron,
                params=params,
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
        except OSError as exc:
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
        except OSError as exc:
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
        except OSError as exc:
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
