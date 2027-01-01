"""``r4 workflow`` command handler (Phase 2k, 2026-04-25).

Thin CLI wrapper around :class:`r4.workflows.WorkflowClient`, exposing
``r4 workflow list|plan|commit|trigger|upload|status|cancel`` against the Gateway
endpoints implemented in ``gateway/gateway/routes/workflows.py``.

ADR-113 (2026-11-08): every subcommand that names a workflow takes
``NAME@VERSION`` or ``--version VERSION`` (the default is the highest
registered SemVer); ``versions`` lists them, ``adopt`` turns a
name-versioned workflow into NAME@VERSION, ``triggers --pin`` chooses the
version ingest triggers run.
"""

from __future__ import annotations

import argparse
import json
import shlex
import shutil
import sys
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Mapping

from r4_contracts.workflows import resolve_workflow_ref, workflow_ref_label

from .. import plan_approval
from ..errors import APIError, R4Error
from . import _workflow_chunks as batch
from . import workflow_setup
from ._default_venue import default_venue, naming_the_site
from ._input_check import start_when_checked
from ._serve_window import ENDPOINT_OVERRIDES_KEY, endpoint_overrides, parse_duration_sec
from .base import CommandHandler
from .commons_guard import (
    commons_share_refused,
    print_commons_upload_note,
    requested_access,
)
from .registry import command

if TYPE_CHECKING:
    from ..config import Config
    from ..workflows import WorkflowClient


@command
class WorkflowCommand(CommandHandler):
    """``r4 workflow`` — UMRS workflow registry pass-through (A-1106)."""

    name = "workflow"
    help = "List, upload, and trigger UMRS workflows"

    def register(self, subparsers) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description="List, upload, trigger, inspect, and cancel UMRS workflows.",
            epilog=(
                "Examples:\n"
                "  r4 workflow list\n"
                "  r4 workflow versions my-workflow\n"
                "  r4 workflow upload ./workflow.zip\n"
                "  r4 workflow plan my-workflow@1.2.0 --param foo=bar -o plan.json\n"
                "  r4 workflow commit my-workflow@1.2.0 --plan plan.json\n"
                "  r4 workflow trigger my-workflow@1.2.0 --param foo=bar\n"
                "  r4 workflow export my-workflow -o ./exports/ --extract ./my-workflow-src\n"
                "  r4 workflow trigger my-workflow --param foo=bar\n"
                "  r4 workflow trigger my-workflow --params-file params.json\n"
                "  r4 workflow run ./workflow_dir --params-json '{\"threshold\": 0.8}' --wait"
            ),
            formatter_class=argparse.RawDescriptionHelpFormatter,
        )
        sub = parser.add_subparsers(
            dest="workflow_command",
            title="subcommands",
            metavar="<workflow-command>",
        )
        sub.required = True

        sub_list = sub.add_parser("list", help="List registered workflows")
        sub_list.add_argument("--scope", choices=["user", "project", "system"])
        sub_list.add_argument("--name", help="Filter by name substring")
        sub_list.add_argument(
            "--all",
            action="store_true",
            dest="all_users",
            help="List every owner's workflows (admin only; ignored otherwise)",
        )
        sub_list.add_argument(
            "--all-versions",
            action="store_true",
            dest="all_versions",
            help="One row per registered version (default: one row per workflow)",
        )
        sub_list.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_versions = sub.add_parser(
            "versions", help="List every registered version of a workflow (ADR-113)"
        )
        sub_versions.add_argument("workflow_name")
        sub_versions.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_adopt = sub.add_parser(
            "adopt",
            help=(
                "Re-register a workflow whose name carries a version (my-wf-v1.2.0) "
                "as NAME@VERSION; its access and triggers move with it (owner or admin)"
            ),
        )
        sub_adopt.add_argument("from_name", metavar="OLD_NAME")
        sub_adopt.add_argument("--as", dest="new_name", required=True, metavar="NAME")
        sub_adopt.add_argument("--version", required=True, metavar="VERSION")
        sub_adopt.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_trigger = sub.add_parser("trigger", help="Trigger a workflow run")
        sub_trigger.add_argument("workflow_name", help="NAME or NAME@VERSION")
        _add_version_arg(sub_trigger)
        sub_trigger.add_argument(
            "--param",
            "-p",
            action="append",
            default=[],
            metavar="KEY=VALUE",
            help="Workflow parameter (repeatable)",
        )
        sub_trigger.add_argument(
            "--params-json",
            metavar="JSON",
            help="Workflow input parameters as a JSON object string (as in the Studio view)",
        )
        sub_trigger.add_argument(
            "--params-file",
            metavar="FILE",
            help="Path to a JSON file with the workflow input definition",
        )
        sub_trigger.add_argument(
            "--input-file",
            action="append",
            default=[],
            help="Input file ID or S3 key (repeatable)",
        )
        selection = sub_trigger.add_mutually_exclusive_group()
        selection.add_argument(
            "--select",
            action="append",
            default=[],
            metavar="S3_URI",
            help="Selected object ref (repeatable); the server derives stems",
        )
        selection.add_argument(
            "--select-from",
            metavar="FILE",
            help="Read selected object refs and an optional selection digest from a JSON file",
        )
        selection.add_argument(
            "--input-batch",
            metavar="ID",
            help="Input batch id (`r4 intake push --batch`): its verified objects of yours",
        )
        sub_trigger.add_argument(
            "--selection-digest",
            metavar="sha256:DIGEST",
            help="The plan's input_manifest_digest (requires --select or --select-from)",
        )
        sub_trigger.add_argument("--project", dest="project_id")
        _add_graph_arg(sub_trigger)
        sub_trigger.add_argument("--wait", action="store_true", help="Block until run finishes")
        sub_trigger.add_argument(
            "--mcp-tool",
            action="append",
            default=[],
            metavar="TOOL_NAME",
            help="MCP tool to inject into workflow context (repeatable)",
        )
        sub_trigger.add_argument("--json", "-j", action="store_true", dest="as_json")
        _add_endpoint_override_flags(sub_trigger)
        workflow_setup.add_setup_flags(sub_trigger)
        _register_gated_trigger(sub_trigger)

        sub_plan = sub.add_parser(
            "plan", help="Preview a run as a complete server-signed JSON plan; nothing runs"
        )
        sub_plan.add_argument("workflow_name", help="Workflow NAME or NAME@VERSION")
        _add_version_arg(sub_plan)
        sub_plan.add_argument("--param", "-p", action="append", default=[], metavar="KEY=VALUE")
        sub_plan.add_argument("--params-json", metavar="JSON")
        sub_plan.add_argument("--params-file", metavar="FILE")
        sub_plan.add_argument(
            "--input-file",
            "-i",
            action="append",
            default=[],
            metavar="KEY",
            help="Input file key (repeatable)",
        )
        sub_plan.add_argument(
            "--select",
            action="append",
            default=[],
            metavar="REF",
            help=(
                "Selected s3://bucket/key object ref (repeatable); the server derives stems "
                "and the workflow declaration chooses the parameter"
            ),
        )
        sub_plan.add_argument(
            "--select-from",
            metavar="FILE",
            help="Read selected object refs and an optional selection digest from a JSON file",
        )
        sub_plan.add_argument(
            "--input-batch",
            metavar="ID",
            help=(
                "Input batch id (`r4 intake push --batch`): its verified objects of yours; "
                "mutually exclusive with --select/--select-from"
            ),
        )
        sub_plan.add_argument(
            "--selection-digest",
            metavar="sha256:DIGEST",
            help="The plan's input_manifest_digest (requires --select or --select-from)",
        )
        sub_plan.add_argument("--project", dest="project_id")
        _add_graph_arg(sub_plan)
        sub_plan.add_argument(
            "--output",
            "-o",
            metavar="FILE",
            help="Write the complete JSON plan to FILE instead of stdout",
        )

        sub_commit = sub.add_parser(
            "commit", help="Run the exact server-signed plan saved by `workflow plan`"
        )
        sub_commit.add_argument("workflow_name", help="Workflow NAME or NAME@VERSION")
        _add_version_arg(sub_commit)
        sub_commit.add_argument(
            "--plan", required=True, metavar="FILE", help="Complete JSON plan from `workflow plan`"
        )
        sub_commit.add_argument(
            "--yes",
            "-y",
            action="store_true",
            help="Approve a plan the assistant made without the question",
        )
        sub_commit.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_run = sub.add_parser(
            "run",
            help="Upload a workflow definition (dir or .zip) and immediately trigger it",
        )
        sub_run.add_argument("path", help="Workflow definition directory or .zip bundle")
        sub_run.add_argument("--name", help="Override workflow name")
        sub_run.add_argument(
            "--param",
            "-p",
            action="append",
            default=[],
            metavar="KEY=VALUE",
            help="Workflow parameter (repeatable)",
        )
        sub_run.add_argument(
            "--params-json",
            metavar="JSON",
            help="Workflow input parameters as a JSON object string",
        )
        sub_run.add_argument(
            "--params-file",
            metavar="FILE",
            help="Path to a JSON file with the workflow input definition",
        )
        sub_run.add_argument(
            "--input-file",
            action="append",
            default=[],
            help="Input file ID or S3 key (repeatable)",
        )
        sub_run.add_argument(
            "--select",
            action="append",
            default=[],
            metavar="S3REF",
            help=(
                "Selected s3://bucket/key object ref (repeatable); the server derives stems "
                "and the workflow declaration chooses the parameter"
            ),
        )
        sub_run.add_argument(
            "--select-from",
            metavar="FILE",
            help="Read selected object refs and an optional selection digest from a JSON file",
        )
        sub_run.add_argument(
            "--input-batch",
            metavar="ID",
            help=(
                "Input batch id (`r4 intake push --batch`): its verified objects of yours; "
                "mutually exclusive with --select/--select-from"
            ),
        )
        sub_run.add_argument(
            "--selection-digest",
            metavar="sha256:DIGEST",
            help="The plan's input_manifest_digest (requires --select or --select-from)",
        )
        sub_run.add_argument("--project", dest="project_id")
        sub_run.add_argument("--wait", action="store_true", help="Block until run finishes")
        sub_run.add_argument("--json", "-j", action="store_true", dest="as_json")
        _add_endpoint_override_flags(sub_run)
        workflow_setup.add_setup_flags(sub_run)

        sub_upload = sub.add_parser("upload", help="Upload a workflow ZIP bundle")
        sub_upload.add_argument("path", help="Path to workflow.zip or workflow dir")
        sub_upload.add_argument(
            "--name", help="Override workflow name (default: the name in workflow.json)"
        )
        sub_upload.add_argument(
            "--scope",
            choices=["user", "system"],
            default="user",
            help=(
                "Catalog scope (default: user). system: every user sees and may run "
                "the workflow; admins only"
            ),
        )
        sub_upload.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_vendor = sub.add_parser(
            "vendor",
            help="Install wheel-only Python packages into a workflow's source directory",
        )
        sub_vendor.add_argument("directory", metavar="DIR", help="Workflow directory")
        sub_vendor.add_argument(
            "packages", nargs="*", metavar="PACKAGE", help="Package requirement, e.g. httpx==0.28"
        )
        sub_vendor.add_argument(
            "--arch",
            choices=("aarch64", "x86_64"),
            default="aarch64",
            help="Compute-node architecture (default: aarch64)",
        )
        sub_vendor.add_argument(
            "--remove",
            action="append",
            default=[],
            metavar="PACKAGE",
            help="Remove a recorded package (repeatable); installs nothing",
        )
        sub_vendor.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_delete = sub.add_parser(
            "delete",
            help=(
                "Delete a registered workflow: one version (NAME@X) or every version "
                "(owner or admin)"
            ),
        )
        sub_delete.add_argument("workflow_name", help="NAME (every version) or NAME@VERSION")
        _add_version_arg(sub_delete, "Delete only this version (default: every version)")
        sub_delete.add_argument(
            "--yes",
            "-y",
            action="store_true",
            help="Skip the confirmation prompt",
        )
        sub_delete.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_status = sub.add_parser(
            "status",
            help="Show an execution's status, step DAG and the endpoints its steps use",
        )
        sub_status.add_argument("execution_id")
        sub_status.add_argument("--json", "-j", action="store_true", dest="as_json")
        sub_status.add_argument(
            "--site", metavar="SITE", help="Read the execution at this registered site"
        )
        sub_status.add_argument(
            "--watch", "-w", action="store_true", help="Re-render until the run ends (as `watch`)"
        )
        sub_status.add_argument(
            "--interval",
            type=float,
            default=2.0,
            help="With --watch: poll interval seconds (default 2)",
        )
        sub_status.add_argument(
            "--no-graph",
            action="store_true",
            dest="no_graph",
            help="Skip the step DAG; serving steps are listed under the table instead",
        )

        sub_results = sub.add_parser(
            "results",
            help="Show an execution's per-step outputs (keys, extras) and where to download them",
        )
        sub_results.add_argument("execution_id")
        sub_results.add_argument(
            "--download",
            metavar="DIR",
            help="Also download the run's native manifest outputs into DIR",
        )
        sub_results.add_argument("--json", "-j", action="store_true", dest="as_json")
        sub_results.add_argument(
            "--site", metavar="SITE", help="Read the execution at this registered site"
        )

        sub_outputs = sub.add_parser(
            "outputs", help="Show an execution's server-built outputs manifest"
        )
        sub_outputs.add_argument("execution_id")
        sub_outputs.add_argument("--json", "-j", action="store_true", dest="as_json")
        sub_outputs.add_argument(
            "--site", metavar="SITE", help="Read the outputs manifest at this registered site"
        )

        sub_manifest = sub.add_parser(
            "manifest",
            help="Show native-file result manifest details",
        )
        sub_manifest.add_argument("execution_id")
        sub_manifest.add_argument("--json", "-j", action="store_true", dest="as_json")
        sub_manifest.add_argument(
            "--site", metavar="SITE", help="Read the result manifest at this registered site"
        )
        sub_manifest.add_argument(
            "--download",
            metavar="DIR",
            help="Download every manifest output from its native bucket/key into DIR",
        )

        sub_cancel = sub.add_parser("cancel", help="Cancel a running execution")
        sub_cancel.add_argument("execution_id")
        sub_cancel.add_argument(
            "--site", metavar="SITE", help="Cancel the execution at this registered site"
        )
        sub_cancel.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_approve = sub.add_parser("approve", help="Approve a waiting manual-gate step (W5)")
        sub_approve.add_argument("execution_id")
        _add_site_arg(sub_approve)
        sub_approve.add_argument("step_name")
        sub_approve.add_argument("--approver", help="Approver identity for the audit trail")
        sub_approve.add_argument("--comment", help="Decision comment for the audit trail")

        sub_reject = sub.add_parser("reject", help="Reject a waiting manual-gate step (W5)")
        sub_reject.add_argument("execution_id")
        _add_site_arg(sub_reject)
        sub_reject.add_argument("step_name")
        sub_reject.add_argument("--comment", help="Rejection reason for the audit trail")

        sub_triggers = sub.add_parser(
            "triggers",
            help=(
                "List a workflow's declared event triggers (W4); --pin chooses the version they run"
            ),
        )
        sub_triggers.add_argument(
            "workflow_name", help="NAME, or NAME@VERSION for that version's declared triggers"
        )
        _add_version_arg(sub_triggers, "Show the triggers this version declares")
        sub_triggers.add_argument(
            "--owner", metavar="USER", help="With --pin/--unpin: another owner's workflow (admin)"
        )
        pin = sub_triggers.add_mutually_exclusive_group()
        pin.add_argument("--pin", metavar="VERSION", help="Triggers run this version")
        pin.add_argument(
            "--unpin", action="store_true", help="Triggers run the default (highest) version"
        )
        sub_triggers.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_access = sub.add_parser(
            "access",
            help="Show or set who may run a workflow (user/project/group/system)",
        )
        sub_access.add_argument("workflow_name")
        sub_access.add_argument(
            "--set",
            dest="access_set",
            action="append",
            metavar="SCOPE",
            help="Replace list (repeatable): user:<id>, project:<id>, circle:<proj>/<id>, system",
        )
        sub_access.add_argument(
            "--private",
            action="store_true",
            help="Clear the list: only the owner may run the workflow",
        )

        sub_export = sub.add_parser(
            "export",
            help="Download a workflow you can see (own, system, shared) as a verified zip",
        )
        sub_export.add_argument("workflow_name", help="NAME or NAME@VERSION")
        _add_version_arg(sub_export)
        sub_export.add_argument(
            "--output", "-o", metavar="PATH", help="File or directory (default: ./NAME.zip)"
        )
        sub_export.add_argument(
            "--force", action="store_true", help="Overwrite an existing file (and extracted files)"
        )
        sub_export.add_argument(
            "--extract", metavar="DIR", help="Also unpack the verified zip into DIR"
        )
        sub_export.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_show = sub.add_parser("show", help="Describe a workflow; --graph renders the step DAG")
        sub_show.add_argument("workflow_name", help="NAME or NAME@VERSION")
        _add_version_arg(sub_show)
        sub_show.add_argument(
            "--graph",
            action="store_true",
            help="Render step dependency graph as ASCII layers",
        )
        sub_show.add_argument(
            "--mermaid",
            action="store_true",
            help="With --graph: emit Mermaid flowchart instead of ASCII",
        )
        sub_show.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_watch = sub.add_parser(
            "watch", help="Live re-render an execution's step DAG until terminal"
        )
        sub_watch.add_argument("execution_id")
        _add_site_arg(sub_watch)
        sub_watch.add_argument(
            "--interval",
            type=float,
            default=2.0,
            help="Poll interval seconds (default 2)",
        )
        sub_watch.add_argument(
            "--json",
            "-j",
            action="store_true",
            dest="as_json",
            help="One JSON object per poll (NDJSON), no screen redraw",
        )

        sub_logs = sub.add_parser(
            "logs",
            help="Show what an execution recorded per step: status, timing, the error tail",
        )
        sub_logs.add_argument("execution_id")
        _add_site_arg(sub_logs)
        sub_logs.add_argument("--step", metavar="NAME", help="Only this step")
        sub_logs.add_argument(
            "--tail",
            type=int,
            default=_LOG_TAIL_LINES,
            metavar="N",
            help=f"Last N lines of each error (default {_LOG_TAIL_LINES}; 0 = all)",
        )
        sub_logs.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_errors = sub.add_parser(
            "errors",
            help="Show an execution's workflow, failed-step, and error-log details",
        )
        sub_errors.add_argument("execution_id")
        _add_site_arg(sub_errors)
        sub_errors.add_argument(
            "--tail",
            type=int,
            default=50,
            metavar="N",
            help="Maximum number of native error records (default 50)",
        )
        sub_errors.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_executions = sub.add_parser(
            "executions",
            help="List one bounded page of workflow executions",
            description=(
                "List one bounded page of workflow executions. Pass next_cursor back as "
                "--cursor for another page; no additional pages are fetched implicitly."
            ),
        )
        _add_site_arg(sub_executions)
        sub_executions.add_argument(
            "--status",
            choices=["submitted", "running", "succeeded", "failed", "cancelled"],
            help="Filter by execution status",
        )
        sub_executions.add_argument(
            "--limit",
            type=_execution_limit,
            default=50,
            metavar="N",
            help="Maximum rows to return (1-500, default 50)",
        )
        sub_executions.add_argument(
            "--cursor",
            metavar="CURSOR",
            help="Opaque next_cursor returned by the previous page",
        )
        sub_executions.add_argument(
            "--fields",
            metavar="NAMES",
            help="Comma-separated execution fields to return (execution_id is always kept)",
        )
        sub_executions.add_argument(
            "--summary",
            action="store_true",
            help="Return counts by status and workflow instead of execution rows",
        )
        sub_executions.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_lint = sub.add_parser(
            "lint",
            help=(
                "Check a workflow bundle against the upload contract (description, every "
                "step's depends_on), or lint a knowledge-indexing draft JSON file"
            ),
        )
        sub_lint.add_argument(
            "file", help="Bundle directory, its workflow.json, or a workflow draft JSON file"
        )
        sub_lint.add_argument(
            "--server",
            action="store_true",
            default=False,
            help="Merge with server-side diagnostics",
        )
        sub_lint.add_argument("--json", "-j", action="store_true", dest="as_json")

        sub_def = sub.add_parser(
            "definition",
            help="Persisted run templates: save once, replay exactly (no LLM needed)",
        )
        def_sub = sub_def.add_subparsers(
            dest="definition_command", title="actions", metavar="<action>"
        )
        def_sub.required = True

        d_save = def_sub.add_parser("save", help="Save/update a named run definition")
        d_save.add_argument("name", help="Run definition name")
        d_save.add_argument(
            "--workflow", required=True, help="Registered workflow: NAME or NAME@VERSION"
        )
        _add_version_arg(d_save, "Version a replay runs (default: the one UMRS resolves now)")
        d_save.add_argument("--param", "-p", action="append", default=[], metavar="KEY=VALUE")
        d_save.add_argument("--params-json", metavar="JSON")
        d_save.add_argument("--params-file", metavar="FILE")
        d_save.add_argument("--description", default="")
        d_save.add_argument("--json", "-j", action="store_true", dest="as_json")

        d_list = def_sub.add_parser("list", help="List run definitions (own; all if admin)")
        d_list.add_argument("--json", "-j", action="store_true", dest="as_json")

        d_show = def_sub.add_parser("show", help="Show one run definition")
        d_show.add_argument("name")
        d_show.add_argument("--json", "-j", action="store_true", dest="as_json")

        d_delete = def_sub.add_parser("delete", help="Delete a run definition")
        d_delete.add_argument("name")
        d_delete.add_argument("--yes", "-y", action="store_true", help="Skip confirmation")

        d_run = def_sub.add_parser("run", help="Replay a run definition (exact params)")
        d_run.add_argument("name")
        d_run.add_argument("--wait", action="store_true", help="Block until run finishes")
        d_run.add_argument("--json", "-j", action="store_true", dest="as_json")

        return parser

    def handle(self, args: Namespace) -> int:
        sub = getattr(args, "workflow_command", None)
        if not sub:
            print(
                "Usage: r4 workflow "
                "<list|versions|show|triggers|access|export|plan|commit|trigger|run|upload|vendor|adopt|delete|"
                "definition|status|watch|logs|errors|approve|reject|cancel|lint>",
                file=sys.stderr,
            )
            return 1
        if sub == "lint":
            # Client-side lint is offline: no credentials, no client (only
            # --server builds one, inside _cmd_lint). Tutorial 2026-11-23.
            return _cmd_lint(args)
        if sub == "vendor":
            # Vendoring is local too: it needs an installer, never a venue or login.
            return _cmd_vendor(args)

        from ._helpers import _preflight_check

        with default_venue(args) as venue:
            _preflight_check(action="workflow")

            handler = _subcommands().get(sub)
            if handler is None:
                print(f"Unknown workflow subcommand: {sub}", file=sys.stderr)
                return 1
            client = _workflow_client(args, venue)
            with naming_the_site(args):
                return handler(client.workflows, args)


