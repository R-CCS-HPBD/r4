"""``r4 job`` command handler (Phase 2m, 2026-04-28)."""

from __future__ import annotations

from argparse import ArgumentParser, Namespace, RawDescriptionHelpFormatter
from typing import Any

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
                "  r4 job retry <job-id>"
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

        job_receipt = sub.add_parser("receipt", help="Show a job's durable result receipt")
        job_receipt.add_argument("job_id", help="Job ID")
        job_receipt.add_argument(
            "--json", "-j", action="store_true", dest="as_json", help="Output as JSON"
        )

        job_cancel = sub.add_parser("cancel", help="Cancel a job")
        job_cancel.add_argument("job_id", help="Job ID to cancel")
        job_cancel.add_argument("--force", "-f", action="store_true", help="Force cancel")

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
        return p

    def handle(self, args: Namespace) -> int:
        from ._helpers import _preflight_check

        _preflight_check(action="job")

        return cmd_job(args)


def cmd_job(args):
    """Handle job commands (U-741 to U-744)."""
    import sys

    from ..client import Client

    client = Client()
    handler = _job_command_handlers().get(args.job_command)
    if handler is None:
        print("Unknown job command. Use: list, describe, cancel, retry", file=sys.stderr)
        sys.exit(1)
    return handler(args, client)


def _json_print(data) -> None:
    import json

    print(json.dumps(data, indent=2))


def _job_status_icons() -> dict[str, str]:
    return {
        "planned": "📋",
        "queued": "⏳",
        "running": "🔄",
        "completed": "✅",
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
    import json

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


def _job_description(job) -> dict:
    return {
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
    print(f"  Project:        {job.project_id}")
    print(f"  User:           {job.user_id}")
    print(f"  Priority:       {job.priority}")
    print(f"  Restart Policy: {job.restart_policy}")
    print(f"  Max Attempts:   {job.max_attempts}")
    _print_job_timestamps(job)
    _print_job_spec(job.spec)
    _print_job_attempts(job.attempts)


def _cmd_job_describe(args, client):
    job = client.jobs.get(args.job_id)
    if args.as_json:
        _json_print(_job_description(job))
    else:
        _print_job_description(job)


def _cmd_job_receipt(args: Namespace, client: Any) -> None:
    receipt = client.jobs.receipt(args.job_id)
    if getattr(args, "as_json", False):
        _json_print(receipt)
        return
    print(f"Receipt for job: {args.job_id}")
    for key, value in receipt.items():
        print(f"  {key}: {value}")


def _cmd_job_cancel(args, client):
    job = client.jobs.cancel(args.job_id)
    print(f"✓ Cancelled job: {job.job_id}")
    print(f"  Status: {job.status}")


def _cmd_job_retry(args, client):
    job = client.jobs.retry(args.job_id)
    print(f"✓ Queued job for retry: {job.job_id}")
    print(f"  Status: {job.status}")
    print(f"  Attempts: {len(job.attempts)}/{job.max_attempts}")


def _cmd_job_reproduce(args, client):
    """Executor-backed replay + drift-window print (G-P7-2 remedy)."""
    result = client.jobs.reproduce(args.job_id)
    if getattr(args, "as_json", False):
        import json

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


def _job_command_handlers():
    return {
        "list": _cmd_job_list,
        "describe": _cmd_job_describe,
        "receipt": _cmd_job_receipt,
        "cancel": _cmd_job_cancel,
        "retry": _cmd_job_retry,
        "reproduce": _cmd_job_reproduce,
    }
