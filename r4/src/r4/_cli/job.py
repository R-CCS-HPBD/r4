"""``r4 job`` command handler (Phase 2m, 2026-04-28)."""

from __future__ import annotations

import json
import math
import shlex
import sys
import time
from argparse import ArgumentParser, ArgumentTypeError, Namespace, RawDescriptionHelpFormatter
from pathlib import Path
from typing import Any, cast

from .. import plan_approval
from ._default_venue import default_venue, naming_the_site
from .base import CommandHandler
from .registry import command


@command
class JobCommand(CommandHandler):
    name = "job"
    help = "Durable UMRS jobs"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Inspect, cancel, and retry durable UMRS jobs. Workflow jobs use "
                "scheduler-managed job isolation; model servers run in the mini-RiVault "
                "model sandbox."
            ),
            epilog=(
                "Examples:\n"
                "  r4 job list --status running\n"
                "  r4 job describe <job-id>\n"
                "  r4 job retry <job-id>\n"
                '  r4 job plan /work/run.sh --sbatch-args="--time=01:00:00 --gpus=1" -o plan.json\n'
                "  r4 job commit --plan plan.json"
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        sub = p.add_subparsers(
            dest="job_command",
            title="subcommands",
            metavar="<job-command>",
        )
        sub.required = True

        job_list = sub.add_parser("list", help="List jobs")
        job_list.add_argument("--project", "-p", help="Project ID")
        job_list.add_argument(
            "--status",
            "-s",
            choices=["planned", "queued", "running", "completed", "failed", "cancelled"],
            help="Filter by status",
        )
        job_list.add_argument(
            "--type",
            "-t",
            dest="job_type",
            choices=[
                "index_build",
                "embedding_batch",
                "pipeline_run",
                "endpoint_provision",
                "source_import",
                "cleanup",
            ],
            help="Filter by job type",
        )
        job_list.add_argument("--limit", "-l", type=int, default=20, help="Max results")
        job_list.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_describe = sub.add_parser("describe", help="Show job details")
        job_describe.add_argument("job_id", help="Job ID")
        job_describe.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_events = sub.add_parser(
            "events",
            help="Read one bounded page of durable job events",
            description=(
                "Read one bounded page of durable job events. Pass the returned cursor "
                "back as --after; no additional pages are fetched implicitly."
            ),
        )
        job_events.add_argument(
            "--after",
            type=_event_cursor,
            default=0,
            metavar="CURSOR",
            help="Read events after this cursor (default: 0)",
        )
        job_events.add_argument(
            "--limit",
            "-l",
            type=_event_limit,
            default=50,
            metavar="N",
            help="Maximum events, from 1 to 100 (default: 50)",
        )
        job_events.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_wait = sub.add_parser(
            "wait",
            help="Wait for one job's terminal event",
            description=(
                "Wait for one durable job using only the UMRS terminal-event feed. "
                "Timing out or interrupting the wait never changes the job."
            ),
        )
        job_wait.add_argument("job_id", help="Job ID")
        job_wait.add_argument(
            "--after",
            type=_event_cursor,
            default=0,
            metavar="CURSOR",
            help="Read events after this cursor (default: 0, including existing events)",
        )
        job_wait.add_argument(
            "--timeout",
            type=_wait_timeout,
            default=300.0,
            metavar="SECONDS",
            help="Maximum time to wait; 0 reads the feed once (default: 300)",
        )
        job_wait.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_receipt = sub.add_parser("receipt", help="Show a job's durable result receipt")
        job_receipt.add_argument("job_id", help="Job ID")
        job_receipt.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_manifest = sub.add_parser("manifest", help="Show a job's recorded execution manifest")
        job_manifest.add_argument("job_id", help="Job ID")
        job_manifest.add_argument(
            "--all-attempts",
            action="store_true",
            help="Show the manifest recorded for every attempt",
        )
        job_manifest.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_cancel = sub.add_parser("cancel", help="Cancel a job")
        job_cancel.add_argument("job_id", help="Job ID to cancel")
        job_cancel.add_argument("--force", "-f", action="store_true", help="Force cancel")
        job_cancel.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_retry = sub.add_parser(
            "retry",
            help="Retry a failed job",
            description=(
                "Retry a failed job. The retry inherits the original job's "
                "execution_authority (slurm|k8s|compose); that invariant "
                "never changes across attempts. See development.instructions.md."
            ),
        )

        job_reproduce = sub.add_parser(
            "reproduce",
            help="Executor-backed replay of a job (drift honesty printed)",
            description=(
                "Executor-backed replay (G-P7-2): requeues the job's spec so "
                "the runtime runs it again with the same inputs, and prints "
                "the drift window between the recorded and current code."
            ),
        )
        job_reproduce.add_argument("job_id", help="Job ID to reproduce")
        job_reproduce.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_retry.add_argument("job_id", help="Job ID to retry")
        _register_plan_commands(sub)
        return p

    def handle(self, args: Namespace) -> int:
        from ._helpers import _preflight_check

        with default_venue(args), naming_the_site(args):
            _preflight_check(action="job")
            return cmd_job(args)


def _register_plan_commands(sub: Any) -> None:
    """``plan`` and ``commit`` of one job script (ADR-105 D-4)."""
    plan = sub.add_parser("plan", help="Show what a job script would use; nothing runs")
    plan.add_argument("script_path", help="Absolute path of the script at the site")
    plan.add_argument(
        "--sbatch-args",
        default="",
        metavar="ARGS",
        help='Arguments for sbatch, with "=": --sbatch-args="--time=01:00:00 --gpus=1"',
    )
    plan.add_argument(
        "--max-attempts",
        type=int,
        choices=range(1, 11),
        default=1,
        metavar="N",
        help="How often the script may run, 1 to 10 (default 1); the plan counts all",
    )
    plan.add_argument("--output", "-o", metavar="FILE", help="Write the signed plan to FILE")
    plan.add_argument(
        "--json", "-j", action="store_true", dest="as_json", help="Print the signed plan as JSON"
    )

    commit = sub.add_parser("commit", help="Start the job of a plan saved by `r4 job plan`")
    commit.add_argument(
        "--plan", required=True, metavar="FILE", help="Plan file from `r4 job plan -o FILE`"
    )
    commit.add_argument("--yes", "-y", action="store_true", help="Do not ask for confirmation")
    commit.add_argument("--json", "-j", action="store_true", dest="as_json", help="Output as JSON")


def cmd_job(args):
    """Handle job commands (U-741 to U-744)."""
    from ..client import Client

    client = Client()
    handler = _job_command_handlers().get(args.job_command)
    if handler is None:
        print(f"Unknown job command. Use: {', '.join(_job_command_handlers())}", file=sys.stderr)
        sys.exit(1)
    return handler(args, client)


def _json_print(data) -> None:
    print(json.dumps(data, indent=2))


def _job_status_icons() -> dict[str, str]:
    return {
        "planned": "📋",
        "queued": "⏳",
        "running": "🔄",
        "completed": "✅",
        "all_complete": "✅",
        "failed": "❌",
        "cancelled": "🚫",
    }


def _job_list_item(job) -> dict:
    return {
        "job_id": job.job_id,
        "job_type": job.job_type,
        "status": job.status,
        "attempts": len(job.attempts),
        "max_attempts": job.max_attempts,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "request_id": job.request_id,
    }


def _print_job_list(jobs: list) -> None:
    status_icons = _job_status_icons()
    print(
        f"{'JOB ID':<36}  {'TYPE':<18}  {'STATUS':<12}  {'ATTEMPTS':<8}  "
        f"{'CREATED':<16}  REQUEST ID"
    )
    print("-" * 140)
    for job in jobs:
        icon = status_icons.get(job.status, "❓")
        attempt_str = f"{len(job.attempts)}/{job.max_attempts}"
        created = job.created_at.strftime("%Y-%m-%d %H:%M") if job.created_at else "N/A"
        request_id = job.request_id or "N/A"
        print(
            f"{job.job_id:<36}  {job.job_type:<18}  {icon} {job.status:<10}  "
            f"{attempt_str:<8}  {created:<16}  {request_id}"
        )


def _cmd_job_list(args, client):
    jobs = client.jobs.list(
        project_id=args.project,
        status=args.status,
        job_type=args.job_type,
        limit=args.limit,
    )
    if not jobs:
        print("No jobs found.")
        return None
    if getattr(args, "as_json", False):
        _json_print([_job_list_item(job) for job in jobs])
    else:
        _print_job_list(jobs)
    return None


def _attempt_notes(attempt: Any) -> list[str]:
    """What a knowledge job noted about its run (2026-11-14): the degraded
    reason and the extraction notes it keeps in ``metrics["result"]``, which
    were invisible before (a thin extraction gave no reason anywhere)."""
    raw = (getattr(attempt, "metrics", None) or {}).get("result")
    try:
        result = json.loads(raw) if isinstance(raw, str) else (raw or {})
    except ValueError:
        return []
    if not isinstance(result, dict):
        return []
    notes = [str(note) for note in result.get("extract_notes") or []]
    reason = result.get("degraded_reason")
    return [f"degraded: {reason}", *notes] if reason else notes


def _job_attempt_item(attempt) -> dict:
    return {
        "attempt_id": attempt.attempt_id,
        "attempt_no": attempt.attempt_no,
        "status": attempt.status,
        "backend": attempt.backend,
        "backend_ref": attempt.backend_ref,
        "exit_reason": attempt.exit_reason,
        "started_at": attempt.started_at.isoformat() if attempt.started_at else None,
        "ended_at": attempt.ended_at.isoformat() if attempt.ended_at else None,
        "notes": _attempt_notes(attempt),
    }


def _cancel_field(job: Any) -> dict[str, str]:
    """``{"cancel_state": state}`` when the job read carries one (ADR-139
    D-5), nothing otherwise, so an older server's answer keeps its shape."""
    from ..cancel_state import cancel_state_of

    state = cancel_state_of(job)
    return {"cancel_state": state} if state else {}


def _print_cancel_state(job: Any) -> None:
    """How far a cancel of the job got, in the words every surface uses."""
    from ..cancel_state import cancel_sentence, cancel_state_of

    state = cancel_state_of(job)
    if state:
        print(f"  Cancel:         {cancel_sentence(state)} ({state})")


def _job_description(job) -> dict:
    return {
        **_cancel_field(job),
        "job_id": job.job_id,
        "project_id": job.project_id,
        "user_id": job.user_id,
        "job_type": job.job_type,
        "status": job.status,
        "priority": job.priority,
        "max_attempts": job.max_attempts,
        "restart_policy": job.restart_policy,
        "spec": job.spec,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "updated_at": job.updated_at.isoformat() if job.updated_at else None,
        "active_attempt_id": job.active_attempt_id,
        "commit_attempt_id": job.commit_attempt_id,
        "attempts": [_job_attempt_item(attempt) for attempt in job.attempts],
        "parent_job_id": job.parent_job_id,
        "fan_out_child_job_ids": job.fan_out_child_job_ids,
    }


def _print_job_timestamps(job) -> None:
    if job.created_at:
        print(f"  Created:        {job.created_at.strftime('%Y-%m-%d %H:%M:%S')}")
    if job.updated_at:
        print(f"  Updated:        {job.updated_at.strftime('%Y-%m-%d %H:%M:%S')}")


def _print_job_spec(spec: dict | None) -> None:
    if not spec:
        return
    print("\nSpec:")
    for key, value in spec.items():
        print(f"  {key}: {value}")


def _attempt_status_icons() -> dict[str, str]:
    return {
        "created": "📝",
        "submitted": "📤",
        "running": "🔄",
        "succeeded": "✅",
        "failed": "❌",
        "lost": "💀",
    }


def _print_attempt(attempt, status_icons: dict[str, str]) -> None:
    icon = status_icons.get(attempt.status, "❓")
    print(f"\n  #{attempt.attempt_no} [{attempt.attempt_id[:8]}...] {icon} {attempt.status}")
    print(f"    Backend: {attempt.backend}")
    optional_fields = [
        ("Ref", attempt.backend_ref),
        (
            "Started",
            attempt.started_at.strftime("%Y-%m-%d %H:%M:%S") if attempt.started_at else None,
        ),
        (
            "Ended",
            attempt.ended_at.strftime("%Y-%m-%d %H:%M:%S") if attempt.ended_at else None,
        ),
        ("Exit Reason", attempt.exit_reason),
        ("Detail", attempt.status_detail),
    ]
    for label, value in optional_fields:
        if value:
            print(f"    {label}: {value}")
    for note in _attempt_notes(attempt):
        print(f"    Note: {note}")


def _print_job_attempts(attempts: list) -> None:
    if not attempts:
        return
    print(f"\nAttempts ({len(attempts)}):")
    status_icons = _attempt_status_icons()
    for attempt in attempts:
        _print_attempt(attempt, status_icons)


def _print_job_description(job) -> None:
    icon = _job_status_icons().get(job.status, "❓")
    print(f"Job: {job.job_id}")
    print("=" * 60)
    print(f"  Request ID:     {job.request_id or 'N/A'}")
    print(f"  Type:           {job.job_type}")
    print(f"  Status:         {icon} {job.status}")
    _print_cancel_state(job)
    print(f"  Project:        {job.project_id}")
    print(f"  User:           {job.user_id}")
    print(f"  Priority:       {job.priority}")
    print(f"  Restart Policy: {job.restart_policy}")
    print(f"  Max Attempts:   {job.max_attempts}")
    if job.parent_job_id:
        print(f"  Parent Job:     {job.parent_job_id}")
    if job.fan_out_child_job_ids:
        print(f"  Fan-out Children: {', '.join(job.fan_out_child_job_ids)}")
    _print_job_timestamps(job)
    _print_job_spec(job.spec)
    _print_job_attempts(job.attempts)


def _cmd_job_describe(args, client):
    job = client.jobs.get(args.job_id)
    if args.as_json:
        _json_print(_job_description(job))
    else:
        _print_job_description(job)


def _event_cursor(value: str) -> int:
    """Validate a job-event cursor before constructing a client."""
    try:
        cursor = int(value)
    except ValueError as exc:
        raise ArgumentTypeError("cursor must be a non-negative integer") from exc
    if cursor < 0:
        raise ArgumentTypeError("cursor must be a non-negative integer")
    return cursor


def _event_limit(value: str) -> int:
    """Keep one CLI read within the event route's page bounds."""
    try:
        limit = int(value)
    except ValueError as exc:
        raise ArgumentTypeError("limit must be an integer from 1 to 100") from exc
    if not 1 <= limit <= 100:
        raise ArgumentTypeError("limit must be an integer from 1 to 100")
    return limit


def _wait_timeout(value: str) -> float:
    """Validate a bounded wait before constructing a client."""
    try:
        timeout = float(value)
    except ValueError as exc:
        raise ArgumentTypeError("timeout must be a non-negative finite number") from exc
    if timeout < 0 or not math.isfinite(timeout):
        raise ArgumentTypeError("timeout must be a non-negative finite number")
    return timeout


def _read_job_event_page(client: Any, *, after: int, limit: int) -> dict[str, Any]:
    """The single event-read path shared by ``job events`` and ``job wait``."""
    return cast(dict[str, Any], client.jobs.events(after=after, limit=limit))


def _cmd_job_events(args: Namespace, client: Any) -> None:
    """Render exactly one server event page, without reshaping its JSON."""
    page = _read_job_event_page(client, after=args.after, limit=args.limit)
    if args.as_json:
        _json_print(page)
        return
    events = page.get("events") or []
    if not events:
        print("No job events found.")
    for event in events:
        print(f"{event.get('id', '-')}  {event.get('kind', '-')}  {event.get('title', '-')}")
        if event.get("created_at"):
            print(f"  created_at: {event['created_at']}")
        if event.get("detail"):
            print(f"  detail: {json.dumps(event['detail'], indent=2, default=str)}")
    print(f"cursor: {page.get('cursor', args.after)}")


def _wait_for_job_event(
    client: Any, job_id: str, *, after: int, timeout: float
) -> tuple[dict[str, Any] | None, int]:
    """Return the job's terminal event and the last consumed event cursor."""
    cursor = after
    deadline = time.monotonic() + timeout
    while True:
        page = _read_job_event_page(client, after=cursor, limit=50)
        events = page.get("events", [])
        cursor = max(cursor, int(page.get("cursor") or cursor))
        for event in events:
            cursor = max(cursor, int(event.get("id") or cursor))
            detail = event.get("detail") or {}
            status = _job_wait_event_status(event)
            if detail.get("job_id") == job_id and status in _JOB_WAIT_TERMINAL_STATUSES:
                return event, cursor
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, cursor
        time.sleep(min(1.0, remaining))


_JOB_WAIT_TERMINAL_STATUSES = frozenset(
    {"succeeded", "completed", "all_complete", "failed", "cancelled", "lost", "timeout"}
)


def _job_wait_event_status(event: dict[str, Any]) -> str:
    detail = event.get("detail") or {}
    status = detail.get("status")
    if status:
        return str(status).lower()
    return str(event.get("kind", "unknown")).removeprefix("job.").lower()


def _cmd_job_wait(args: Namespace, client: Any) -> int:
    try:
        event, cursor = _wait_for_job_event(
            client, args.job_id, after=args.after, timeout=args.timeout
        )
    except KeyboardInterrupt:
        print(f"\nInterrupted; job {args.job_id} was not changed.", file=sys.stderr)
        return 130
    status = _job_wait_event_status(event) if event is not None else "timeout"
    result = {"job_id": args.job_id, "status": status, "cursor": cursor, "event": event}
    if args.as_json:
        _json_print(result)
    elif event is None:
        print(
            f"Job {args.job_id} did not finish within {args.timeout:g}s; it was not changed.",
            file=sys.stderr,
        )
    else:
        print(f"Job {args.job_id}: {status}")
        print(f"cursor: {cursor}")
    if event is None:
        return 124
    return 0 if status in {"succeeded", "completed", "all_complete"} else 1


def _cmd_job_receipt(args: Namespace, client: Any) -> None:
    """A native build's ``build`` field is never printed as served: r4 builds
    each value again (:mod:`r4.build_receipt`) and prints it as a block of
    its own, under what was signed, recorded and reported (ADR-141)."""
    from .. import build_receipt

    receipt = client.jobs.receipt(args.job_id)
    if getattr(args, "as_json", False):
        _json_print(build_receipt.with_checked(receipt))
        return
    # Who started the job and how far its cancel got are said in words, by
    # the one module every receipt surface uses (ADR-139 D-6); an older
    # server's receipt has neither and prints as before.
    from ..job_receipt_view import receipt_lines, without_sections

    print(f"Receipt for job: {args.job_id}")
    for key, value in without_sections(receipt).items():
        if key == "build":
            continue
        if key == "result_manifest" and isinstance(value, dict):
            from .workflow import _print_manifest_outputs

            _print_manifest_outputs(value, include_name=True)
            continue
        print(f"  {key}: {value}")
    for line in receipt_lines(receipt):
        print(f"  {line}")
    block = build_receipt.lines(receipt.get("build"))
    if block:
        print("\n".join(block))


def _cmd_job_manifest(args: Namespace, client: Any) -> None:
    result = client.jobs.manifest(args.job_id, all_attempts=getattr(args, "all_attempts", False))
    if getattr(args, "as_json", False):
        _json_print(result)
        return
    print(f"Manifest for job: {args.job_id}")
    for key, value in result.items():
        print(f"  {key}: {value}")


def _cmd_job_cancel(args, client):
    """Say how far the cancel got (ADR-139 D-5), not that the work ended."""
    from ..cancel_state import cancel_message_of, cancel_sentence, cancel_state_of

    job = client.jobs.cancel(args.job_id)
    state, message = cancel_state_of(job), cancel_message_of(job)
    if getattr(args, "as_json", False):
        _json_print(
            {"job_id": job.job_id, "status": job.status, "cancel_state": state, "message": message}
        )
        return
    print(f"Job {job.job_id}: {cancel_sentence(state)}")
    print(f"  Status: {job.status}")
    if message:
        print(f"  Server message: {message}")


def _cmd_job_retry(args, client):
    job = client.jobs.retry(args.job_id)
    print(f"✓ Queued job for retry: {job.job_id}")
    print(f"  Status: {job.status}")
    print(f"  Attempts: {len(job.attempts)}/{job.max_attempts}")


def _cmd_job_reproduce(args, client):
    """Executor-backed replay + drift-window print (G-P7-2 remedy)."""
    result = client.jobs.reproduce(args.job_id)
    if getattr(args, "as_json", False):
        print(json.dumps(result, indent=2))
        return
    print(f"✓ Reproduced job (executor-backed replay): {result['job_id']}")
    drift = result.get("drift") or {}
    same = drift.get("same_code")
    if drift.get("pinned") is not True:
        print("  drift: prior attempt has no recorded code version — window undeclared")
    elif same is True:
        print(f"  drift: none (code {drift.get('current_code_sha', '')[:12]} unchanged)")
    else:
        recorded = drift.get("recorded_code_sha") or ""
        current = drift.get("current_code_sha") or ""
        print(f"  drift: code changed {recorded[:12]} → {current[:12]}")


def _write_plan_file(plan: dict[str, Any], path: str) -> bool:
    output = Path(path).expanduser()
    try:
        output.write_text(json.dumps(plan, indent=2) + "\n", encoding="utf-8")
    except OSError as exc:
        print(f"Error: could not write plan {output}: {exc}", file=sys.stderr)
        return False
    return True


def _print_job_plan(plan: dict[str, Any], path: str | None) -> None:
    from ..script_plan import script_plan_lines

    print(f"Plan {str(plan.get('digest') or '')[:12]} (nothing has started):")
    print("\n".join(script_plan_lines(plan.get("signed") or {})))
    print(
        f"To start it: r4 job commit --plan {shlex.quote(path)}"
        if path
        else "To start it, save the plan with --output FILE, then r4 job commit --plan FILE."
    )


def _print_site_warnings(client: Any, plan: Any) -> None:
    """Where the plan and the site's measured record disagree, on stderr
    (ADR-141 D-5): warnings only, and nothing when no record was read."""
    from .. import site_limits

    check = site_limits.job_plan_check(client, plan)
    if check is not None:
        print(*site_limits.warning_lines(check), sep="\n", file=sys.stderr)


def _cmd_job_plan(args: Namespace, client: Any) -> int:
    try:
        sbatch_args = shlex.split(args.sbatch_args)
    except ValueError as exc:
        print(f"Error: --sbatch-args: {exc}", file=sys.stderr)
        return 2
    plan = client.jobs.plan(
        args.script_path, sbatch_args=sbatch_args, max_attempts=args.max_attempts
    )
    if args.output and not _write_plan_file(plan, args.output):
        return 1
    if args.as_json:
        _json_print(plan)
    else:
        _print_job_plan(plan, args.output)
    _print_site_warnings(client, plan)
    return 0


def _read_job_plan(path: str) -> tuple[dict[str, Any], str] | None:
    """The signed object and digest of a saved script plan, unchanged."""
    from ..script_plan import signed_plan_kind

    try:
        plan = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"Error: could not read --plan {path}: {exc}", file=sys.stderr)
        return None
    found: dict[str, Any] = plan if isinstance(plan, dict) else {}
    raw, digest = found.get("signed"), found.get("digest")
    signed: dict[str, Any] = raw if isinstance(raw, dict) else {}
    kind = signed_plan_kind(signed) if digest else ""
    if kind != "script":
        other = " Use `r4 workflow commit` for this workflow plan." if kind else ""
        print(f"Error: {path} is not a plan from `r4 job plan`.{other}", file=sys.stderr)
        return None
    return signed, str(digest)