def _workflow_client(args: Namespace, venue: Config | None) -> Any:
    """The client of the default venue, of a requested site, or the default one.

    Execution IDs stay untouched here: companion ``id@site`` handles are
    already split before they reach this client boundary. ``trigger --site``
    asks for a signed run and builds that site's client itself.
    """
    from ..client import Client
    from ..config import get_config

    if venue is not None:
        return Client(config=venue)
    site = None if args.workflow_command == "trigger" else getattr(args, "site", None)
    if not site:
        return Client()
    base = get_config()
    from ..sites import site_sources
    from ..source_context import config_for_source

    source = next((source for source, _home in site_sources(base) if source.name == site), None)
    if source is None:
        print(f"Error: unknown site '{site}': choose a registered platform source", file=sys.stderr)
        raise SystemExit(1)
    return Client(config=config_for_source(source, base))


def _subcommands() -> dict:
    """Dispatch table (built lazily so forward defs resolve at call time)."""
    return {
        "list": _cmd_list,
        "versions": _cmd_versions,
        "adopt": _cmd_adopt,
        "trigger": _cmd_trigger,
        "run": _cmd_run,
        "upload": _cmd_upload,
        "delete": _cmd_delete,
        "status": _cmd_status,
        "results": _cmd_results,
        "outputs": _cmd_outputs,
        "manifest": _cmd_manifest,
        "cancel": _cmd_cancel,
        "approve": _cmd_approve,
        "reject": _cmd_reject,
        "triggers": _cmd_triggers,
        "access": _cmd_access,
        "export": _cmd_export,
        "plan": _cmd_plan,
        "commit": _cmd_commit,
        "show": _cmd_show,
        "watch": _cmd_watch,
        "logs": _cmd_logs,
        "errors": _cmd_errors,
        "executions": _cmd_executions,
        "lint": lambda _wf, args: _cmd_lint(args),
        "definition": _cmd_definition,
    }


def _add_site_arg(parser: ArgumentParser) -> None:
    parser.add_argument(
        "--site", metavar="SITE", help="The registered site that runs the execution"
    )


def _execution_limit(value: str) -> int:
    """Keep execution pages within the bounds of the UMRS list route."""
    try:
        limit = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("limit must be an integer from 1 to 500") from exc
    if not 1 <= limit <= 500:
        raise argparse.ArgumentTypeError("limit must be an integer from 1 to 500")
    return limit


def _add_version_arg(parser: ArgumentParser, help_text: str | None = None) -> None:
    """``--version X`` (ADR-113 D-3); ``NAME@X`` names the same version."""
    parser.add_argument(
        "--version",
        metavar="VERSION",
        default=None,
        help=help_text or "Workflow version (default: the highest registered); NAME@X works too",
    )


def _ref_or_error(args: Namespace, attr: str = "workflow_name") -> tuple[str, str | None] | None:
    """(name, version) of ``NAME[@X]`` + ``--version``; None after printing
    the error (malformed reference, or two versions that disagree)."""
    try:
        name, version = resolve_workflow_ref(
            getattr(args, attr, "") or "", getattr(args, "version", None)
        )
    except ValueError as exc:
        _print_error(exc)
        return None
    return str(name), version


def _name_only(args: Namespace, why: str) -> str | None:
    """NAME of a per-name subcommand (access, triggers, versions): a version
    in the reference is refused by name with *why*."""
    ref = _ref_or_error(args)
    if ref is None:
        return None
    name, version = ref
    if version:
        print(f"Error: {name}@{version}: {why}", file=sys.stderr)
        return None
    return name


def _str_attr(obj: object, attr: str) -> str:
    """A string attribute, else "" (old servers and test doubles)."""
    value = getattr(obj, attr, "")
    return value if isinstance(value, str) else ""


def _short_digest(digest: object) -> str:
    """First 12 hex characters of a ``source_sha256`` (control characters
    dropped)."""
    return _clean(digest or "")[:12]


def _pin_lines(name: str, version: str, digest: str) -> list[str]:
    """``workflow : name@version`` and the short code digest a run pinned
    (ADR-113 D-4); nothing for what an old server does not send."""
    name, version = _clean(name), _clean(version)
    lines = []
    if name:
        lines.append(f"workflow     : {workflow_ref_label(name, version)}")
    elif version:
        lines.append(f"version      : {version}")
    if digest:
        lines.append(f"digest       : {_short_digest(digest)}")
    return lines


def _print_pin(name: str, version: str, digest: str) -> None:
    for line in _pin_lines(name, version, digest):
        print(line)


def _result_pin_lines(result: object) -> list[str]:
    return _pin_lines(
        _str_attr(result, "workflow_name"),
        _str_attr(result, "workflow_version"),
        _str_attr(result, "source_sha256"),
    )


def _print_result_pin(result: object) -> None:
    for line in _result_pin_lines(result):
        print(line)


