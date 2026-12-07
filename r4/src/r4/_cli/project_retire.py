"""``r4 project retire`` and ``r4 project owned``: the owner's way to remove a
project from the platform (maintainer 2026-12-04).

    r4 project owned [--all] [--json]
    r4 project retire <project-id> [--yes] [--keep-local]

The server never deletes a project row: ``retire`` writes a tombstone (ADR-051).
A retired project stops granting membership, no longer counts against the
owner's active-project limit, and its id is never handed out again. Its data
(buckets, runs, knowledge) is not deleted. Only the owner or an admin may
retire; the server enforces that. There is no undo from the client, so the
command asks the caller to type the project id unless ``--yes`` is given.

``r4 project delete`` is a different act: it only forgets a project on this
machine.
"""

from __future__ import annotations

import json
import sys
from argparse import Namespace
from typing import Any

from ..errors import APIError, AuthenticationError, R4ConnectionError

_RETIRE_DESCRIPTION = """\
Remove a project you own from the platform. The project is retired, not
erased: it stops granting access to its members, it no longer counts against
your active-project limit, and its id cannot be registered again. Buckets,
runs and knowledge are kept. Stop the project's endpoints and loops first.
Only the owner or an admin may retire a project. There is no undo."""

_RETIRE_EXAMPLES = """\
examples:
  r4 project owned
  r4 project retire old-demo
  r4 project retire old-demo --yes --keep-local"""


class RetireError(Exception):
    """A retirement that did not happen, with the words to show for it."""


def add_retire_parsers(sub: Any) -> None:
    from argparse import RawDescriptionHelpFormatter

    owned = sub.add_parser(
        "owned",
        help="List the projects you own on the platform (server rows)",
        description=(
            "List the durable project rows you own on the platform this profile is "
            "connected to, with their status. An admin sees every row."
        ),
    )
    owned.add_argument("--all", "-a", action="store_true", help="Include retired projects")
    owned.add_argument("--json", "-j", action="store_true", dest="as_json", help="Output as JSON")

    retire = sub.add_parser(
        "retire",
        help="Remove a project you own from the platform (frees an active-project slot)",
        description=_RETIRE_DESCRIPTION,
        epilog=_RETIRE_EXAMPLES,
        formatter_class=RawDescriptionHelpFormatter,
    )
    retire.add_argument("project_id", help="Project ID")
    retire.add_argument("--yes", "-y", action="store_true", help="Do not ask for confirmation")
    retire.add_argument(
        "--keep-local",
        action="store_true",
        help="Keep the project in this machine's project list",
    )


def _gateway(client: Any) -> str:
    return str(getattr(getattr(client, "config", None), "gateway_url", "") or "").rstrip("/")


def _status_text(exc: APIError, project_id: str) -> str:
    if exc.status_code == 404:
        return f"no project '{project_id}' on the platform (see: r4 project owned)"
    if exc.status_code == 403:
        return f"only the owner or an admin may retire '{project_id}'"
    return f"the platform refused to retire '{project_id}': {exc.message}"


def error_text(exc: Exception, project_id: str, gateway: str) -> str:
    """Plain words for a failed platform call."""
    if isinstance(exc, AuthenticationError):
        return f"not signed in to {gateway} (or the token is not accepted): r4 auth login"
    if isinstance(exc, R4ConnectionError):
        return f"cannot reach the platform at {gateway}: {exc.message}"
    if isinstance(exc, APIError):
        return _status_text(exc, project_id)
    return f"retiring '{project_id}' failed: {exc}"


def owned_projects(client: Any, *, include_retired: bool = False) -> list[dict[str, Any]]:
    """The caller's server rows, active ones only unless asked otherwise."""
    try:
        reply = client.list_platform_projects(include_retired=include_retired)
    except Exception as exc:  # noqa: BLE001 - every failure gets its own words
        raise RetireError(error_text(exc, "", _gateway(client))) from exc
    rows = (reply or {}).get("projects") or []
    return [row for row in rows if isinstance(row, dict)]


def retire_project(client: Any, project_id: str) -> dict[str, Any]:
    """Retire ``project_id`` on the platform; :class:`RetireError` otherwise."""
    project_id = (project_id or "").strip()
    if not project_id:
        raise RetireError("a project id is required: r4 project retire <id>")
    try:
        reply = client.retire_platform_project(project_id)
    except Exception as exc:  # noqa: BLE001 - every failure gets its own words
        raise RetireError(error_text(exc, project_id, _gateway(client))) from exc
    return (reply or {}).get("project") or {}


def _confirmed(args: Namespace, stdin: Any = None) -> bool:
    """True with ``--yes`` or when the caller types the project id."""
    if getattr(args, "yes", False):
        return True
    stream = stdin or sys.stdin
    if not stream.isatty():
        raise RetireError(
            "retiring a project cannot be undone; pass --yes to confirm when not at a terminal"
        )
    print(
        f"Retiring '{args.project_id}' removes it from the platform for every member. "
        "Its data is kept, its id cannot be reused, and there is no undo."
    )
    print("Type the project id to confirm: ", end="", flush=True)
    return bool(stream.readline().strip() == args.project_id)


def _forget_locally(pm: Any, project_id: str, keep: bool) -> bool:
    if keep or pm is None or pm.get(project_id) is None:
        return False
    return bool(pm.delete(project_id))


def project_retire(args: Namespace, pm: Any, profile: str, reload_config: Any, _c: Any) -> None:
    """``r4 project retire <id>``."""
    from ..client import Client

    try:
        if not _confirmed(args):
            print("Not retired: the typed id did not match.", file=sys.stderr)
            sys.exit(1)
        row = retire_project(Client(), args.project_id)
    except RetireError as exc:
        print(f"✗ {exc}", file=sys.stderr)
        sys.exit(1)
    status = str(row.get("status") or "retired")
    print(f"✓ project {args.project_id} is {status} on the platform; its slot is free")
    if _forget_locally(pm, args.project_id, getattr(args, "keep_local", False)):
        reload_config(profile=profile)
        print("  Removed from this machine's project list too (--keep-local keeps it)")


def _owned_line(row: dict[str, Any]) -> str:
    name = f" ({row['name']})" if row.get("name") else ""
    owner = f"  owner: {row['owner_id']}" if row.get("owner_id") else ""
    return f"  {row.get('project_id', '?')}{name}  {row.get('status', '?')}{owner}"


def project_owned(args: Namespace, _pm: Any, _profile: str, _reload: Any, _c: Any) -> None:
    """``r4 project owned``."""
    from ..client import Client

    try:
        rows = owned_projects(Client(), include_retired=getattr(args, "all", False))
    except RetireError as exc:
        print(f"✗ {exc}", file=sys.stderr)
        sys.exit(1)
    if getattr(args, "as_json", False):
        print(json.dumps(rows, indent=2, default=str))
        return
    if not rows:
        print("You own no projects on the platform. Register one: r4 project register <id>")
        return
    active = sum(1 for row in rows if row.get("status") == "active")
    print(f"Your projects on the platform ({active} active; an admin sees every project):")
    for row in rows:
        print(_owned_line(row))
    print("Remove one you no longer need: r4 project retire <id>")