def _plan_approved(signed: dict[str, Any], digest: str, yes: bool) -> bool:
    """Show the plan on stderr; True with ``--yes`` or a typed yes."""
    from ..script_plan import script_plan_lines
    from ._plan_confirm import plan_approved

    lines = [f"Plan {digest[:12]}:", *script_plan_lines(signed)]
    return plan_approved(lines, yes, "Start this job?", sys.stdin, sys.stderr)


def _cmd_job_commit(args: Namespace, client: Any) -> int:
    """Start a saved plan once the person has seen it. That is a person's
    approval, so it refuses in the assistant's shell (its tool: ``job_commit``)."""
    from ..hpc_signing import person_refusal

    refusal = person_refusal("commit", needs_tty=False, command="r4 job")
    if refusal:
        print(f"Error: {refusal} The assistant uses its job_commit tool.", file=sys.stderr)
        return 1
    saved = _read_job_plan(args.plan)
    if saved is None:
        return 2
    signed, digest = saved
    if not _plan_approved(signed, digest, args.yes):
        return 1
    # The person's own commit of a plan the assistant made is their approval.
    result = client.jobs.commit(
        signed=signed, digest=digest, **plan_approval.person_approval(signed, digest)
    )
    if args.as_json:
        _json_print(result)
        return 0
    print(f"job_id  : {result.get('job_id', '-')}")
    print(f"status  : {result.get('status', '-')}")
    if result.get("existing_job"):
        print("This plan was already committed; no new job was started.")
    return 0


def _job_command_handlers() -> dict[str, Any]:
    return {
        "list": _cmd_job_list,
        "describe": _cmd_job_describe,
        "events": _cmd_job_events,
        "wait": _cmd_job_wait,
        "receipt": _cmd_job_receipt,
        "manifest": _cmd_job_manifest,
        "cancel": _cmd_job_cancel,
        "retry": _cmd_job_retry,
        "reproduce": _cmd_job_reproduce,
        "plan": _cmd_job_plan,
        "commit": _cmd_job_commit,
    }