#: What to do next for a typed error code (``x-platform-error-code``): the
#: ADR-113 version codes, the graph codes, and a project that requires a plan.
_VERSION_ERROR_HINTS = {
    # UMRS names its REST routes; these are the commands that call them.
    "workflows.plan_required": (
        "nothing was started. This project starts a workflow only from a plan: "
        "`r4 workflow plan NAME ... --output plan.json`, read the plan, then "
        "`r4 workflow commit NAME --plan plan.json`. A run definition has no plan of its "
        "own: plan its workflow with its parameters (`r4 workflow definition show NAME`)"
    ),
    "workflows.invalid_version": (
        "workflow.json needs `version` as MAJOR.MINOR.PATCH[-prerelease], e.g. 1.0.0"
    ),
    "workflows.version_exists": (
        "that version is registered with other files: bump `version` in workflow.json"
    ),
    "workflows.version_not_found": "`r4 workflow versions NAME` lists the registered versions",
    "workflows.code_unavailable": (
        "this version's files were not kept (registered before versions); run another version"
    ),
    "workflows.source_mismatch": (
        "the pinned version's code changed since it was saved or planned; save or plan again"
    ),
    "workflows.unknown_graph": (
        "nothing was started. `r4 knowledge graphs` lists graphs; name one of this project, "
        "or a personal one, that you may write"
    ),
    "workflows.graph_not_active": (
        "nothing was started. An archived graph takes no results; name an active one"
    ),
    "workflows.graph_unavailable": "nothing was started. Try again in a moment",
}


def _print_error(exc: BaseException) -> None:
    """``Error: ...``, the typed error code when the server sent one, and the
    next step for a code that has one (the dry run of 2026-11-23 saw a bare
    409 with no ``workflows.version_exists``)."""
    print(f"Error: {exc}", file=sys.stderr)
    _print_code_and_hint(exc)


def _print_code_and_hint(exc: BaseException) -> None:
    """The typed code and its next step, for a caller with its own first line."""
    details = getattr(exc, "details", None)
    code = details.get("code") if isinstance(details, dict) else None
    if code:
        print(f"code : {code}", file=sys.stderr)
    hint = _VERSION_ERROR_HINTS.get(str(code or ""))
    if hint:
        print(f"hint : {hint}", file=sys.stderr)


def _confirm(prompt: str) -> bool:
    return input(prompt).strip().lower() in ("y", "yes")


def _cmd_definition(wf, args: Namespace) -> int:
    """Dispatch for the nested `definition` subcommand group."""
    action = getattr(args, "definition_command", None)
    handlers = {
        "save": _cmd_def_save,
        "list": _cmd_def_list,
        "show": _cmd_def_show,
        "delete": _cmd_def_delete,
        "run": _cmd_def_run,
    }
    handler = handlers.get(action or "")
    if handler is None:
        print("Usage: r4 workflow definition <save|list|show|delete|run>", file=sys.stderr)
        return 1
    return handler(wf, args)


def _cmd_def_save(wf, args: Namespace) -> int:
    params, err = _parse_parameters(args)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2
    ref = _ref_or_error(args, "workflow")
    if ref is None:
        return 2
    workflow, version = ref
    try:
        data = wf.save_run_definition(
            args.name,
            workflow,
            params=params,
            description=getattr(args, "description", "") or "",
            version=version,
        )
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    pinned = _saved_definition_version(data) or version or ""
    print(f"run definition '{args.name}' saved (workflow={workflow_ref_label(workflow, pinned)})")
    return 0


def _saved_definition_version(data: object) -> str:
    """The ``workflow_version`` UMRS pinned for a saved definition: on the
    save response itself, else on its ``definition`` ("" when none)."""
    if not isinstance(data, dict):
        return ""
    saved = data.get("definition")
    nested = saved.get("workflow_version") if isinstance(saved, dict) else ""
    return str(data.get("workflow_version") or nested or "")


def _cmd_def_list(wf, args: Namespace) -> int:
    try:
        data = wf.list_run_definitions()
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    items = (data or {}).get("definitions", [])
    if args.as_json:
        print(json.dumps(items, indent=2, default=str))
        return 0
    if not items:
        print("No run definitions.")
        return 0
    print(f"{'NAME':<28} {'WORKFLOW':<36} UPDATED")
    print("-" * 98)
    for d in items:
        print(_definition_row(d))
    return 0


def _definition_row(d: dict[str, Any]) -> str:
    """NAME, WORKFLOW (``name@version`` when the definition pins one), UPDATED."""
    workflow = workflow_ref_label(
        str(d.get("workflow_name") or ""), str(d.get("workflow_version") or "")
    )
    return f"{str(d.get('name') or '')[:28]:<28} {workflow[:36]:<36} {d.get('updated_at') or ''}"


def _cmd_def_show(wf, args: Namespace) -> int:
    try:
        data = wf.get_run_definition(args.name)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    definition = (data or {}).get("definition", {})
    if args.as_json:
        print(json.dumps(definition, indent=2, default=str))
        return 0
    print(json.dumps(definition, indent=2, default=str))
    return 0


def _cmd_def_delete(wf, args: Namespace) -> int:
    if not args.yes:
        answer = input(f"Delete run definition '{args.name}'? [y/N] ").strip().lower()
        if answer not in ("y", "yes"):
            print("aborted")
            return 0
    try:
        data = wf.delete_run_definition(args.name)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    print(data.get("message", f"run definition '{args.name}' deleted"))
    return 0


def _cmd_def_run(wf, args: Namespace) -> int:
    try:
        result = wf.trigger_run_definition(args.name, wait=bool(getattr(args, "wait", False)))
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    if args.as_json:
        print(json.dumps(_status_to_dict(result), indent=2, default=str))
        return 0
    print(f"execution accepted: {getattr(result, 'execution_id', '') or '(unknown)'}")
    state = getattr(result, "status", None) or "submitted"
    print(f"status: {state}")
    _print_result_pin(result)
    return 0


def _cmd_delete(wf, args: Namespace) -> int:
    """Delete one version (NAME@X / --version) or every version, after confirmation."""
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref
    what = (
        f"version {version} of workflow '{name}'"
        if version
        else f"workflow '{name}' (every version)"
    )
    if not args.yes and not _confirm(f"Delete {what}? [y/N] "):
        print("aborted")
        return 0
    try:
        data = wf.delete(name, version=version)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    print(data.get("message", f"{what} deleted"))
    _print_delete_details(data)
    return 0


def _print_delete_details(data: object) -> None:
    """The versions a delete removed, and whether files wait for runs (D-6)."""
    removed = data.get("versions") if isinstance(data, dict) else None
    if isinstance(removed, list) and removed:
        print(f"  versions removed: {', '.join(str(v) for v in removed)}")
    if isinstance(data, dict) and data.get("files_deferred"):
        print("  files are kept until the queued or running runs that use them end")


def _cmd_approve(wf, args: Namespace) -> int:
    return _submit_gate_decision(wf, args, approved=True)


def _cmd_reject(wf, args: Namespace) -> int:
    return _submit_gate_decision(wf, args, approved=False)


def _submit_gate_decision(wf, args: Namespace, *, approved: bool) -> int:
    """Submit an approve/reject decision for a waiting gate step (W5).

    The decision is the person's (ADR-139 D-1): like ``r4 workflow commit``,
    the command sends nothing in the assistant's shell, where nobody answers.
    """
    from ..hpc_signing import person_refusal

    action = "approve" if approved else "reject"
    refusal = person_refusal(action, needs_tty=False, command="r4 workflow")
    if refusal:
        tool = "The assistant uses its workflow_approve_gate tool, which asks you."
        print(f"Error: {refusal} {tool}", file=sys.stderr)
        return 1
    try:
        with naming_the_site(args):
            status_obj = wf.approve_gate(
                args.execution_id,
                args.step_name,
                approved=approved,
                approver=getattr(args, "approver", None),
                comment=getattr(args, "comment", None),
            )
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    verdict = "approved" if approved else "rejected"
    print(f"gate {verdict}: {args.step_name} (execution {args.execution_id})")
    state = getattr(status_obj, "status", None) or "unknown"
    print(f"execution status: {state}")
    return 0


def _cmd_triggers(wf, args: Namespace) -> int:
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref
    if getattr(args, "pin", None) or getattr(args, "unpin", False):
        if version:
            print(f"Error: {name}@{version}: give the version to pin with --pin", file=sys.stderr)
            return 2
        pinned = None if args.unpin else args.pin
        return _set_trigger_pin(wf, name, pinned, getattr(args, "owner", None))
    try:
        data = wf.list_workflow_triggers(name, version=version)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1

    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    _print_triggers(name, data)
    return 0


def _print_triggers(name: str, data: dict[str, Any]) -> None:
    """Declared triggers plus the version they fire (ADR-113 D-7)."""
    triggers = data.get("triggers") or []
    label = workflow_ref_label(name, str(data.get("version") or ""))
    if not triggers:
        print(f"{label}: no triggers declared")
    else:
        print(f"{label}: {len(triggers)} trigger(s) declared")
    for line in _trigger_state_lines(name, data, bool(triggers)):
        print(line)
    for index, trig in enumerate(triggers, 1):
        matchers = ", ".join(f"{k}={v}" for k, v in trig.items() if k != "on") or "(any)"
        print(f"  {index}. on={trig.get('on', '?')} {matchers}")


def _trigger_state_lines(name: str, data: dict[str, Any], has_triggers: bool) -> list[str]:
    """Disabled (an adopted old name, D-8), else which version fires (D-7)."""
    if data.get("triggers_disabled"):
        adopted = str(data.get("adopted_as") or "")
        return [f"  disabled: adopted as {adopted}" if adopted else "  disabled"]
    fires = _trigger_fires_line(name, str(data.get("trigger_version") or ""), has_triggers)
    return [fires] if fires else []


def _trigger_fires_line(name: str, pinned: str, has_triggers: bool) -> str:
    """Which version the triggers run: the pin, else the default."""
    if pinned:
        return f"  fires: {name}@{pinned} (pinned; --unpin to follow the default)"
    return "  fires: the default (highest) version" if has_triggers else ""


def _set_trigger_pin(
    wf: WorkflowClient, name: str, version: str | None, owner: str | None = None
) -> int:
    """PUT the trigger version pin (None unpins); *owner*: an admin pins
    another owner's workflow."""
    try:
        data = wf.set_trigger_version(name, version, owner=owner)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    shown = (data or {}).get("trigger_version", version) if isinstance(data, dict) else version
    if shown:
        print(f"{name}: triggers fire {name}@{shown}")
    else:
        print(f"{name}: triggers fire the default (highest) version")
    return 0


def _cmd_access(wf, args: Namespace) -> int:
    """Show or replace a workflow's ADR-080 access list (via the parent Client)."""
    name = _name_only(args, "access applies to every version of a workflow (ADR-113 D-5)")
    if name is None:
        return 2
    wanted = requested_access(args)
    if commons_share_refused(wanted):
        return 2
    client = wf._parent
    try:
        if wanted is None:
            data = client.get_workflow_access(name)
        else:
            data = client.set_workflow_access(name, wanted)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    scopes = data.get("access") or []
    print(f"{name}  owner: {data.get('owner') or '?'}")
    print("  access: " + (", ".join(scopes) if scopes else "owner only"))
    return 0


def _cmd_export(wf: WorkflowClient, args: Namespace) -> int:
    """Download (and optionally unpack) a workflow export zip."""
    from ..workflows import extract_export, read_export_manifest

    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref
    try:
        path = wf.export(name, args.output, overwrite=args.force, version=version)
        manifest = read_export_manifest(path)
        extracted = (
            extract_export(path, args.extract, overwrite=args.force) if args.extract else None
        )
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    summary = _export_summary(name, version, path, manifest, extracted)
    if args.as_json:
        print(json.dumps(summary, indent=2))
        return 0
    print(f"exported {summary['workflow']} -> {path}")
    print(f"  files: {summary['files']}  excluded: {summary['excluded']}  (images not included)")
    if extracted:
        print(f"  extracted to: {extracted}")
    return 0


def _export_summary(
    name: str,
    version: str | None,
    path: Path,
    manifest: dict[str, Any],
    extracted: Path | None,
) -> dict[str, Any]:
    """The ``export`` summary; ``workflow`` is ``name@version`` when known."""
    return {
        "workflow": workflow_ref_label(name, str(manifest.get("version") or version or "")),
        "path": str(path),
        "files": len(manifest.get("files") or []),
        "excluded": len(manifest.get("excluded") or []),
        "extracted_to": str(extracted) if extracted else None,
    }


def _cmd_show(wf, args: Namespace) -> int:
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref
    try:
        desc = wf.describe(name, version=version)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1

    if args.as_json:
        print(json.dumps(desc, indent=2, default=str))
        return 0

    steps = desc.get("steps") or []
    if args.graph or args.mermaid:
        return _print_graph(steps, name, mermaid=bool(args.mermaid))

    shared = _shared_with_caller(wf, desc.get("name", name), desc.get("user_id"))
    _print_description(desc, name, len(steps), shared=shared)
    return 0


def _print_graph(steps: list[Any], title: str, *, mermaid: bool) -> int:
    """``show --graph`` (ASCII layers, each step's endpoint policy under it)
    or ``--mermaid``."""
    from ..workflow_graph import WorkflowGraphError, render_ascii, render_mermaid
    from ._serving_status import policy_badges

    graph = _graph_steps(steps)
    try:
        if mermaid:
            print(render_mermaid(graph, title=title))
        else:
            print(render_ascii(graph, badges=policy_badges(graph)))
    except WorkflowGraphError as exc:
        _print_error(exc)
        return 1
    if _deps_missing(steps):
        print(_DEPS_MISSING_NOTE, file=sys.stderr)
    return 0


def _shared_with_caller(wf: WorkflowClient, name: str, owner: object) -> bool:
    """Whether the caller's catalog lists ``name`` from ``owner`` as shared.

    The describe body carries no shared flag; the list does (UMRS marks rows
    another user shared with the caller). Both name and owner must match, and
    a list error only leaves the label as the owner's scope.
    """
    if not name or not owner:
        return False
    try:
        rows = wf.list_workflows()
    except Exception:  # noqa: BLE001 - the label only; show still prints
        return False
    return any(
        getattr(row, "shared", False) and row.name == name and getattr(row, "owner", "") == owner
        for row in rows
    )


def _print_description(
    desc: dict, fallback_name: str, step_count: int, *, shared: bool = False
) -> None:
    """Human-readable describe payload (non-graph branch of ``show``)."""
    print(f"name        : {_described_name(desc, fallback_name)}")
    _print_version_lines(desc)
    scope = f"shared · {desc['user_id']}" if shared else desc.get("scope", "-")
    print(f"scope       : {scope}")
    if desc.get("user_id"):
        print(f"owner       : {desc['user_id']}")
    description = desc.get("description", "")
    if description:
        print(f"description : {description}")
    print(f"steps       : {step_count} (use --graph to visualise)")
    rows = _schema_parameter_rows(desc.get("parameter_schema") or {})
    if rows:
        print("parameters  :")
        for pname, default, required in rows:
            flag = " (required)" if required else ""
            print(f"  - {pname:<24} default={default}{flag}")


