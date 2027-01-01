"""``r4 project sources`` — the provider list kept by UMRS (ADR-135 D-6).

The server owns the list of exact provider hosts. These commands never write
it to the local project file, and they send an entry as typed so the server
remains the only place that validates and normalizes provider hosts.
"""

from __future__ import annotations

import json
import sys
from argparse import Namespace, RawDescriptionHelpFormatter
from typing import Any

from ..client import Client
from ..errors import APIError, AuthenticationError
from ._helpers import _die

_DESCRIPTION = """\
Read or change the exact provider hosts allowed for a project on the server.

  r4 project sources list [project]
  r4 project sources allow <host> [project] --confirm '<project> allow <host>'
  r4 project sources remove <host> [project]

Only the project owner or an admin may change the list. Allowing a host needs
the typed confirmation shown by the command; removing a host does not."""


def add_sources_parser(sub: Any) -> Any:
    """Register ``sources allow|list|remove`` on the project parser."""
    parser = sub.add_parser(
        "sources",
        help="Read or change the project's allowed provider hosts on the server",
        description=_DESCRIPTION,
        formatter_class=RawDescriptionHelpFormatter,
    )
    commands = parser.add_subparsers(dest="sources_command", required=True)
    for command, help_text in (
        ("allow", "Allow one provider host (typed confirmation required)"),
        ("remove", "Remove one provider host"),
    ):
        change = commands.add_parser(command, help=help_text)
        change.add_argument("host", help="Provider host; the server validates and stores it")
        change.add_argument("project_id", nargs="?", default=None, help="Project ID")
        if command == "allow":
            change.add_argument(
                "--confirm",
                default=None,
                help="Type exactly: <project> allow <host>",
            )
        change.add_argument("--json", "-j", action="store_true", help="Output as JSON")
    listing = commands.add_parser("list", help="List the server's allowed provider hosts")
    listing.add_argument("project_id", nargs="?", default=None, help="Project ID")
    listing.add_argument("--json", "-j", action="store_true", help="Output as JSON")
    return parser


def _project_id(args: Namespace, pm: Any) -> str:
    project_id = getattr(args, "project_id", None) or pm.get_current()
    if not project_id:
        _die(
            "No current project. Use r4 project switch <id>, or pass a project id.",
            error_id="project.sources.no_project",
        )
    return str(project_id)


def _read_confirmation(args: Namespace, token: str) -> str:
    confirmation = getattr(args, "confirm", None)
    if confirmation is not None:
        return str(confirmation)
    if not sys.stdin.isatty():
        _die(
            f"Confirmation required — type exactly: --confirm '{token}' "
            "(or type the same line at an interactive prompt).",
            error_id="project.sources.confirm_required",
        )
    return input(f"Type '{token}' to allow this provider: ")


def _require_confirmation(args: Namespace, project_id: str, host: str) -> None:
    token = f"{project_id} allow {host}"
    if _read_confirmation(args, token).strip() != token:
        _die(
            f"Confirmation did not match — type exactly: --confirm '{token}'",
            error_id="project.sources.confirm_mismatch",
        )


def _owner_refusal(project: dict[str, Any]) -> None:
    owner = str(project.get("owner_id") or "").strip()
    _die(
        "Only the project's owner or an admin may change the list. "
        f"Ask the project owner ({owner or 'unknown'}) to change it.",
        error_id="project.sources.forbidden",
    )


def _change_provider(
    client: Any,
    project: dict[str, Any],
    project_id: str,
    action: str,
    host: str,
) -> dict[str, Any]:
    try:
        result = client.change_project_provider(project_id, action, host)
        return result if isinstance(result, dict) else {}
    except (APIError, AuthenticationError) as exc:
        status_code = exc.details.get("status_code")
        if status_code == 403:
            _owner_refusal(project)
        if status_code == 400:
            _die(
                f"Could not change the allowed provider list: {exc}",
                error_id="project.sources.change_refused",
            )
        raise


def _print_list(project_id: str, project: dict[str, Any], as_json: bool) -> None:
    hosts = project.get("allowed_providers")
    if as_json:
        print(json.dumps({"project_id": project_id, "allowed_providers": hosts}))
        return
    if hosts is None:
        print(f"{project_id}: the allowed provider list could not be read; nothing is allowed.")
        return
    print(f"Allowed provider hosts for project '{project_id}':")
    for host in hosts:
        print(f"  {host}")


def _print_change(project_id: str, action: str, reply: dict[str, Any], as_json: bool) -> None:
    provider = reply.get("provider") or {}
    host = str(provider.get("host") or "")
    if as_json:
        print(json.dumps({"project_id": project_id, **provider}, default=str))
        return
    if not provider.get("changed"):
        message = "is already listed" if action == "allow_provider" else "was not listed"
        print(f"Provider host '{host}' {message} for project '{project_id}'.")
        return
    verb = "Allowed" if action == "allow_provider" else "Removed"
    print(f"{verb} provider host '{host}' for project '{project_id}'")


def project_sources(
    args: Namespace,
    pm: Any,
    _active_profile: Any = None,
    _reload_config: Any = None,
    _project_config: Any = None,
) -> None:
    """Read or change the current project's provider list on UMRS."""
    command = args.sources_command
    project_id = _project_id(args, pm)
    try:
        if command == "allow":
            _require_confirmation(args, project_id, str(args.host))
        client = Client(project_id=project_id)
        reply = client.get_platform_project(project_id)
        # Accept both the client row and the server's {"project": row} envelope.
        project: Any = reply.get("project", reply) if isinstance(reply, dict) else None
        if not isinstance(project, dict):
            _die(
                "The server did not return a project.",
                error_id="project.sources.invalid_response",
            )
        if command == "list":
            _print_list(project_id, project, getattr(args, "json", False))
            return
        action = "allow_provider" if command == "allow" else "remove_provider"
        host = str(args.host)
        reply = _change_provider(client, project, project_id, action, host)
        _print_change(project_id, action, reply, getattr(args, "json", False))
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 — named CLI failure
        _die(
            f"project sources {command} failed: {exc}",
            action=f"project.sources.{command}",
            error_id=f"project.sources.{command}.failed",
        )


__all__ = ["add_sources_parser", "project_sources"]