def _print_version_lines(desc: dict[str, Any]) -> None:
    """version, every registered version and the code digest (ADR-113 D-3)."""
    print(f"version     : {desc.get('version') or '-'}")
    versions = [str(v) for v in desc.get("versions") or []]
    if versions:
        print(f"versions    : {', '.join(versions)}")
    if desc.get("source_sha256"):
        print(f"digest      : {_short_digest(desc['source_sha256'])}")
    if desc.get("code") == "unavailable":
        print("code        : unavailable (files not kept; this version cannot run)")


def _described_name(desc: dict[str, Any], fallback_name: str) -> str:
    """UMRS describe answers ``workflow_name`` (``name`` on older servers)."""
    return desc.get("workflow_name") or desc.get("name") or fallback_name


def _schema_parameter_rows(schema: dict[str, Any]) -> list[tuple[str, object, bool]]:
    """(name, default, required) per parameter of a describe ``parameter_schema``.

    The schema is JSON Schema (``properties`` + ``required``); the loop used to
    walk its top-level keys and printed ``type`` / ``properties`` as parameter
    names (ADR-105 S1). A legacy flat ``{name: spec}`` map still prints.
    """
    if not isinstance(schema, dict):
        return []
    is_json_schema = "properties" in schema or schema.get("type") == "object"
    props = schema.get("properties", {}) if is_json_schema else schema
    required = set(schema.get("required") or []) if is_json_schema else set()
    if not isinstance(props, dict):
        return []
    return [
        (name, spec.get("default", "-") if isinstance(spec, dict) else "-", name in required)
        for name, spec in props.items()
    ]


def _parse_kv_pairs(raw: list[str]) -> dict:
    out: dict = {}
    for item in raw:
        if "=" not in item:
            raise ValueError(f"Expected KEY=VALUE, got {item!r}")
        key, value = item.split("=", 1)
        out[key.strip()] = value
    return out


def _parse_parameters(args: Namespace) -> tuple[dict, str | None]:
    """Merge a JSON parameter object with --param KEY=VALUE pairs.

    The JSON object (--params-json / --params-file) is loaded first — this is
    the same ``parameters`` object the Studio view sends — then any
    ``--param KEY=VALUE`` overrides are applied on top.

    Returns ``(params, error)``; ``error`` is a user-facing message or None.
    """
    params: dict = {}
    raw = getattr(args, "params_json", None)
    fpath = getattr(args, "params_file", None)
    if raw and fpath:
        return {}, "Use only one of --params-json and --params-file."
    if fpath:
        raw, err = _read_params_file(fpath)
        if err is not None:
            return {}, err
    if raw:
        obj, err = _load_params_json_object(raw, "--params-json")
        if err is not None:
            return {}, err
        params.update(obj)
    try:
        params.update(_parse_kv_pairs(getattr(args, "param", []) or []))
    except ValueError as exc:
        return {}, str(exc)
    _drop_reserved_parameter(params)
    return params, None


def _drop_reserved_parameter(params: dict) -> None:
    if "_input_manifest" in params:
        params.pop("_input_manifest")
        print(
            "_input_manifest was dropped from the run parameters; the server writes it.",
            file=sys.stderr,
        )


def _read_params_file(fpath) -> tuple[str | None, str | None]:
    """Read a --params-file path; (text, error)."""
    try:
        return Path(fpath).expanduser().read_text(encoding="utf-8"), None
    except (OSError, UnicodeDecodeError) as exc:
        return None, f"Could not read --params-file {fpath}: {exc}"


def _load_params_json_object(raw: str, source: str) -> tuple[dict | None, str | None]:
    """Parse the --params-json/-file object; (obj, error)."""
    try:
        obj = json.loads(raw)
    except json.JSONDecodeError as exc:
        return None, f"{source} is not valid JSON: {exc}"
    if not isinstance(obj, dict):
        return None, "--params-json / --params-file must contain a JSON object."
    return obj, None


def _cmd_list(wf, args: Namespace) -> int:
    filters: dict[str, bool] = {"all_users": bool(getattr(args, "all_users", False))}
    if getattr(args, "all_versions", False):
        filters["all_versions"] = True
    items = _filter_wfs(wf.list_workflows(**filters), getattr(args, "name", None))

    if args.as_json:
        print(json.dumps([_workflow_to_dict(w) for w in items], indent=2))
        return 0
    if not items:
        print("No workflows registered.")
        return 0
    print(f"{'NAME':<32} {'VERSION':<12} {'VERSIONS':<8} {'DESCRIPTION':<40} TAGS")
    print("-" * 110)
    for row in (_wf_row(w) for w in items):
        print(row)
    return 0


def _filter_wfs(items: list, needle: str | None) -> list:
    if not needle:
        return items
    needle = needle.lower()
    return [w for w in items if needle in (getattr(w, "name", "") or "").lower()]


def _wf_row(w) -> str:
    """NAME, VERSION (the default, or the row's own with --all-versions),
    VERSIONS (how many are registered), DESCRIPTION, TAGS."""
    name = (getattr(w, "name", "") or "")[:32]
    version = (_str_attr(w, "version") or "-")[:12]
    versions = getattr(w, "versions", None)
    count = str(len(versions)) if isinstance(versions, list) and versions else "-"
    desc = (getattr(w, "description", "") or "")[:40]
    tags = ", ".join(getattr(w, "tags", []) or [])
    return f"{name:<32} {version:<12} {count:<8} {desc:<40} {tags}"


def _cmd_versions(wf: WorkflowClient, args: Namespace) -> int:
    """Every registered version of one workflow (ADR-113 D-3)."""
    name = _name_only(args, "`versions` lists every version; drop @VERSION")
    if name is None:
        return 2
    try:
        rows = [w for w in wf.list_workflows(all_versions=True) if getattr(w, "name", "") == name]
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    if not rows:
        print(f"Error: no workflow named {name!r} is visible to you", file=sys.stderr)
        return 1
    if args.as_json:
        print(json.dumps([_workflow_to_dict(w) for w in rows], indent=2))
        return 0
    default = _default_version(wf, name)
    print(f"{name}: {len(rows)} version(s); * = the default a run without a version takes")
    print(f"  {'VERSION':<16} {'DIGEST':<13} OWNER")
    for w in rows:
        print(_version_row(w, default))
    return 0


def _version_row(w: object, default: str) -> str:
    """One ``versions`` row: default mark, VERSION, short DIGEST, OWNER label."""
    version = _str_attr(w, "version") or "-"
    mark = "*" if version == default else " "
    owner = ", ".join(getattr(w, "tags", []) or []) or _str_attr(w, "owner")
    digest = _short_digest(_str_attr(w, "source_sha256")) or "-"
    return f"{mark} {version:<16} {digest:<13} {owner}"


def _default_version(wf: WorkflowClient, name: str) -> str:
    """The version a run without one takes (describe's ``version``); "" when
    describe fails: the list still prints, unmarked."""
    try:
        return str(wf.describe(name).get("version") or "")
    except Exception:  # noqa: BLE001 - the marker only
        return ""


def _cmd_adopt(wf: WorkflowClient, args: Namespace) -> int:
    """Re-register OLD_NAME's files as NAME@VERSION (ADR-113 D-8)."""
    try:
        data = wf.adopt(args.from_name, args.new_name, args.version)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    name = str(data.get("name") or args.new_name)
    version = str(data.get("version") or args.version)
    note = " (already adopted, unchanged)" if data.get("unchanged") else ""
    print(f"adopted {args.from_name} -> {name}@{version}{note}")
    if data.get("source_sha256"):
        print(f"  digest: {_short_digest(data['source_sha256'])}")
    print(
        f"  {args.from_name}'s triggers are disabled; once nothing uses it: "
        f"r4 workflow delete {args.from_name}"
    )
    return 0


def _register_gated_trigger(parser: ArgumentParser) -> None:
    """``--site`` and its companions (ADR-112 wave B2: a signed intent)."""
    parser.add_argument(
        "--site",
        default=None,
        help="Run under my own account at this site: review and sign the run (ADR-112)",
    )
    parser.add_argument(
        "--listed-input",
        action="append",
        nargs=3,
        default=[],
        metavar=("STEP", "S3_URI", "FILE"),
        help="An input I choose: r4 hashes my local FILE, the copy of S3_URI (repeatable)",
    )
    parser.add_argument(
        "--show-inputs", action="store_true", help="List every input in the summary"
    )
    parser.add_argument(
        "--yes", action="store_true", help="Skip the y/N prompt (the key still asks)"
    )


def _gated_request(
    args: Namespace, params: dict[str, Any], site: str | None, project: str | None
) -> Any:
    from ..hpc_intents import TriggerRequest, listed_input

    # The same NAME[@X] + --version resolution as the plain trigger (ADR-113 D-3).
    name, version = resolve_workflow_ref(args.workflow_name or "", getattr(args, "version", None))
    listed = tuple(
        listed_input(step, uri, Path(path)) for step, uri, path in (args.listed_input or [])
    )
    return TriggerRequest(
        workflow=name,
        version=version,
        params=params,
        input_files=list(args.input_file or []),
        project=project,
        listed=listed,
        site=site,
        yes=bool(args.yes),
        show_inputs=bool(args.show_inputs),
        graph_id=getattr(args, "graph_id", None),
    )


def _confirm_signing(prompt: str) -> bool:
    """The y/N before a gated run is signed; end of input means no."""
    try:
        return input(f"{prompt} [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


def _gated_client(wf: Any, site: str | None) -> Any:
    if not site:
        return wf._parent
    from .hpc import _site_client

    return _site_client(site)


def _cmd_trigger_gated(wf: Any, args: Namespace, params: dict[str, Any], site: str | None) -> int:
    """Propose, recompute, show, sign, trigger (plan §5 B2.0 item 11)."""
    from ..errors import R4Error
    from ..hpc_intents import run_gated_trigger

    try:
        client = _gated_client(wf, site)
        project = args.project_id or getattr(client.config, "project_id", None)
        answer = run_gated_trigger(
            client, _gated_request(args, params, site, project), confirm=_confirm_signing
        )
    except R4Error as exc:
        print(f"✗ {exc}", file=sys.stderr)
        return 1
    if args.as_json:
        print(json.dumps(answer, indent=2, default=str))
        return 0
    print(f"execution_id : {answer.get('execution_id', '-')}")
    print(f"intent_id    : {answer.get('intent_id', '-')}")
    print(f"status       : {answer.get('status', '-')}")
    if args.wait and answer.get("execution_id"):
        return _print_trigger_summary(
            client.workflows.wait_for_completion(answer["execution_id"]), args
        )
    return 0


def _needs_signature(exc: Exception) -> bool:
    """A plain trigger answered 428 ``signature_required`` (a user_account run)."""
    details = getattr(exc, "details", None) or {}
    code = str(details.get("code") or "")
    return details.get("status_code") == 428 or code.endswith("signature_required")


def _confirm_at_terminal(args: Namespace) -> Namespace:
    """The 428 fallback of a plain trigger enters signing although the
    command was not ``--site`` (the never-auto fence matches only that):
    ``--yes`` never applies there, the person confirms at the terminal
    (D-8; fixer finding 2026-11-08)."""
    return Namespace(**{**vars(args), "yes": False})


def _add_graph_arg(parser: ArgumentParser) -> None:
    parser.add_argument(
        "--graph",
        dest="graph_id",
        metavar="GRAPH",
        help="Knowledge graph (id or name) the results are added to "
        "(default: the project's own graph)",
    )


def _graph_kwargs(args: Namespace) -> dict[str, str]:
    graph_id = getattr(args, "graph_id", None)
    return {"graph_id": graph_id} if graph_id else {}


def _add_endpoint_override_flags(parser: ArgumentParser) -> None:
    """ADR-123 D-7: trigger-time overrides for the endpoints the run starts."""
    parser.add_argument(
        "--serve-for",
        dest="serve_for",
        type=parse_duration_sec,
        metavar="DURATION",
        help="Serving window for every endpoint the run starts (e.g. 30m, 2h); "
        "a capped site refuses one above its ceiling",
    )
    parser.add_argument(
        "--keep-endpoints",
        action="store_true",
        help="Keep the endpoints the run starts serving to their window "
        "instead of stopping them after the run",
    )


def _apply_endpoint_overrides(args: Namespace, params: dict[str, Any]) -> None:
    """Put ``--serve-for`` / ``--keep-endpoints`` into the reserved run parameter."""
    overrides = endpoint_overrides(
        getattr(args, "serve_for", None), bool(getattr(args, "keep_endpoints", False))
    )
    if overrides is not None:
        params[ENDPOINT_OVERRIDES_KEY] = overrides


def _plan_project_id(wf: WorkflowClient, args: Namespace) -> str | None:
    configured = getattr(getattr(wf, "_config", None), "project_id", None)
    return args.project_id or (configured if isinstance(configured, str) else None)


def _write_plan(plan: dict[str, Any], path: str | None) -> int:
    rendered = json.dumps(plan, indent=2) + "\n"
    if not path:
        print(rendered, end="")
        return 0
    output = Path(path).expanduser()
    try:
        output.write_text(rendered, encoding="utf-8")
    except OSError as exc:
        print(f"Error: could not write plan {output}: {exc}", file=sys.stderr)
        return 1
    print(f"plan written: {output}")
    return 0


def _plan_lost_graph(plan: dict[str, Any], graph_id: str | None) -> bool:
    """Whether a server that does not know ``--graph`` left it out of the plan."""
    if not graph_id or (plan.get("signed") or {}).get("graph_id"):
        return False
    print("Error: this server cannot plan a run with --graph; no plan was kept", file=sys.stderr)
    return True


def _cmd_plan(wf: WorkflowClient, args: Namespace) -> int:
    """Resolve and print a signed plan without setting up or triggering a run."""
    params, err = _parse_parameters(args)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref
    if not _apply_selection(wf, args, params, name, version):
        return 2
    project_id = _plan_project_id(wf, args)
    if project_id:
        params.setdefault("project_id", project_id)
    try:
        plan = wf.plan(
            name,
            version=version,
            parameters=params,
            input_files=args.input_file or None,
            **_graph_kwargs(args),
        )
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    return _keep_plan(plan, args)


def _keep_plan(plan: dict[str, Any], args: Namespace) -> int:
    """Write the plan, then the number of runs a chunked one makes."""
    if _plan_lost_graph(plan, args.graph_id):
        return 1
    code = _write_plan(plan, args.output)
    line = batch.plan_line(plan)
    if line:
        # Without --output, stdout is the plan's JSON.
        print(line, file=sys.stdout if args.output else sys.stderr)
    _print_signature_note(plan)
    return code


def _print_signature_note(plan: dict[str, Any]) -> None:
    """Say, on stderr, when UMRS answered that a commit cannot start this run.

    A run under the person's own HPC account starts from their signature, or
    under one standing grant of theirs (``grant_id``). Without this line they
    learn it only when the commit is refused. Both fields are unsigned advice:
    they choose this message and nothing else.
    """
    if plan.get("requires_intent") is not True or plan.get("grant_id"):
        return
    name = workflow_ref_label(
        _clean(plan.get("workflow_name") or "NAME"), _clean(plan.get("version") or "")
    )
    # An empty grant_id also means several grants, or grants UMRS could not
    # read, and it is a snapshot: the note says only what was known then.
    print(
        "note : `r4 workflow commit` cannot start this plan. The run is under your own HPC "
        "account, and when the plan was made UMRS found no single standing grant of yours "
        f"that covers it, so it needs your signature: run `r4 workflow trigger {name}` with "
        "the same parameters and input files in your own terminal, and sign there. If a "
        "standing grant of yours covers the run now, plan again.",
        file=sys.stderr,
    )


def _read_signed_plan(path: str) -> tuple[dict[str, Any], str] | None:
    """Read the signed object and digest without altering either value."""
    try:
        plan = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"Error: could not read --plan {path}: {exc}", file=sys.stderr)
        return None
    if not isinstance(plan, dict):
        print("Error: --plan must contain a complete JSON plan object", file=sys.stderr)
        return None
    signed, digest = plan.get("signed"), plan.get("digest")
    if not isinstance(signed, dict) or not isinstance(digest, str) or not digest:
        print("Error: --plan must contain a signed object and a digest string", file=sys.stderr)
        return None
    return signed, digest


def _print_commit_result(result: dict[str, Any], signed: dict[str, Any], as_json: bool) -> int:
    if as_json:
        print(json.dumps(result, indent=2))
        return 0
    execution = result.get("execution") or {}
    if not isinstance(execution, dict):
        execution = {}
    execution_id = execution.get("execution_id") or result.get("execution_id") or "-"
    plan_id = result.get("plan_id") or execution.get("plan_id") or signed.get("plan_id") or "-"
    print(f"execution_id : {execution_id}")
    print(f"plan_id      : {plan_id}")
    _print_lines(_graph_lines(signed) + batch.chunk_lines(batch.chunks_of(result)))
    return 0


def _graph_lines(signed: dict[str, Any]) -> list[str]:
    graph_id = _clean(signed.get("graph_id") or "")
    return [f"graph        : {graph_id}"] if graph_id else []


def _print_lines(lines: list[str]) -> None:
    for line in lines:
        print(line)


def _signed_value(value: Any) -> str:
    shown = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    # A line break or a text-direction mark in a parameter could fake a line.
    return shown if shown.isprintable() else json.dumps(value)


def _agent_plan_approved(signed: dict[str, Any], digest: str, yes: bool) -> bool:
    """Whether a person approved this plan of the assistant's, here and now.

    Committing it sends the person's approval (ADR-139 D-4), so, like
    ``r4 job commit``, the command refuses in the assistant's shell, shows
    every value UMRS signed, and asks unless ``--yes`` was passed. A person's
    own plan never comes here: its commit carries no approval.
    """
    from ..hpc_signing import person_refusal
    from ._plan_confirm import plan_approved

    refusal = person_refusal("commit", needs_tty=False, command="r4 workflow")
    if refusal:
        print(f"Error: {refusal} The assistant uses its job_commit tool.", file=sys.stderr)
        return False
    lines = [
        f"Plan {digest[:12]}, made by the assistant. UMRS signed:",
        *(f"  {key}: {_signed_value(signed[key])}" for key in sorted(signed)),
    ]
    return plan_approved(lines, yes, "Start this run?", sys.stdin, sys.stderr)


def _cmd_commit(wf: WorkflowClient, args: Namespace) -> int:
    """Commit exactly the signed object and digest returned by ``workflow plan``."""
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, _version = ref  # The signed object, not a new client-side field, pins the version.
    saved = _read_signed_plan(args.plan)
    if saved is None:
        return 2
    signed, digest = saved
    if plan_approval.is_agent_plan(signed) and not _agent_plan_approved(signed, digest, args.yes):
        return 1
    try:
        # The person's own commit of a plan the assistant made is their approval.
        approval = plan_approval.person_approval(signed, digest)
        result = wf.commit(name, signed=signed, digest=digest, **approval)
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    return _print_commit_result(result, signed, args.as_json)


def _cmd_trigger(wf, args: Namespace) -> int:
    params, err = _parse_parameters(args)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2
    ref = _ref_or_error(args)
    if ref is None:
        return 2
    name, version = ref

    _apply_trigger_options(args, params)
    if not _apply_selection(wf, args, params, name, version):
        return 2
    stop = _run_setup(
        args, params, lambda: workflow_setup.registered_manifest(wf, name, version), name
    )
    if stop is not None:
        return stop

    if getattr(args, "site", None):
        return _cmd_trigger_gated(wf, args, params, args.site)
    return _trigger_registered(wf, args, params, name, version)


def _apply_selection(
    wf: Any, args: Namespace, params: dict, name: str, version: str | None
) -> bool:
    """Resolve the registered selection declaration only when its flags are used."""
    has_refs = bool(getattr(args, "select", None)) or getattr(args, "select_from", None) is not None
    if getattr(args, "selection_digest", None) is not None and not has_refs:
        print(
            "selection failed: --selection-digest requires --select or --select-from",
            file=sys.stderr,
        )
        return False
    if (
        not has_refs
        and getattr(args, "input_batch", None) is None
        and getattr(args, "selection_digest", None) is None
    ):
        return True
    try:
        manifest = workflow_setup.registered_manifest(wf, name, version)
        files = getattr(getattr(wf, "_parent", None), "files", None)
        workflow_setup.apply_selection(args, params, manifest, files=files)
    except workflow_setup.SetupError as exc:
        print(f"selection failed: {exc}", file=sys.stderr)
        return False
    return True


def _start_run(
    wf: Any, args: Namespace, params: dict[str, Any], name: str, version: str | None
) -> Any:
    """Trigger the run once the server has checked the selected files."""
    return start_when_checked(
        lambda: wf.trigger(
            workflow_id=name,
            version=version,
            parameters=params,
            input_files=args.input_file or None,
            project_id=getattr(args, "project_id", None),
            wait=_waits(args),
            **_graph_kwargs(args),
        )
    )


def _trigger_registered(
    wf: Any, args: Namespace, params: dict, name: str, version: str | None
) -> int:
    try:
        result = _start_run(wf, args, params, name, version)
    except Exception as exc:  # noqa: BLE001
        if _needs_signature(exc):
            print("This site runs your work under your own account: sign it.", file=sys.stderr)
            return _cmd_trigger_gated(wf, _confirm_at_terminal(args), params, None)
        _print_error(exc)
        return 1
    return _finish_trigger(result, args, params, name, version)


def _apply_trigger_options(args: Namespace, params: dict[str, Any]) -> None:
    """``--mcp-tool`` and the endpoint overrides, as run parameters."""
    mcp_tools = getattr(args, "mcp_tool", []) or []
    if mcp_tools:
        params["mcp_tools"] = mcp_tools
    _apply_endpoint_overrides(args, params)


def _run_setup(args: Namespace, params: dict[str, Any], manifest: Any, name: str) -> int | None:
    """The one-command setup pass (``--data`` / ``--setup`` / ``--plan-setup``):
    bucket, uploads and the missing-input check, from what the workflow
    declares. ``None`` = go on and trigger; an int = stop with that code."""
    if not workflow_setup.wanted(args):
        return None
    try:
        report = workflow_setup.prepare(args, params, manifest(), name)
    except workflow_setup.SetupError as exc:
        print(f"setup failed : {exc}", file=sys.stderr)
        return 2
    return 0 if report is None else None


def _waits(args: Namespace) -> bool:
    """``--download`` needs the finished run, so it waits like ``--wait``."""
    return bool(getattr(args, "wait", False) or getattr(args, "download", None))


def _apply_run_selection(wf: Any, args: Namespace, params: dict[str, Any], manifest: Any) -> bool:
    """Apply a declared selection from the local bundle before uploading it."""
    has_refs = getattr(args, "select", None) or getattr(args, "select_from", None) is not None
    if not (has_refs or getattr(args, "input_batch", None) is not None):
        return True
    try:
        files = getattr(getattr(wf, "_parent", None), "files", None)
        workflow_setup.apply_selection(args, params, manifest, files=files)
    except workflow_setup.SetupError as exc:
        print(f"selection failed: {exc}", file=sys.stderr)
        return False
    return True


def _prepare_run(wf: Any, args: Namespace, params: dict[str, Any], manifest: Any) -> int | None:
    """Run local preparation before upload; return a CLI stop code on failure."""
    if not _apply_run_selection(wf, args, params, manifest):
        return 2
    return _run_setup(args, params, lambda: manifest, args.name or str(manifest.get("name") or ""))


def _finish_trigger(
    result: object, args: Namespace, params: dict[str, Any], name: str, version: str | None
) -> int:
    """The trigger summary, then the ``--download`` of a run that succeeded."""
    code = _print_trigger_summary(result, args, name, version)
    if code or not getattr(args, "download", None):
        return code
    chunks = batch.chunks_of(getattr(result, "outputs", None))
    if chunks:
        return _download_chunks(args, params, chunks)
    return workflow_setup.download_outputs(args, params, _str_attr(result, "execution_id"))


def _download_chunks(args: Namespace, params: dict[str, Any], chunks: list[dict[str, Any]]) -> int:
    """Each chunk's outputs into its own folder: two chunks may write one name."""
    codes = []
    for index, chunk in enumerate(chunks):
        own = Namespace(**{**vars(args), "download": str(Path(args.download) / f"chunk-{index}")})
        run_id = str(chunk.get("execution_id") or "")
        codes.append(workflow_setup.download_outputs(own, params, run_id))
    return max(codes)


def _cmd_run(wf, args: Namespace) -> int:
    """Upload a workflow definition (dir/.zip), then trigger it immediately.

    This is the CLI counterpart (and superset) of the Studio view's
    runWorkflow: the view requires a pre-registered name, while ``run`` also
    packs a local definition into a bundle first.
    """
    params, err = _parse_parameters(args)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2
    _apply_endpoint_overrides(args, params)
    manifest = workflow_setup.local_manifest(args.path)
    stop = _prepare_run(wf, args, params, manifest)
    if stop is not None:
        return stop
    ref, err = _run_upload(wf, args)
    if ref is None:
        print(f"upload failed : {err}", file=sys.stderr)
        return 1
    workflow_id, version = ref
    # ADR-113 D-3: run exactly the version just registered, not the default
    # (an older upload may hold a higher version). Old servers send none.
    print(f"upload accepted: {workflow_ref_label(workflow_id, version or '')}")

    try:
        result = _start_run(wf, args, params, workflow_id, version)
    except Exception as exc:  # noqa: BLE001
        print(f"Error (trigger): {exc}", file=sys.stderr)
        # The upload went through; a typed refusal still needs its next step.
        _print_code_and_hint(exc)
        return 1

    return _finish_trigger(result, args, params, workflow_id, version)


def _run_upload(wf, args: Namespace) -> tuple[tuple[str, str | None] | None, str | None]:
    """Upload the definition for ``run``; ((workflow_id, version), error).
    The version is the one UMRS registered (None from servers before ADR-113)."""
    try:
        result = wf.upload(workflow_path=args.path, workflow_name=args.name)
    except Exception as exc:  # noqa: BLE001
        return None, f"Error (upload): {exc}"

    upload_error = getattr(result, "error", None)
    if upload_error or not getattr(result, "accepted", False):
        detail = upload_error or getattr(result, "message", None) or "not accepted"
        return None, str(detail)
    _print_upload_warnings(result)

    workflow_id = getattr(result, "workflow_id", None) or args.name
    if not workflow_id:
        return None, "upload accepted but no workflow name resolved; pass --name explicitly."
    return (workflow_id, _str_attr(result, "version") or None), None


def _print_upload_warnings(result: object) -> None:
    """The server's upload advice (e.g. a version suffix in the name)."""
    warnings = getattr(result, "warnings", None)
    for warning in warnings if isinstance(warnings, list) else []:
        print(f"warning     : {warning}", file=sys.stderr)


def _print_upload_project_note(wf: Any, result: object) -> None:
    """After an accepted upload from the shared ``default`` project: one
    stderr line saying the workflow is private and how to share it."""
    config = getattr(getattr(wf, "_parent", None), "config", None)
    project = getattr(config, "project_id", None)
    print_commons_upload_note(project, getattr(result, "accepted", False) is True)


def _print_trigger_summary(
    result, args: Namespace, name: str = "", version: str | None = None
) -> int:
    """Shared plain/JSON summary for trigger-family command results; the
    ``workflow : name@version`` line names what runs (ADR-113 D-3)."""
    chunks = batch.chunks_of(getattr(result, "outputs", None))
    code = batch.exit_code(chunks, getattr(result, "status", None))
    if args.as_json:
        shown = {**_status_to_dict(result), **_chunks_json(chunks)}
        print(json.dumps(shown, indent=2, default=str))
        return code

    print(f"execution_id : {getattr(result, 'execution_id', '-')}")
    print(f"status       : {getattr(result, 'status', '-')}")
    pinned = _str_attr(result, "workflow_version") or version or ""
    _print_pin(name or _str_attr(result, "workflow_name"), pinned, "")
    _print_lines(_batch_lines(chunks, getattr(result, "durable_job_id", None), args))
    if getattr(result, "error", None):
        print(f"error        : {result.error}")
        return 1
    return code


def _chunks_json(chunks: list[dict[str, Any]]) -> dict[str, Any]:
    """``{"chunks": …}`` as the server sent them; {} for one run."""
    return {"chunks": chunks} if chunks else {}


def _batch_lines(chunks: list[dict[str, Any]], job_id: object, args: Namespace) -> list[str]:
    """The chunks of a parent and, when some failed, how to run those again."""
    retry = batch.retry_lines(chunks, job_id, getattr(args, "site", None))
    return [*batch.chunk_lines(chunks), *retry]


def _print_upload_summary(result: object, scope: str) -> None:
    """The plain lines of an upload: what was registered, and under which
    catalog scope when it is not the caller's own."""
    print(f"workflow_id : {getattr(result, 'workflow_id', '-')}")
    if _str_attr(result, "version"):
        print(f"version     : {_str_attr(result, 'version')}")
    print(f"status      : {getattr(result, 'status', '-')}")
    if scope != "user":
        print(f"scope       : {scope}")
    if _str_attr(result, "source_sha256"):
        print(f"digest      : {_short_digest(_str_attr(result, 'source_sha256'))}")
    if getattr(result, "message", None):
        print(f"message     : {getattr(result, 'message', '')}")


def _cmd_upload(wf, args: Namespace) -> int:
    # F-001: SDK uses ``workflow_path`` (not ``path``).
    scope = getattr(args, "scope", None) or "user"
    try:
        result = wf.upload(workflow_path=args.path, workflow_name=args.name, scope=scope)
    except R4Error as exc:
        _print_error(exc)
        return 1
    _print_upload_project_note(wf, result)
    if args.as_json:
        print(json.dumps(_status_to_dict(result), indent=2, default=str))
        return 0
    _print_upload_summary(result, scope)
    _print_upload_warnings(result)
    if getattr(result, "error", None):
        print(f"error       : {result.error}")
        return 1
    return 0 if getattr(result, "accepted", False) else 1


_TERMINAL_STATES = {"completed", "succeeded", "failed", "cancelled", "error"}


def _is_terminal(detail: Mapping[str, Any]) -> bool:
    return str(detail.get("status", "")).lower() in _TERMINAL_STATES


def _cmd_watch(wf, args: Namespace) -> int:
    """Poll the execution; re-render status + step DAG until terminal. The
    describe is read once, from the first record; ``--json`` prints one
    object per poll (NDJSON)."""
    import time

    interval = max(0.5, float(getattr(args, "interval", 2.0) or 2.0))
    steps: list[Any] | None = None
    try:
        while True:
            with naming_the_site(args):
                detail = wf.get_execution_detail(args.execution_id)
            if steps is None:
                steps = _watch_step_defs(wf, detail, args)
            _emit_watch(steps, detail, args)
            if _is_terminal(detail):
                break
            time.sleep(interval)
    except KeyboardInterrupt:
        print("\nwatch stopped.", file=sys.stderr)
        return 0
    except Exception as exc:  # noqa: BLE001
        _print_error(exc)
        return 1
    return _watch_exit_code(detail)


def _watch_step_defs(wf: Any, detail: Mapping[str, Any], args: Namespace) -> list[Any]:
    """The describe's steps, unless ``--no-graph`` draws none (``--json``
    still reports them)."""
    if getattr(args, "no_graph", False) and not getattr(args, "as_json", False):
        return []
    return _execution_step_defs(wf, detail)


def _emit_watch(steps: list[Any], detail: dict[str, Any], args: Namespace) -> None:
    """One poll's output: a JSON line, or a frame (the screen cleared first
    on a terminal)."""
    if getattr(args, "as_json", False):
        sys.stdout.write(json.dumps(_watch_json(steps, detail), default=str) + "\n")
    else:
        no_graph = bool(getattr(args, "no_graph", False))
        height = shutil.get_terminal_size().lines if sys.stdout.isatty() else None
        frame = _batch_frame(detail, args.execution_id, height) or _watch_frame(
            None, detail, args.execution_id, steps=steps, no_graph=no_graph
        )
        if height is not None:
            print("\033[2J\033[H", end="")
        sys.stdout.write(frame + "\n")
    sys.stdout.flush()


_PIN_KEYS = ("workflow_name", "workflow_version", "source_sha256")


def _text_field(detail: Mapping[str, Any], key: str) -> str:
    value = detail.get(key)
    return value if isinstance(value, str) else ""


def _watch_json(steps: list[Any], detail: Mapping[str, Any]) -> dict[str, Any]:
    """The NDJSON object of one ``watch --json`` poll."""
    keys = ("execution_id", "status", "progress", "error")
    return {
        **{key: detail.get(key) for key in keys},
        **{key: _text_field(detail, key) for key in _PIN_KEYS},
        "steps": _status_json_steps(steps, detail),
        "serving": detail.get("serving"),
        **_chunks_json(batch.chunks_of(detail)),
    }


def _batch_frame(detail: Mapping[str, Any], execution_id: str, height: int | None = None) -> str:
    """The watch frame of a chunked selection's parent, which runs no step
    and serves nothing itself, cut to *height* lines; "" for one run."""
    chunks = batch.chunks_of(detail)
    if not chunks:
        return ""
    run = _clean(execution_id)
    head = [f"watch {run}", _watch_head(detail, ""), *_progress_lines(detail)]
    lines = batch.chunk_lines(chunks)
    if height is not None:
        # The last line of the terminal is for the cursor.
        lines = batch.cut_lines(chunks, height - len(head) - 1, run)
    return "\n".join(head + lines)


def _watch_frame(
    wf: Any,
    detail: dict[str, Any],
    execution_id: str,
    *,
    steps: list[Any] | None = None,
    no_graph: bool = False,
) -> str:
    """Render one watch frame: summary line + step DAG with statuses and
    serve badges (each serving step's badge in a list when no DAG is drawn);
    the run's last frame adds the serving table. ``watch`` passes the
    *steps* it described once; without them *wf* describes."""
    from ..workflow_serving import serving_view, summary

    if steps is None:
        steps = [] if no_graph else _execution_step_defs(wf, detail)
    view = serving_view(detail)
    lines = [f"watch {_clean(execution_id)}", _watch_head(detail, summary(view))]
    graph = [] if no_graph else _status_graph_lines(steps, detail, view, _terminal_width())
    lines += graph or _progress_lines(detail)
    if _is_terminal(detail) and view is not None:
        lines += _serving_lines(view, dag_drawn=bool(graph))
    elif not graph and view is not None:
        lines += _serving_step_lines(view)
    return "\n".join(lines)


def _clean(value: object) -> str:
    """A server string with its control and bidi characters dropped."""
    from ..workflow_serving import clean

    return clean(value)


def _serving_step_lines(view: Any) -> list[str]:
    """The serving steps and their badges, for a frame with no DAG."""
    from ._serving_status import serving_step_lines

    return serving_step_lines(view, _terminal_width())


def _watch_head(detail: Mapping[str, Any], serving: str) -> str:
    """``status: …  workflow: name@version  digest: …  serving 1/2 ready``."""
    workflow = workflow_ref_label(
        _clean(detail.get("workflow_name") or "-"), _clean(detail.get("workflow_version") or "")
    )
    digest = _short_digest(detail.get("source_sha256"))
    head = [f"status: {_clean(detail.get('status', 'unknown'))}", f"workflow: {workflow}"]
    head += [f"digest: {digest}" if digest else "", serving]
    return "  ".join(part for part in head if part)


def _progress_lines(detail: Mapping[str, Any]) -> list[str]:
    progress = detail.get("progress")
    return [] if progress is None else [f"progress: {float(progress) * 100:.1f}%"]


def _terminal_width() -> int:
    from ._serving_status import terminal_width

    return terminal_width()


def _status_graph_lines(
    steps: list[Any], detail: Mapping[str, Any], view: Any, width: int
) -> list[str]:
    """The step DAG with statuses, each serving step's badge under it."""
    if not steps:
        return []
    from ..workflow_graph import render_ascii
    from ._serving_status import step_badges

    graph = _graph_steps(steps)
    statuses = _statuses_by_step_id(graph, _step_status_map(dict(detail)))
    badges = step_badges(graph, view, width)
    lines = [render_ascii(graph, statuses=statuses, show_action=False, badges=badges)]
    if _deps_missing(steps):
        lines.append(_DEPS_MISSING_NOTE)
    return lines


def _serving_lines(view: Any, *, dag_drawn: bool) -> list[str]:
    """The serving section after a blank line; [] when there is nothing."""
    from ._serving_status import serving_section

    lines = serving_section(view, _terminal_width(), dag_drawn=dag_drawn)
    return ["", *lines] if lines else []


def _execution_step_defs(wf: Any, detail: Mapping[str, Any]) -> list[Any]:
    """Step definitions from the describe of the version the run pinned
    (ADR-113 D-4; best effort). A run from before ADR-113 has no
    ``workflow_version``: the describe then takes the default version."""
    name = detail.get("workflow_name")
    if not name or batch.chunks_of(detail):  # a chunked parent runs no step
        return []
    try:
        desc = wf.describe(name, version=detail.get("workflow_version") or None)
    except Exception:  # noqa: BLE001 — describe may 404 for ad-hoc runs
        return []
    return desc.get("steps") or []


def _step_layers(graph: list[Mapping[str, Any]]) -> dict[int, int]:
    """Graph index -> DAG layer; {} when the graph is malformed."""
    from ..workflow_graph import WorkflowGraphError, layers

    try:
        return {idx: depth for depth, layer in enumerate(layers(graph)) for idx in layer}
    except WorkflowGraphError:
        return {}


def _serving_steps_raw(detail: Mapping[str, Any]) -> Mapping[str, Any]:
    serving = detail.get("serving")
    steps = serving.get("steps") if isinstance(serving, Mapping) else None
    return steps if isinstance(steps, Mapping) else {}


def _json_step_rows(
    graph: list[Mapping[str, Any]], names: list[str]
) -> list[tuple[str, list[str], int | None]]:
    """(name, depends_on, layer) per step: the describe's steps, else the
    names the record and its serving block carry (an ad-hoc run)."""
    if not graph:
        return [(name, [], None) for name in dict.fromkeys(names)]
    depth = _step_layers(graph)
    return [
        (
            str(step.get("name") or step.get("id") or ""),
            list(step.get("depends_on") or []),
            depth.get(i),
        )
        for i, step in enumerate(graph)
    ]


def _status_json_steps(steps: list[Any], detail: Mapping[str, Any]) -> list[dict[str, Any]]:
    """``[{name, status, depends_on, layer, serving}]`` for ``--json``;
    ``status`` is the server's StepProgress word (lowercased), not the
    graph's glyph alias."""
    by_name = _raw_step_statuses(dict(detail))
    raw = _serving_steps_raw(detail)
    rows = _json_step_rows(_graph_steps(steps), [*by_name, *map(str, raw)])
    return [
        {
            "name": name,
            "status": by_name.get(name, "pending"),
            "depends_on": deps,
            "layer": layer,
            "serving": raw.get(name),
        }
        for name, deps, layer in rows
    ]


#: UMRS StepProgress statuses -> the graph's glyph keys (workflow_graph).
_STEP_STATUS_ALIASES = {
    "succeeded": "completed",
    "success": "completed",
    "done": "completed",
    "queued": "pending",
    "submitted": "pending",
    "error": "failed",
    "cancelled": "skipped",
}


def _step_status_map(detail: dict[str, Any]) -> dict[str, str]:
    """Map step name -> graph status over the execution's step records.

    The execution detail carries a top-level ``steps`` list (UMRS
    StepProgress.to_dict) with ``results`` None; reading only the old
    ``results.steps`` map left every step at ``○`` in watch (dry run
    2026-11-23). :func:`_execution_steps` reads both shapes."""
    raw = _raw_step_statuses(detail)
    return {name: _STEP_STATUS_ALIASES.get(status, status) for name, status in raw.items()}


def _raw_step_statuses(detail: dict[str, Any]) -> dict[str, str]:
    """Step name -> the record's status word, lowercased (``pending`` when
    the record has none)."""
    out: dict[str, str] = {}
    for step in _execution_steps(detail):
        name = str(step.get("id") or step.get("name") or "")
        if name:
            out[name] = str(step.get("status") or "pending").lower()
    return out


def _statuses_by_step_id(steps: list[Mapping[str, Any]], by_name: dict[str, str]) -> dict[str, str]:
    """Statuses keyed the way the graph keys a step (its ``id``, else its
    ``name``); the execution records name steps, a definition may add an id."""
    out = dict(by_name)
    for step in steps:
        sid, name = step.get("id"), step.get("name")
        if sid and str(sid) not in out and name and str(name) in by_name:
            out[str(sid)] = by_name[str(name)]
    return out


def _step_deps_list(raw: object) -> list[str]:
    """``depends_on`` as a list of names (a lone string, a list, or absent)."""
    if isinstance(raw, str):
        return [raw] if raw.strip() else []
    if isinstance(raw, (list, tuple)):
        return [str(d) for d in raw if str(d).strip()]
    return []


def _graph_steps(steps: list[Any]) -> list[Mapping[str, Any]]:
    """Step definitions with ``depends_on`` normalised to a list of names, so
    the graph draws levels from it whichever shape the describe sends."""
    return [
        {**step, "depends_on": _step_deps_list(step.get("depends_on"))}
        for step in steps
        if isinstance(step, dict)
    ]


def _deps_missing(steps: list[Any]) -> bool:
    """True when the describe carries no ``depends_on`` at all (servers
    before the 2026-11-23 describe fix): every step then draws at L0."""
    return len(steps) > 1 and not any(isinstance(s, dict) and "depends_on" in s for s in steps)


_DEPS_MISSING_NOTE = (
    "note: this server's describe sends no depends_on, so every step shows at L0; "
    "the order is in the bundle's workflow.json"
)


#: Error lines ``r4 workflow logs`` shows per step by default.
_LOG_TAIL_LINES = 40
_LOGS_NOTE = (
    "UMRS records each step's status and error (an exception's traceback when the "
    "step raised); it keeps no stdout. An in-process step's prints are in the server "
    "log (stand-alone stack: ./r4-local logs umrs)."
)


def _execution_steps(detail: dict[str, Any]) -> list[dict[str, Any]]:
    """The per-step records of an execution (``execution.steps``, UMRS
    StepProgress.to_dict); a ``results.steps`` map from older servers."""
    steps = detail.get("steps")
    if isinstance(steps, list):
        return [s for s in steps if isinstance(s, dict)]
    by_name = (detail.get("results") or {}).get("steps") or {}
    return [{"name": str(k), **v} for k, v in by_name.items() if isinstance(v, dict)]


def _tail(text: str, lines: int) -> list[str]:
    rows = text.rstrip("\n").splitlines()
    return rows[-lines:] if lines > 0 else rows


def _duration(step: dict[str, Any]) -> str:
    started, finished = step.get("started_at"), step.get("finished_at")
    if isinstance(started, (int, float)) and isinstance(finished, (int, float)):
        return f"  {max(0.0, finished - started):.1f}s"
    return ""


def _print_step_log(step: dict[str, Any], tail: int, view: Any = None) -> None:
    print(f"── {step.get('name', '?')}  {step.get('status', 'unknown')}{_duration(step)}")
    for note in _endpoint_log_notes(step, view):
        print(f"   {note}")
    error = step.get("error")
    for line in _tail(str(error), tail) if error else []:
        print(f"   {line}")


def _endpoint_log_notes(step: Mapping[str, Any], view: Any) -> list[str]:
    """What the step's endpoint did to it: a failure (NO ROUTE, GAVE UP,
    REFUSED) and the time it waited for the endpoint (slice 5c)."""
    from ._serving_status import endpoint_failure_note, waited_note

    notes = [endpoint_failure_note(view, str(step.get("name") or "")), waited_note(step)]
    return [note for note in notes if note]


def _pick_steps(steps: list[dict[str, Any]], name: str | None) -> list[dict[str, Any]] | None:
    """*steps* (all, or the one named); None after naming the steps there are."""
    if not name:
        return steps
    picked = [s for s in steps if s.get("name") == name]
    if not picked:
        known = ", ".join(str(s.get("name")) for s in steps) or "none recorded"
        print(f"Error: no step {name!r} in this execution (steps: {known})", file=sys.stderr)
        return None
    return picked


def _cmd_logs(wf: Any, args: Namespace) -> int:
    """Per-step status, timing and error tail of an execution, from the
    execution record (GET …/executions/<id>; tutorial 2026-11-23)."""
    from ..workflow_serving import serving_view

    detail = wf.get_execution_detail(args.execution_id)
    steps = _pick_steps(_execution_steps(detail), getattr(args, "step", None))
    if steps is None:
        return 1
    if args.as_json:
        payload = {
            "execution_id": detail.get("execution_id") or args.execution_id,
            "status": detail.get("status"),
            "error": detail.get("error"),
            "steps": steps,
        }
        print(json.dumps(payload, indent=2, default=str))
        return 0
    print(f"execution_id : {detail.get('execution_id') or args.execution_id}")
    print(f"status       : {detail.get('status', 'unknown')}")
    tail = int(getattr(args, "tail", _LOG_TAIL_LINES))
    view = serving_view(detail)
    for step in steps:
        _print_step_log(step, tail, view)
    if not getattr(args, "step", None):
        _print_run_error(detail, steps, tail)
    print(f"\n{_LOGS_NOTE}")
    return 0


def _cmd_errors(wf: Any, args: Namespace) -> int:
    """Read the native bounded error records for one execution."""
    data = wf.get_errors(args.execution_id, tail=args.tail)
    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
    else:
        _print_workflow_errors(data, args.execution_id)
    return 0


def _execution_query(args: Namespace) -> dict[str, Any]:
    """Only the execution-list inputs this command exposes, with no nulls."""
    params: dict[str, Any] = {"limit": args.limit}
    for name in ("status", "cursor", "fields"):
        value = getattr(args, name, None)
        if value is not None:
            params[name] = value
    if getattr(args, "summary", False):
        params["summary"] = True
    return params


def _cmd_executions(wf: Any, args: Namespace) -> int:
    """Read and render exactly one page from the existing execution-list route."""
    data = wf.list_executions(_execution_query(args))
    if args.as_json:
        print(json.dumps(data, indent=2, default=str))
        return 0
    if isinstance(data, Mapping) and isinstance(data.get("summary"), Mapping):
        _print_execution_summary(data["summary"])
        return 0
    _print_execution_page(data)
    return 0


def _print_execution_page(data: Any) -> None:
    """Render the server's rows without changing their values or fetching more."""
    rows = data.get("executions", []) if isinstance(data, Mapping) else []
    if not isinstance(rows, list) or not rows:
        print("No executions found.")
        return
    print(f"{'EXECUTION ID':<36} {'WORKFLOW':<28} {'STATUS':<12} TIMING")
    for row in rows:
        if isinstance(row, Mapping):
            _print_execution_row(row)
    next_cursor = data.get("next_cursor") if isinstance(data, Mapping) else None
    if next_cursor:
        print(f"next_cursor: {next_cursor}")


def _print_execution_row(row: Mapping[str, Any]) -> None:
    """Print identity, status, and whichever timing fields the page contains."""
    execution_id = _clean(row.get("execution_id") or "-")
    workflow = _clean(row.get("workflow_name") or "-")
    status = _clean(row.get("status") or "-")
    print(f"{execution_id:<36} {workflow:<28} {status:<12}")
    for field in ("submitted_at", "started_at", "finished_at"):
        if field in row and row[field] is not None:
            print(f"  {field}: {_clean(row[field])}")


def _print_execution_summary(summary: Mapping[str, Any]) -> None:
    """Render the aggregate response, whose execution list is intentionally empty."""
    print(f"total: {_clean(summary.get('total', 0))}")
    for field in ("by_status", "by_type"):
        counts = summary.get(field)
        if isinstance(counts, Mapping):
            for name, count in counts.items():
                print(f"{field}.{name}: {_clean(count)}")
    for field in ("oldest", "newest"):
        if summary.get(field) is not None:
            print(f"{field}: {_clean(summary[field])}")


def _print_workflow_errors(data: Mapping[str, Any], execution_id: str) -> None:
    """Render the execution, its steps, and the server's error records."""
    execution = data.get("execution")
    if not isinstance(execution, Mapping):
        execution = {}
    print(f"execution_id : {_clean(execution.get('execution_id') or execution_id)}")
    workflow = execution.get("workflow_name") or execution.get("workflow_id") or "-"
    print(f"workflow     : {_clean(workflow)}")
    print(f"status       : {_clean(execution.get('status') or 'unknown')}")
    if execution.get("error"):
        print(f"workflow error: {_clean(execution['error'])}")
    _print_error_steps(execution.get("steps"))
    _print_error_logs(data.get("error_logs"))


def _print_error_steps(steps: Any) -> None:
    if isinstance(steps, Mapping):
        steps = list(steps.values())
    if not isinstance(steps, list):
        return
    for step in steps:
        if not isinstance(step, Mapping):
            continue
        print(f"step         : {_clean(step.get('name') or '-')}")
        print(f"  status     : {_clean(step.get('status') or 'unknown')}")
        if step.get("error"):
            print(f"  error      : {_clean(step['error'])}")


def _print_error_logs(logs: Any) -> None:
    if not isinstance(logs, list):
        logs = []
    print(f"error logs   : {len(logs)}")
    if not logs:
        print("  none")
        return
    for entry in logs:
        if not isinstance(entry, Mapping):
            continue
        timestamp = _clean(entry.get("timestamp") or "-")
        level = _clean(entry.get("level") or "ERROR")
        source = _clean(entry.get("source") or "-")
        print(f"  [{timestamp}] {level} {source}")
        print(f"    {_clean(entry.get('message') or '')}")


def _print_run_error(detail: dict[str, Any], steps: list[dict[str, Any]], tail: int) -> None:
    """The run's own error when no listed step carries it (a refusal before
    any step ran, a deadline, a cancel)."""
    error = detail.get("error")
    if not error or any(s.get("error") == error for s in steps):
        return
    print("── run error")
    for line in _tail(str(error), tail):
        print(f"   {line}")


def _watch_exit_code(detail: dict) -> int:
    status = str(detail.get("status", "")).lower()
    return 0 if status in {"completed", "succeeded"} else 1


def _cmd_status(wf, args: Namespace) -> int:
    """Status header, the step DAG with serve badges, the serving table
    (slice 5c): one GET for the status and the record, one describe."""
    if getattr(args, "watch", False):
        return _cmd_watch(wf, args)
    from ..workflow_serving import serving_view

    result, detail = wf.status_with_detail(args.execution_id)
    chunks = batch.chunks_of(detail)
    if chunks:
        return _print_batch_status(result, detail, chunks, args)
    no_graph = bool(getattr(args, "no_graph", False)) and not args.as_json
    steps = [] if no_graph else _execution_step_defs(wf, detail)
    if args.as_json:
        print(json.dumps(_status_json(result, steps, detail), indent=2, default=str))
        return 0
    view = serving_view(detail)
    graph = _status_graph_lines(steps, detail, view, _terminal_width())
    lines = _status_header_lines(result)
    lines += ["", *graph] if graph else []
    lines += _serving_lines(view, dag_drawn=bool(graph))
    print("\n".join(lines))
    return 0


def _print_batch_status(
    result: object, detail: Mapping[str, Any], chunks: list[dict[str, Any]], args: Namespace
) -> int:
    """The status of a chunked selection's parent; the exit code is its own."""
    if args.as_json:
        shown = {**_status_json(result, [], detail), **_chunks_json(chunks)}
        print(json.dumps(shown, indent=2, default=str))
    else:
        _print_lines(_status_header_lines(result))
        _print_lines(_batch_lines(chunks, detail.get("durable_job_id"), args))
    return batch.exit_code(chunks, detail.get("status"))


def _status_json(result: object, steps: list[Any], detail: Mapping[str, Any]) -> dict[str, Any]:
    """``_status_to_dict`` (its keys unchanged) plus ``steps`` and
    ``serving`` (the server block as sent; None from an older server)."""
    return {
        **_status_to_dict(result),
        "steps": _status_json_steps(steps, detail),
        "serving": detail.get("serving"),
    }


def _status_header_lines(result: object) -> list[str]:
    """``execution_id``, ``status``, the pin and ``progress`` (the server's
    strings with control and bidi characters dropped)."""
    lines = [
        f"execution_id : {_clean(getattr(result, 'execution_id', '-'))}",
        f"status       : {_clean(getattr(result, 'status', '-'))}",
        *_result_pin_lines(result),
    ]
    progress = getattr(result, "progress", None)
    if progress is not None:
        lines.append(f"progress     : {progress * 100:.1f}%")
    return lines


def _cmd_cancel(wf, args: Namespace) -> int:
    """Say how far the cancel got (ADR-139 D-5), not that the run ended."""
    from ..cancel_state import cancel_sentence, cancel_state_of

    answer = wf.cancel(args.execution_id)
    if not answer:
        print(f"Failed to cancel {args.execution_id}", file=sys.stderr)
        return 1
    state = cancel_state_of(answer)
    run_status = getattr(answer, "status", None)
    if getattr(args, "as_json", False):
        shown = {"execution_id": args.execution_id, "status": run_status, "cancel_state": state}
        print(json.dumps(shown, indent=2, default=str))
        return 0
    print(f"{args.execution_id}: {cancel_sentence(state)}")
    if isinstance(run_status, str):
        print(f"  Status: {run_status}")
    return 0


def _cmd_lint(args: Namespace) -> int:
    """Lint a workflow draft JSON file (client-side, optionally merged with server)."""
    from ..workflow_lint import (
        format_diagnostics,
        lint_json_file,
        merge_client_server_diagnostics,
    )

    filepath = args.file
    use_server = getattr(args, "server", False)

    # 1. Client-side lint
    client_diag = lint_json_file(filepath)
    if use_server:
        # 2. Server-side lint — call UMRS lint endpoint if available
        try:
            from ..client import Client

            client = Client()
            server_diag = client.workflows.lint_file(filepath)
        except Exception:  # noqa: BLE001
            # Server lint not available — emit warning, proceed with client only
            print(
                "Warning: server-side lint unavailable, showing client diagnostics only.",
                file=sys.stderr,
            )
            server_diag = []
        merged = merge_client_server_diagnostics(client_diag, server_diag)
        output = format_diagnostics(merged)
    else:
        merged = client_diag
        output = format_diagnostics(client_diag)

    # JSON output mode
    if getattr(args, "as_json", False):
        print(json.dumps([d.to_dict() for d in merged], indent=2))
        return 0

    print(output)
    return 1 if any(d.severity == "error" for d in merged) else 0


def _cmd_vendor(args: Namespace) -> int:
    """Vendor packages locally, or remove files owned by the local manifest."""
    from ..workflow_vendor import VendorError, format_result, remove_packages, vendor_packages

    try:
        if args.remove:
            if args.packages:
                raise VendorError("Use either PACKAGE requirements or --remove, not both")
            result = remove_packages(args.directory, args.remove)
        else:
            result = vendor_packages(args.directory, args.packages, arch=args.arch)
    except (VendorError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    if args.as_json:
        print(json.dumps(result.as_dict(), indent=2, sort_keys=True))
    else:
        print(format_result(result))
    return 0


def _workflow_to_dict(w) -> dict:
    return {
        "workflow_id": getattr(w, "workflow_id", None),
        "name": getattr(w, "name", None),
        "description": getattr(w, "description", None),
        "parameters": getattr(w, "parameters", []),
        "tags": getattr(w, "tags", []),
        "version": _str_attr(w, "version"),
        "versions": list(getattr(w, "versions", None) or []),
        "source_sha256": _str_attr(w, "source_sha256"),
        **_ownership_fields(w),
    }


def _ownership_fields(w: object) -> dict[str, object]:
    """Who owns a catalog row and whether it is shared with the caller
    (2026-10-23): the tags show the label, these keep the raw fields."""
    return {
        "scope": getattr(w, "scope", "") or "",
        "owner": getattr(w, "owner", "") or "",
        "shared": getattr(w, "shared", False) is True,
        "access": list(getattr(w, "access", None) or []),
    }


def _print_manifest_integrity(output: Mapping[str, Any]) -> None:
    checksum = output.get("checksum") or {}
    algorithm = checksum.get("algorithm")
    if algorithm and checksum.get("value"):
        print(f"    {algorithm}: {checksum['value']}")
    if output.get("verification_state"):
        print(f"    verification state: {output['verification_state']}")


def _print_manifest_status(manifest: Mapping[str, Any]) -> None:
    """Show the authoritative run state and any failure or partial-output detail."""
    if manifest.get("status"):
        print(f"Status: {manifest['status']}")
    if manifest.get("error"):
        print(f"Error: {manifest['error']}")
    if manifest.get("partial"):
        print("Partial output: yes")


def _print_manifest_input(input_ref: Mapping[str, Any]) -> None:
    """Print one input reference, omitting fields the manifest does not know."""
    fields = [
        f"{name}={input_ref[name]}"
        for name in ("bucket", "key", "prefix", "parameter", "step")
        if input_ref.get(name) is not None
    ]
    print(f"Input: {' '.join(fields)}")


def _print_manifest_model(model: Mapping[str, Any]) -> None:
    """Print a model ID and its version when the manifest records one."""
    version = model.get("version")
    suffix = f" (version: {version})" if version is not None else ""
    print(f"Model: {model.get('id') or ''}{suffix}")


def _print_manifest_run_identity(manifest: Mapping[str, Any]) -> None:
    """Print project, script, and step-image identities when recorded."""
    if manifest.get("project_id") is not None:
        print(f"Project: {manifest['project_id']}")
    source = manifest.get("source") or {}
    for label, name in (
        ("Script", "name"),
        ("Script version", "version"),
        ("Script sha256", "sha256"),
    ):
        if source.get(name) is not None:
            print(f"{label}: {source[name]}")
    for step in manifest.get("steps") or []:
        if step.get("image") is not None:
            suffix = f" (step: {step['name']})" if step.get("name") is not None else ""
            print(f"Image: {step['image']}{suffix}")


def _print_manifest_output_identity(output: Mapping[str, Any]) -> None:
    """Print an output's role and immutable identity when recorded."""
    for name in ("role", "version", "etag"):
        if output.get(name) is not None:
            print(f"    {name}: {output[name]}")


def _print_manifest_outputs(manifest: Mapping[str, Any], *, include_name: bool = False) -> None:
    """Print native output locations and their available metadata."""
    for output in manifest.get("outputs", []):
        name = (output.get("name") or output.get("role")) if include_name else None
        label = f" ({name})" if name else ""
        print(f"  {output.get('bucket', '')}/{output.get('key', '')}{label}")
        _print_manifest_output_identity(output)
        if output.get("media_type"):
            print(f"    media type: {output['media_type']}")
        size = output.get("size_bytes", output.get("size"))
        if size is not None:
            print(f"    size: {size} bytes")
        _print_manifest_integrity(output)


def _print_manifest_identity_and_inputs(manifest: Mapping[str, Any]) -> None:
    """Print attempt, model, and input identity carried by the manifest."""
    for label, name in (("Job", "job_id"), ("Attempt", "attempt_id")):
        if manifest.get(name) is not None:
            print(f"{label}: {manifest[name]}")
    if manifest.get("attempt_no") is not None:
        print(f"Attempt number: {manifest['attempt_no']}")
    for model in manifest.get("models") or []:
        _print_manifest_model(model)
    for input_ref in manifest.get("inputs") or []:
        _print_manifest_input(input_ref)


def _cmd_manifest(wf, args: Namespace) -> int:
    """Native-file result manifest (GET /gw/workflows/executions/<id>/manifest)."""
    manifest = _whole_manifest(wf, args.execution_id)
    if getattr(args, "download", None):
        if _manifest_outputs_error(manifest):
            return 1
        downloaded = wf.download_result_outputs(
            args.execution_id, Path(args.download), manifest=manifest
        )
        if not getattr(args, "as_json", False):
            return 0
        manifest = {
            **manifest,
            "downloaded_files": [str(path) for path in downloaded],
        }
    if getattr(args, "as_json", False):
        print(json.dumps(manifest, indent=2, default=str))
        return 0
    print(f"Execution: {manifest.get('execution_id', args.execution_id)}")
    _print_manifest_run_identity(manifest)
    _print_manifest_identity_and_inputs(manifest)
    _print_manifest_status(manifest)
    _print_manifest_outputs(manifest)
    return 0


def _manifest_outputs_error(manifest: Mapping[str, Any]) -> str | None:
    """Reject malformed native output rows before the common client downloads."""
    outputs = manifest.get("outputs", [])
    if not isinstance(outputs, list):
        print("Error: malformed workflow result manifest: outputs must be a list", file=sys.stderr)
        return "outputs"
    for output in outputs:
        if not isinstance(output, Mapping):
            print(
                "Error: malformed workflow result manifest: output rows must be objects",
                file=sys.stderr,
            )
            return "output"
        for field in ("bucket", "key"):
            value = output.get(field)
            if not isinstance(value, str):
                print(
                    f"Error: malformed workflow result manifest: missing or non-string {field}",
                    file=sys.stderr,
                )
                return field
            if not value:
                print(
                    f"Error: malformed workflow result manifest: empty {field}",
                    file=sys.stderr,
                )
                return field
    return None


def _is_absent_result_manifest_error(exc: R4Error) -> bool:
    if isinstance(exc, APIError):
        return exc.status_code == 404
    return str(exc).startswith("Unknown gateway route:")


def _whole_manifest(wf: WorkflowClient, execution_id: str) -> dict[str, Any]:
    """The native manifest with the outputs of every page."""
    manifest = wf.get_result_manifest(execution_id)
    if not manifest.get("next_cursor"):
        return manifest
    return wf.complete_result_manifest(execution_id, manifest)


def _optional_result_manifest(wf: WorkflowClient, execution_id: str) -> dict[str, Any] | None:
    """Return the native manifest, or None when an older UMRS has no route."""
    try:
        manifest = wf.get_result_manifest(execution_id)
    except R4Error as exc:
        if not _is_absent_result_manifest_error(exc):
            raise
        return None
    if not manifest.get("next_cursor"):
        return manifest
    return wf.complete_result_manifest(execution_id, manifest)


def _cmd_results(wf, args: Namespace) -> int:
    """Per-step outputs of an execution (GET /gw/workflows/executions/<id>/results)."""
    result = wf.get_results(args.execution_id)
    chunks = batch.chunks_of(getattr(result, "outputs", None))
    if chunks:
        return _batch_results(wf, args, result, chunks)
    return _run_results(wf, args, result)


def _run_results(wf: Any, args: Namespace, result: Any) -> int:
    """The per-step outputs of one run."""
    execution_id, steps, artifacts = _results_view(result, args.execution_id)
    if args.as_json:
        result_manifest = _optional_result_manifest(wf, args.execution_id)
        payload = {
            "execution_id": execution_id,
            "status": getattr(result, "status", None),
            "workflow_name": _str_attr(result, "workflow_name"),
            "workflow_version": _str_attr(result, "workflow_version"),
            "source_sha256": _str_attr(result, "source_sha256"),
            "error": getattr(result, "error", None),
            "steps": steps,
            "artifacts": artifacts,
            "result_manifest": result_manifest,
        }
        if getattr(args, "download", None):
            downloaded = wf.download_result_outputs(
                execution_id, Path(args.download), manifest=payload["result_manifest"]
            )
            downloaded_paths = [str(path) for path in downloaded]
            payload["downloaded_files"] = downloaded_paths
            payload["native_downloads"] = downloaded_paths
            # The native manifest path has no separate legacy step downloads.
            payload.setdefault("downloads", [])
        print(json.dumps(payload, indent=2, default=str))
        return 0
    print(f"execution_id : {execution_id}")
    print(f"status       : {getattr(result, 'status', '-')}")
    _print_result_pin(result)
    if getattr(result, "error", None):
        print(f"error        : {result.error}")
    result_manifest = _optional_result_manifest(wf, args.execution_id)
    if result_manifest is not None:
        print("native outputs:")
        _print_manifest_outputs(result_manifest, include_name=True)
    for name, step in steps.items():
        _print_step_outputs(name, step if isinstance(step, dict) else {})
    if getattr(args, "download", None):
        return _download_results(wf, args, execution_id, result_manifest)
    _print_download_hint(execution_id, artifacts)
    return 0


def _batch_results(wf: Any, args: Namespace, result: object, chunks: list[dict[str, Any]]) -> int:
    """The chunks of a chunked selection's parent, which has no output of its
    own; ``--download`` fetches what every chunk produced."""
    downloaded: list[str] = []
    if getattr(args, "download", None):
        for chunk in chunks:
            paths = wf.download_result_outputs(str(chunk["execution_id"]), Path(args.download))
            downloaded += [str(path) for path in paths]
    if args.as_json:
        shown = {**_status_to_dict(result), **_chunks_json(chunks)}
        if getattr(args, "download", None):
            shown["downloaded_files"] = downloaded
        print(json.dumps(shown, indent=2, default=str))
        return batch.exit_code(chunks, getattr(result, "status", None))
    print(f"execution_id : {getattr(result, 'execution_id', None) or args.execution_id}")
    print(f"status       : {getattr(result, 'status', '-')}")
    _print_result_pin(result)
    _print_lines(_batch_lines(chunks, getattr(result, "durable_job_id", None), args))
    if getattr(args, "download", None):
        print(f"download     : {len(downloaded)} file(s) in {args.download}")
    else:
        print("outputs of one chunk: r4 workflow results RUN")
    return batch.exit_code(chunks, getattr(result, "status", None))


def _download_results(
    wf: Any,
    args: Namespace,
    execution_id: str,
    manifest: Mapping[str, Any] | None = None,
) -> int:
    """Download the execution's native manifest outputs when requested."""
    dest = getattr(args, "download", None)
    if not dest:
        return 0
    if manifest is None:
        wf.download_result_outputs(execution_id, Path(dest))
    else:
        wf.download_result_outputs(execution_id, Path(dest), manifest=manifest)
    return 0


def _results_view(result, fallback_id: str) -> tuple[str, dict, list]:
    """(execution id, per-step outputs, artifact refs) of a WorkflowResult."""
    execution_id = getattr(result, "execution_id", None) or fallback_id
    outputs = getattr(result, "outputs", None)
    steps = outputs.get("steps") if isinstance(outputs, dict) else None
    return execution_id, steps or {}, list(getattr(result, "artifacts", None) or [])


def _print_step_outputs(name: str, step: dict) -> None:
    keys = step.get("output_keys") or []
    # Cluster paths (slurm_job.workdir) stay out of the human summary.
    extra = {k: v for k, v in (step.get("extra") or {}).items() if k != "slurm_job"}
    print(f"\n[{name}] {len(keys)} output key(s)")
    for key in keys[:20]:
        print(f"  {key}")
    if len(keys) > 20:
        print(f"  ... {len(keys) - 20} more (use --json)")
    if extra:
        text = json.dumps(extra, default=str)
        print(f"  extra: {text[:400]}{'…' if len(text) > 400 else ''}")


def _cmd_outputs(wf: Any, args: Namespace) -> int:
    """Print the execution's server-built outputs manifest (ADR-115 D-4)."""
    manifest = wf.get_outputs(args.execution_id)
    if not isinstance(manifest, Mapping):
        print(
            "Error: malformed workflow outputs manifest: expected an object",
            file=sys.stderr,
        )
        return 1
    outputs = manifest.get("outputs", [])
    if not isinstance(outputs, list):
        print(
            "Error: malformed workflow outputs manifest: 'outputs' must be a list",
            file=sys.stderr,
        )
        return 1
    if any(not isinstance(output, Mapping) for output in outputs):
        print(
            "Error: malformed workflow outputs manifest: output rows must be objects",
            file=sys.stderr,
        )
        return 1
    playback_error = _playback_candidates_error(outputs)
    if playback_error is not None:
        print(
            f"Error: malformed workflow outputs manifest: {playback_error}",
            file=sys.stderr,
        )
        return 1
    if args.as_json:
        print(json.dumps(manifest, indent=2, default=str))
        return 0
    print(f"execution : {manifest.get('execution_id', args.execution_id)}")
    print(f"status    : {manifest.get('execution_status', '')}")
    print(f"source    : {manifest.get('outputs_source', '')}")
    if not outputs:
        print("No outputs.")
        return 0
    for output in outputs:
        _print_execution_output(output)
    return 0


def _playback_candidates_error(outputs: list[Any]) -> str | None:
    """Return a diagnostic for malformed nested playback candidates."""
    for output in outputs:
        candidates = output.get("playback_candidates", [])
        if not isinstance(candidates, list):
            return "'playback_candidates' must be a list"
        if any(not isinstance(candidate, Mapping) for candidate in candidates):
            return "playback candidates must be objects"
    return None


def _print_execution_output(output: Mapping[str, Any]) -> None:
    """Print one manifest row without reconstructing any storage location."""
    print(f"\n[{output.get('step', '')}] {output.get('key', '')}")
    print(f"  bucket    : {output.get('bucket', '')}")
    if "size" in output:
        print(f"  size      : {output['size']}")
    for field in sorted(set(output) - {"step", "bucket", "key", "size"}):
        print(f"  {field}: {json.dumps(output[field], sort_keys=True, default=str)}")
    for candidate in output.get("playback_candidates", []):
        bucket = candidate.get("bucket")
        key = candidate.get("key")
        if isinstance(bucket, str) and bucket and isinstance(key, str) and key:
            print(
                "  review: r4 media playable "
                f"--bucket {shlex.quote(bucket)} --key {shlex.quote(key)}"
            )


def _print_download_hint(execution_id: str, artifacts: list) -> None:
    if not artifacts:
        return
    bucket = str(artifacts[0]).split("/", 1)[0]
    print(f"\nfiles: {len(artifacts)} artifact(s) in {bucket}")
    print(f"  download all: r4 workflow results {execution_id} --download results/")


def _status_to_dict(s) -> dict:
    keys = (
        "execution_id",
        "workflow_id",
        "status",
        "started_at",
        "finished_at",
        "error",
        "progress",
        "accepted",
        "message",
        "source_path",
        # ADR-113: upload (version, warnings) and run pin (workflow_version).
        "version",
        "workflow_version",
        "source_sha256",
        "warnings",
    )
    return {k: getattr(s, k, None) for k in keys if hasattr(s, k)}
