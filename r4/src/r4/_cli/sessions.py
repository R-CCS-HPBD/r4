"""``r4 session`` command handler."""

from __future__ import annotations

import json as _json
import shutil
import sqlite3
import sys
from argparse import ArgumentParser, Namespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from . import session_bus_cli, session_pause
from .base import CommandHandler
from .registry import command

SESSION_KINDS = ("agent", "companion", "teamup")


@command
class SessionsCommand(CommandHandler):
    """``r4 session`` — inspect and manage local R4 sessions."""

    name = "sessions"
    help = "List, show, archive, and remove local R4 sessions"

    def register(self, subparsers) -> ArgumentParser:
        parser = subparsers.add_parser("session", help=self.help)
        parser.add_argument(
            "session_subcommand",
            nargs="?",
            default="list",
            choices=[
                "list",
                "show",
                "archive",
                "remove",
                "delete",
                "prune",
                "conclude",
                "pull",
                "reconcile",
                "fork",
                "start",
                "venue",
                "stop",
                "pause",
                "resume",
                "questions",
                "answer",
                "live",
                "send",
            ],
            metavar="subcommand",
            help="Subcommand (default: list)",
        )
        parser.add_argument("session_id", nargs="?", help="Session ID for show/archive/remove")
        # ADR-099 D-8: `r4 session answer <sid> <question_id> <text…>`.
        parser.add_argument(
            "answer_args",
            nargs="*",
            metavar="question_id text",
            help="answer: the question id, then the answer text; send: the message text",
        )
        parser.add_argument(
            "--kind",
            choices=["all", *SESSION_KINDS],
            default="all",
            help="Filter by session kind (default: all)",
        )
        parser.add_argument(
            "--subagents",
            action="store_true",
            help="List durable subagent child sessions instead of ordinary sessions",
        )
        parser.add_argument(
            "--parent-session-id",
            help="Filter --subagents to one immediate parent session",
        )
        parser.add_argument(
            "--subagent-status",
            help="Filter --subagents by exact stored child status",
        )
        parser.add_argument("--endpoint", help="Filter sessions by endpoint or instance ID")
        parser.add_argument("--project", help="Filter sessions by project ID")
        parser.add_argument(
            "--venue",
            help="Filter by venue csv: local, frontend, cluster:<name> (companion rows)",
        )
        parser.add_argument(
            "--state",
            help=(
                "Filter by state csv: ongoing, stopped, completed, error, archived "
                "(archived requires --include-archived)"
            ),
        )
        parser.add_argument(
            "--no-remote",
            action="store_true",
            help="Skip the server snapshot journal merge (local rows only)",
        )
        parser.add_argument(
            "--remote",
            action="store_true",
            help="Send to an exact durable remote session through the owner session bus",
        )
        parser.add_argument(
            "--sender-id",
            help="Sender durable session id (required with send --remote)",
        )
        parser.add_argument(
            "--sender-name",
            help="Sender display name (send --remote; defaults to --sender-id)",
        )
        parser.add_argument(
            "--include-archived", action="store_true", help="Include archived sessions"
        )
        parser.add_argument(
            "--include-empty",
            action="store_true",
            help=(
                "Include empty drafts: console starts with no message and nothing "
                "the user chose (hidden by default; `r4 session prune` removes old ones)"
            ),
        )
        parser.add_argument(
            "--limit", type=int, default=50, help="Maximum rows to list (default: 50, 0 for all)"
        )
        parser.add_argument(
            "--older-than-days", type=int, help="Target sessions older than this many days"
        )
        parser.add_argument("--yes", action="store_true", help="Confirm bulk remove operations")
        parser.add_argument(
            "--from-turn",
            help="Fork boundary (ADR-057 D-4): slice the copy at this turn id",
        )
        parser.add_argument(
            "--new-id",
            help="Explicit id for the fork row (default: generated)",
        )
        parser.add_argument(
            "--name",
            help="Explicit display name for the fork row",
        )
        # Frontend-venue runtime (wave 2026-09-21, ADR-046 A2): start/venue/stop.
        parser.add_argument(
            "--source",
            dest="venue_sources",
            help="Pushed source name(s), csv (start): the sandbox's provider(s)",
        )
        parser.add_argument(
            "--default-source",
            dest="venue_default_source",
            help="Default source for the sandbox (start; defaults to the first --source)",
        )
        parser.add_argument(
            "--web",
            dest="venue_web_policy",
            choices=["off", "none", "allowlist", "public"],
            help=(
                "The agent's web access in the sandbox (start; ADR-099): off, allowlist "
                "(with --web-domain) or public. Asked on a terminal when omitted"
            ),
        )
        parser.add_argument(
            "--web-domain",
            dest="venue_web_domains",
            action="append",
            metavar="DOMAIN[,DOMAIN]",
            help="Allowlist domain (start; repeatable, comma-separated; .a.org adds subdomains)",
        )
        parser.add_argument(
            "--json",
            dest="as_json",
            action="store_true",
            help="Emit JSON instead of a table",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        subcommand = getattr(args, "session_subcommand", "list")
        handler = _session_handlers().get(subcommand)
        if handler is None:
            print(f"Unknown session subcommand: {subcommand}", file=sys.stderr)
            return 2
        return handler(args)


def _session_handlers() -> dict[str, Any]:
    """Subcommand → handler (built lazily: handlers are defined below)."""
    return {
        "list": _handle_list,
        "show": _handle_show,
        "archive": _handle_archive,
        "remove": _handle_remove,
        "delete": _handle_remove,
        "prune": _handle_prune,
        "conclude": _handle_conclude,
        "pull": _handle_pull,
        "reconcile": _handle_reconcile,
        "fork": _handle_fork,
        "start": _handle_venue_start,
        "venue": _handle_venue_status,
        "stop": _handle_venue_stop,
        "pause": session_pause.handle_pause,
        "resume": session_pause.handle_resume,
        "questions": _handle_venue_questions,
        "answer": _handle_venue_answer,
        # ADR-114 D-7: the local session bus.
        "live": session_bus_cli.handle_live,
        "send": session_bus_cli.handle_send,
    }


def _handle_fork(args: Namespace) -> int:
    """Duplicate a session row (ADR-057 D-4 fork leg).

    Mirror rides the fork row's first live save, like every session (WP-04).
    Unknown --from-turn ids fail closed with the named turn error.
    A missing local row gets one journal pull before the same SQL fork retries.
    """
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session fork requires a session ID", file=sys.stderr)
        return 2
    as_json = bool(getattr(args, "as_json", False))
    from uuid import uuid4

    from ..companion.session_store import CompanionSessionStore, SessionExistsError

    new_id = getattr(args, "new_id", None) or f"sess-{uuid4().hex[:12]}"
    try:
        store = CompanionSessionStore()
        summary = _fork_with_journal(store, session_id, new_id, args, as_json=as_json)
    except KeyError as exc:
        if as_json:
            print(
                _json.dumps(
                    {
                        "session_id": session_id,
                        "ok": False,
                        "error": str(exc.args[0]),
                    },
                    indent=2,
                    default=str,
                )
            )
        else:
            print(f"fork.turn_not_found: {exc.args[0]}", file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error) as exc:
        return _fork_storage_failure(args, exc)
    except SessionExistsError as exc:
        print(f"{exc} (choose another --new-id)", file=sys.stderr)
        return 1
    if summary is None:
        return 1
    if as_json:
        print(_json.dumps(summary, indent=2, default=str))
        return 0
    name = summary["name"]
    msgs = summary["messages"]
    print(f"Forked {session_id} → {new_id} ({name}, {msgs} messages).")
    return 0


def _fork_storage_failure(args: Namespace, exc: OSError | sqlite3.Error) -> int:
    session_id = args.session_id
    message = f"fork failed: local storage error for {session_id}: {exc}"
    if getattr(args, "as_json", False):
        print(
            _json.dumps(
                {"session_id": session_id, "ok": False, "error": message},
                indent=2,
            )
        )
    else:
        print(message, file=sys.stderr)
    return 1


def _fork_with_journal(
    store: Any, session_id: str, new_id: str, args: Namespace, *, as_json: bool = False
) -> dict[str, Any] | None:
    """Run the local fork, retrying once after a missing-source journal pull."""
    fork_kwargs = {
        "new_name": getattr(args, "name", "") or "",
        "from_turn": getattr(args, "from_turn", "") or "",
    }
    summary: dict[str, Any] | None = store.fork(session_id, new_id, **fork_kwargs)
    if summary is not None:
        return summary
    if not _pull_for_fork(store, session_id, as_json=as_json):
        return None
    summary = store.fork(session_id, new_id, **fork_kwargs)
    if summary is None:
        if as_json:
            raise KeyError(f"session not found: {session_id}")
        print(f"session not found: {session_id}", file=sys.stderr)
    return summary


def _pull_for_fork(store: Any, session_id: str, *, as_json: bool = False) -> bool:
    """Materialize a missing fork source, reporting why it cannot be pulled."""
    from ..client import Client

    try:
        outcome = store.pull_session(Client(), session_id)
    except Exception as exc:  # noqa: BLE001 — profile optional
        error = f"fork failed: client profile unavailable: {exc}"
    else:
        if outcome in {"pulled", "already-local"}:
            return True
        if outcome == "subagent":
            error = f"fork failed: subagent session {session_id} is read-only; use inspect_subagent"
        elif outcome == "unavailable":
            error = (
                f"fork failed: snapshot journal unreachable "
                f"(session not found: {session_id} locally)"
            )
        else:
            error = f"session not found: {session_id}"
    if as_json:
        raise KeyError(error)
    print(error, file=sys.stderr)
    return False


def _handle_list(args: Namespace) -> int:
    if getattr(args, "subagents", False) or getattr(args, "parent_session_id", None):
        return _handle_subagent_list(args)
    error = _validate_filter_tokens(args)
    if error:
        print(error, file=sys.stderr)
        return 2
    rows = _collect_rows(args)
    if getattr(args, "as_json", False):
        print(_json.dumps(rows, indent=2, default=str))
        return 0
    if not rows:
        print("No sessions found.")
        return 0
    _print_rows(rows)
    return 0


def _handle_subagent_list(args: Namespace) -> int:
    """List durable child rows without entering the ordinary session inventory."""
    from ..companion.session_store import CompanionSessionStore

    parent_session_id = getattr(args, "parent_session_id", None)
    if parent_session_id and not getattr(args, "subagents", False):
        print("--parent-session-id requires --subagents", file=sys.stderr)
        return 2
    store = CompanionSessionStore()
    sessions = store.list_sessions(
        limit=getattr(args, "limit", 50),
        include_archived=getattr(args, "include_archived", False),
        include_empty=True,
        session_kind="subagent",
        parent_session_id=parent_session_id,
        subagent_status=getattr(args, "subagent_status", None),
    )
    rows = [_subagent_row(session) for session in sessions]
    if getattr(args, "as_json", False):
        print(_json.dumps(rows, indent=2, default=str))
    else:
        _print_subagent_rows(rows, parent_session_id)
    return 0


def _register_conclude_mirror(store: Any, client: Any) -> None:
    """Register the optional journal mirror without changing local fallback."""
    if client is None:
        return
    setter = getattr(store, "set_mirror_poster", None)
    if callable(setter):
        setter(client.post, client)


def _pull_for_conclude(store: Any, client: Any, session_id: str, as_json: bool) -> int | None:
    """Pull a remote-only row, reporting local storage failures consistently."""
    try:
        outcome = store.pull_session(client, session_id)
    except (OSError, sqlite3.Error) as exc:
        return _conclude_failure(
            session_id,
            as_json,
            f"local storage error for {session_id}: {exc}",
        )
    if outcome not in ("pulled", "already-local"):
        return _conclude_failure(session_id, as_json, _conclude_pull_error(outcome, session_id))
    return None


def _handle_conclude(args: Namespace) -> int:
    """Explicit completion (plan 2026-09-09): records state='completed'.

    Never inferred by the engine. Companion rows only for round 1; the
    completed state mirrors to the remote journal immediately. A remote-only
    row is pulled once before the same local state transition is applied.
    """
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session conclude requires a session ID", file=sys.stderr)
        return 2
    from ..client import Client
    from ..companion.session_store import CompanionSessionStore

    as_json = bool(getattr(args, "as_json", False))
    store = CompanionSessionStore()
    if store.get_session_record(session_id) is None:
        try:
            client = Client()
        except Exception as exc:
            return _conclude_failure(session_id, as_json, f"client profile unavailable: {exc}")
        pull_failure = _pull_for_conclude(store, client, session_id, as_json)
        if pull_failure is not None:
            return pull_failure
    else:
        try:
            client = Client()
        except Exception:
            # A local conclusion remains useful when mirror setup is offline.
            client = None
    _register_conclude_mirror(store, client)
    try:
        transitioned = store.set_state(session_id, "completed")
    except (OSError, ValueError, sqlite3.Error) as exc:
        return _conclude_failure(
            session_id,
            as_json,
            f"the local state transition to completed failed for {session_id}: {exc}",
        )
    if transitioned:
        if as_json:
            print(_json.dumps({"session_id": session_id, "concluded": True, "state": "completed"}))
        else:
            print(f"Concluded companion session {session_id} (state=completed).")
        return 0
    return _conclude_failure(
        session_id,
        as_json,
        f"the local state transition to completed failed for {session_id}",
    )


def _conclude_failure(session_id: str, as_json: bool, message: str) -> int:
    if as_json:
        print(_json.dumps({"session_id": session_id, "concluded": False, "state": None}))
    else:
        print(f"Conclude failed: {message}", file=sys.stderr)
    return 1


def _conclude_pull_error(outcome: str, session_id: str) -> str:
    messages = {
        "not-found": (
            f"no remote snapshot for {session_id} "
            "(absent in the journal, or owned by another user); "
            "a local row must be pulled before concluding"
        ),
        "subagent": (f"subagent session {session_id} is read-only; use inspect_subagent"),
        "unavailable": (
            f"snapshot journal unreachable for {session_id}; "
            "a local row must be pulled before concluding"
        ),
    }
    return messages.get(outcome, f"session pull returned {outcome!r} for {session_id}")


# ── frontend-venue runtime verbs (wave 2026-09-21, ADR-046 A2) ─────────────


def _venue_client_and_store() -> tuple[Any, Any]:
    from ..client import Client
    from ..companion.session_store import CompanionSessionStore

    return Client(), CompanionSessionStore()


def _venue_url(client, session_id: str, tail: str = "") -> str:
    from ..companion.session_store import journal_prefix

    return f"{journal_prefix(client)}/companion/sessions/{session_id}/venue{tail}"


def _venue_error(exc: Exception) -> str:
    code = str((getattr(exc, "details", None) or {}).get("code") or "")
    return f"{code}: {exc}" if code else str(exc)


def _print_venue_failure(operation: str, exc: Exception, *, as_json: bool) -> None:
    message = f"{operation} failed: {_venue_error(exc)}"
    if as_json:
        print(_json.dumps({"ok": False, "error": message}, indent=2))
    else:
        print(message, file=sys.stderr)


def _field(payload: dict[str, Any], key: str, default: str = "-") -> Any:
    return payload.get(key) or default


def _job_lines(payload: dict[str, Any]) -> list[str]:
    """The durable session job behind the row (ADR-046 A2 P10), when linked."""
    job = payload.get("job") or {}
    if not isinstance(job, dict) or not job.get("job_id"):
        return []
    attempt = job.get("attempt_status") or "-"
    detail = f"  ({job.get('attempt_detail')})" if job.get("attempt_detail") else ""
    return [
        f"job:      {job.get('job_id')}  status: {job.get('status')}  attempt: {attempt}{detail}"
    ]


def _venue_lines(payload: dict[str, Any]) -> list[str]:
    """Human rendering of one venue status payload."""
    lease = payload.get("lease") or {}
    runtime = payload.get("runtime") or {}
    sources = ", ".join(payload.get("source_names") or [])
    lines = [
        f"session:  {payload.get('session_id')}",
        f"venue:    {payload.get('venue')}  state: {payload.get('state')}",
    ]
    if payload.get("reason"):
        lines.append(f"reason:   {payload.get('reason')}")
    lines.extend(_job_lines(payload))
    lines.append(f"sources:  {sources or '-'}  (default: {_field(payload, 'default_source')})")
    lines.append(
        f"web:      {payload.get('web_policy')}  egress ip: {_field(payload, 'egress_ip')}"
    )
    lines.append(f"lease:    expires {_field(lease, 'expires_at')}  valid: {lease.get('is_valid')}")
    if runtime:
        lines.append(
            f"runtime:  phase={_field(runtime, 'phase')} turn_seq={runtime.get('turn_seq', 0)}"
        )
    return lines


def _print_venue(payload: dict[str, Any], *, as_json: bool) -> None:
    if as_json:
        print(_json.dumps(payload, indent=2, default=str))
        return
    for line in _venue_lines(payload):
        print(line)


def _csv_tokens(value: Any) -> list[str]:
    return [s.strip() for s in str(value or "").split(",") if s.strip()]


def _venue_start_session(client, store, session_id: str):
    """Load the session (pull-then-load for remote-only rows); None when absent."""
    session = store.load(session_id, client)
    if session is None and store.pull_session(client, session_id) == "pulled":
        session = store.load(session_id, client)
    return session


def _session_project(session: Any) -> str:
    return str((session.metadata.get("config") or {}).get("project_id") or "")


def _venue_start_body(args: Namespace, sources: list[str], session) -> dict[str, Any]:
    from ..companion.web_access import WebAccess

    access = WebAccess.from_metadata(session.metadata)
    return {
        "source_refs": sources,
        "default_source": getattr(args, "venue_default_source", None) or "",
        "web_policy": access.mode,
        "web_allow_domains": list(access.domains),
        "project": _session_project(session),
    }


def _venue_web_access(args: Namespace, client: Any, session_id: str, session: Any) -> Any:
    """The session's web access for this start (ADR-099 D-2); None after
    printing why there is none (exit 2)."""
    from ..companion.web_access import WebAccess, WebAccessError
    from .web_access_prompt import remote_web_access

    try:
        return remote_web_access(
            flag=getattr(args, "venue_web_policy", None),
            domains=getattr(args, "venue_web_domains", None) or [],
            client=client,
            project=_session_project(session),
            preview_url=_venue_url(client, session_id, "/policy"),
            # RS-1 fix W2: a restart keeps the session's own choice unless
            # --web or R4_WEB_ACCESS says otherwise; the question preselects it.
            current=WebAccess.from_metadata(session.metadata),
        )
    except WebAccessError as exc:
        print(f"start failed: {exc}", file=sys.stderr)
        return None


def _mark_frontend(session: Any, access: Any) -> None:
    """Pin the session to the frontend venue with its web choice; the worker
    restores both from the mirrored copy (its local guard reads the choice)."""
    session.metadata["venue"] = "frontend"
    session.metadata["web_access"] = access.to_metadata()


def _venue_start_target(client: Any, store: Any, session_id: str) -> Any:
    """The session to start, or None after printing why it is missing."""
    session = _venue_start_session(client, store, session_id)
    if session is None:
        print(
            f"start failed: session {session_id} not found locally or in the journal",
            file=sys.stderr,
        )
    return session


def _handle_venue_start(args: Namespace) -> int:
    """``r4 session start <id> --source NAME[,NAME]`` → provision the sandbox."""
    session_id = getattr(args, "session_id", None)
    sources = _csv_tokens(getattr(args, "venue_sources", None))
    if not session_id or not sources:
        print("session start requires a session ID and --source NAME[,NAME]", file=sys.stderr)
        return 2
    try:
        client, store = _venue_client_and_store()
    except Exception as exc:  # noqa: BLE001 — profile optional
        print(f"start failed: client profile unavailable: {exc}", file=sys.stderr)
        return 1
    session = _venue_start_target(client, store, session_id)
    if session is None:
        return 1
    access = _venue_web_access(args, client, session_id, session)
    if access is None:
        return 2
    try:
        _mark_frontend(session, access)
        store.save(session)
        # A copy older than the journal (a remote turn never adopted here): the
        # journal wins, and the restarted worker restores that copy anyway.
        adopted = store.adopt_newer_journal(session, client)
        if adopted is not None:
            session = adopted
            _mark_frontend(session, access)
            store.save(session)
    except (OSError, sqlite3.Error) as exc:
        return _start_storage_failure(args, exc)
    sync = store.sync_status()
    if sync.get("mode") == "degraded":
        print(f"start failed: mirror degraded: {sync.get('error')}", file=sys.stderr)
        return 1
    body = _venue_start_body(args, sources, session)
    _push_agent_settings(client, session)
    return _post_venue_start(args, client, session_id, body)


def _start_storage_failure(args: Namespace, exc: OSError | sqlite3.Error) -> int:
    message = f"start failed: local storage error for {args.session_id}: {exc}"
    if getattr(args, "as_json", False):
        print(_json.dumps({"ok": False, "error": message}, indent=2))
    else:
        print(message, file=sys.stderr)
    return 1


def _post_venue_start(args: Namespace, client: Any, session_id: str, body: dict[str, Any]) -> int:
    try:
        payload = client.post(_venue_url(client, session_id, "/start"), json=body, timeout=240)
    except Exception as exc:  # noqa: BLE001 — typed code on the error when present
        print(f"start failed: {_venue_error(exc)}", file=sys.stderr)
        return 1
    _report_started(payload, session_id, as_json=bool(args.as_json))
    return 0


def _push_agent_settings(client: Any, session: Any) -> None:
    """The worker runs with the user's local settings (ADR-099 D-8); a failed
    push is named, never fatal (the worker applies the same rule's defaults)."""
    from ..companion.agent_settings import configured_ask_user_mode, effective_agent_settings
    from ..venue_settings import try_push_venue_agent_settings

    settings = effective_agent_settings(
        session, ask_user_mode=configured_ask_user_mode(getattr(client, "config", None))
    )
    reason = try_push_venue_agent_settings(client, str(session.session_id), settings)
    if reason:
        print(f"warning: agent settings not sent to the remote session: {reason}", file=sys.stderr)


def _report_started(payload: Any, session_id: str, *, as_json: bool) -> None:
    payload = payload if isinstance(payload, dict) else {}
    _print_venue(payload, as_json=as_json)
    if payload.get("state") == "provisioning" and not as_json:
        print(f"provisioning on the server — poll with `r4 session venue {session_id}`")


def _refuse_subagent_cli_session(store: Any, session_id: str) -> None:
    """Legacy venue rails have no S5 child transport; test doubles may omit the store."""
    refusal = getattr(store, "refuse_subagent_session", None)
    if callable(refusal):
        refusal(session_id)


def _handle_venue_status(args: Namespace) -> int:
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session venue requires a session ID", file=sys.stderr)
        return 2
    try:
        client, store = _venue_client_and_store()
        _refuse_subagent_cli_session(store, session_id)
        payload = client.get(_venue_url(client, session_id), timeout=15)
    except Exception as exc:  # noqa: BLE001
        print(f"venue status failed: {_venue_error(exc)}", file=sys.stderr)
        return 1
    _print_venue(payload if isinstance(payload, dict) else {}, as_json=bool(args.as_json))
    return 0


def _handle_venue_stop(args: Namespace) -> int:
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session stop requires a session ID", file=sys.stderr)
        return 2
    try:
        client, store = _venue_client_and_store()
        try:
            _refuse_subagent_cli_session(store, session_id)
        except ValueError as exc:  # preserve the subagent refusal's human diagnostic
            print(f"stop failed: {_venue_error(exc)}", file=sys.stderr)
            return 1
        payload = client.post(_venue_url(client, session_id, "/stop"), json={}, timeout=120)
    except Exception as exc:  # noqa: BLE001
        _print_venue_failure("stop", exc, as_json=bool(getattr(args, "as_json", False)))
        return 1
    _print_venue(payload if isinstance(payload, dict) else {}, as_json=bool(args.as_json))
    return 0


def _questions_url(client: Any, session_id: str, tail: str = "") -> str:
    from ..companion.session_store import journal_prefix

    return f"{journal_prefix(client)}/companion/sessions/{session_id}/questions{tail}"


def _question_lines(rows: list[Any]) -> list[str]:
    lines: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        lines.append(f"{row.get('question_id')}  ({row.get('created_at') or '-'})")
        lines.append(f"  {row.get('question')}")
        options = row.get("options") or []
        if options:
            lines.append("  options: " + " | ".join(str(o) for o in options))
    return lines or ["no pending questions"]


def _handle_venue_questions(args: Namespace) -> int:
    """``r4 session questions <sid>``: the remote worker's pending questions."""
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session questions requires a session ID", file=sys.stderr)
        return 2
    try:
        client, store = _venue_client_and_store()
        _refuse_subagent_cli_session(store, session_id)
        payload = client.get(
            _questions_url(client, session_id), params={"status": "pending"}, timeout=15
        )
    except Exception as exc:  # noqa: BLE001
        print(f"questions failed: {_venue_error(exc)}", file=sys.stderr)
        return 1
    rows = payload.get("questions", []) if isinstance(payload, dict) else []
    if args.as_json:
        print(_json.dumps({"questions": rows}, indent=2, default=str))
    else:
        print("\n".join(_question_lines(rows)))
    return 0


def _handle_venue_answer(args: Namespace) -> int:
    """``r4 session answer <sid> <question_id> <text…>``: answer from any client."""
    session_id = getattr(args, "session_id", None)
    rest = list(getattr(args, "answer_args", None) or [])
    text = " ".join(rest[1:]).strip()
    if not session_id or not rest or not text:
        print("usage: r4 session answer <session_id> <question_id> <text>", file=sys.stderr)
        return 2
    try:
        client, store = _venue_client_and_store()
        try:
            _refuse_subagent_cli_session(store, session_id)
        except ValueError as exc:  # preserve the subagent refusal's human diagnostic
            print(f"answer failed: {_venue_error(exc)}", file=sys.stderr)
            return 1
        payload = client.post(
            _questions_url(client, session_id, f"/{rest[0]}/answer"),
            json={"answer": text},
            timeout=15,
        )
    except Exception as exc:  # noqa: BLE001 — typed code (question_closed) on the error
        _print_venue_failure("answer", exc, as_json=bool(getattr(args, "as_json", False)))
        return 1
    question = payload.get("question") if isinstance(payload, dict) else None
    if args.as_json:
        print(_json.dumps({"question": question}, indent=2, default=str))
    else:
        print(f"answered {rest[0]}; the remote session continues")
    return 0


def _pull_session_with_storage_errors(client: Any, session_id: str, as_json: bool) -> int:
    from ..companion.session_store import CompanionSessionStore

    try:
        outcome = CompanionSessionStore().pull_session(client, session_id)
    except (OSError, sqlite3.Error) as exc:
        print(f"pull failed: local storage error for {session_id}: {exc}", file=sys.stderr)
        return 1
    if as_json:
        ok = outcome in {"pulled", "already-local"}
        print(_json.dumps({"session_id": session_id, "outcome": outcome, "ok": ok}))
        return 0 if ok else 1
    if outcome == "pulled":
        print(f"Pulled session {session_id} from the server journal.")
        return 0
    if outcome == "already-local":
        print(f"Session {session_id} already local (no pull performed).")
        return 0
    if outcome == "not-found":
        print(
            f"Not found remotely: {session_id} (absent in the journal, or owned by another user).",
            file=sys.stderr,
        )
        return 1
    if outcome == "subagent":
        print(f"subagent session {session_id} is read-only; use inspect_subagent", file=sys.stderr)
        return 1
    print(f"pull failed: snapshot journal unreachable for {session_id}", file=sys.stderr)
    return 1


def _handle_pull(args: Namespace) -> int:
    """Pull a remote-only session into the local store (plan P5.

    Local rows always win — never overwrites an existing local row.
    Outcomes map one-to-one on store.pull_session's vocabulary.
    """
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session pull requires a session ID", file=sys.stderr)
        return 2
    from ..client import Client

    try:
        client = Client()
    except Exception as exc:  # noqa: BLE001 — profile optional
        print(f"pull failed: client profile unavailable: {exc}", file=sys.stderr)
        return 1
    return _pull_session_with_storage_errors(client, session_id, getattr(args, "as_json", False))


def _reconcile_storage_failure(args: Namespace, exc: OSError | sqlite3.Error) -> int:
    message = f"reconcile failed: local storage error: {exc}"
    if getattr(args, "as_json", False):
        print(_json.dumps({"reconciled": False, "error": message}, indent=2))
    else:
        print(message, file=sys.stderr)
    return 1


def _print_reconcile_result(counters: dict[str, int], *, as_json: bool) -> None:
    if as_json:
        print(_json.dumps(counters, indent=2))
    else:
        print(
            "reconcile: " + ", ".join(f"{key}={value}" for key, value in counters.items() if value)
            if any(counters.values())
            else "reconcile: no drift (counters all zero)"
        )
    if counters.get("conflicts"):
        print(
            "note: "
            f"{counters['conflicts']} conflict(s) recorded on row metadata "
            "(_mirror_conflicts) — winners per revision, loser retained by upload/adopt",
            file=sys.stderr,
        )


def _handle_reconcile(args: Namespace) -> int:
    """Full read-model pass against the journal (WP-04 follow-on).

    Last-writer-wins with 3-way _mirror_marker base; conflicts are
    recorded on the row metadata (never silent). None from the store
    means the journal is unreachable.
    """
    from ..client import Client
    from ..companion.session_store import CompanionSessionStore

    try:
        client = Client()
    except Exception as exc:  # noqa: BLE001 — profile optional
        print(f"reconcile failed: client profile unavailable: {exc}", file=sys.stderr)
        return 1
    try:
        counters = CompanionSessionStore().reconcile(client)
    except (OSError, sqlite3.Error) as exc:
        return _reconcile_storage_failure(args, exc)
    if counters is None:
        message = "reconcile failed: snapshot journal unreachable"
        if getattr(args, "as_json", False):
            print(_json.dumps({"reconciled": False, "error": message}, indent=2))
        else:
            print(message, file=sys.stderr)
        return 1
    _print_reconcile_result(counters, as_json=getattr(args, "as_json", False))
    return 0 if counters.get("failed", 0) == 0 else 1


def _validate_filter_tokens(args: Namespace) -> str | None:
    from ..companion.session_store import validate_venue

    venue_tokens = _csv(getattr(args, "venue", None))
    for token in venue_tokens:
        try:
            validate_venue(token)
        except ValueError as exc:
            return str(exc)
    state_tokens = _csv(getattr(args, "state", None))
    allowed = {"ongoing", "stopped", "completed", "error", "archived"}
    bad = [token for token in state_tokens if token not in allowed]
    if bad:
        return f"invalid state filter: {bad} (allowed: {sorted(allowed)})"
    if "archived" in state_tokens and not getattr(args, "include_archived", False):
        return "state=archived requires --include-archived"
    return None


def _csv(value: str | None) -> list[str]:
    return [part.strip() for part in (value or "").split(",") if part.strip()]


def _handle_show(args: Namespace) -> int:
    session_id = getattr(args, "session_id", None)
    if not session_id:
        print("session show requires a session ID", file=sys.stderr)
        return 2
    record = _explicit_action_record(session_id, getattr(args, "kind", "all"))
    if record is None:
        print(f"Session not found: {session_id}", file=sys.stderr)
        return 1
    if getattr(args, "as_json", False):
        print(_json.dumps(record, indent=2, default=str))
        return 0
    _print_record(record)
    return 0


def _handle_archive(args: Namespace) -> int:
    as_json = bool(getattr(args, "as_json", False))
    targets, error = _action_targets(args, include_archived=False, protect_named=False)
    if error:
        print(error, file=sys.stderr)
        if as_json:
            print(_json.dumps({"results": []}, indent=2))
        return 2
    archived = 0
    results: list[dict[str, Any]] = []
    for target in targets:
        did_archive = bool(_archive_session(target["kind"], target["id"]))
        results.append({"kind": target["kind"], "id": target["id"], "archived": did_archive})
        if did_archive:
            archived += 1
            if not as_json:
                print(f"Archived {target['kind']} session {target['id']}")
    if as_json:
        print(_json.dumps({"results": results}, indent=2))
    elif not targets:
        print("No matching sessions to archive.")
    return 0 if archived == len(targets) else 1


def _handle_remove(args: Namespace) -> int:
    as_json = bool(getattr(args, "as_json", False))
    targets, error = _action_targets(args, include_archived=True, protect_named=True)
    if error:
        print(error, file=sys.stderr)
        _print_remove_results([], as_json=as_json)
        return 2
    if not targets:
        _print_remove_empty(as_json=as_json)
        return 0
    if len(targets) > 1 and not getattr(args, "yes", False):
        print("Bulk remove requires --yes.", file=sys.stderr)
        return 2
    removed = 0
    results: list[dict[str, Any]] = []
    for target in targets:
        result = _remove_target(target, as_json=as_json)
        results.append(result)
        removed += int(result["removed"])
    _print_remove_results(results, as_json=as_json)
    return 0 if removed == len(targets) else 1


def _remove_target(target: dict[str, Any], *, as_json: bool) -> dict[str, Any]:
    did_remove = bool(_remove_session(target["kind"], target["id"]))
    if did_remove and not as_json:
        print(f"Removed {target['kind']} session {target['id']}")
    return {"kind": target["kind"], "id": target["id"], "removed": did_remove}


def _print_remove_results(results: list[dict[str, Any]], *, as_json: bool) -> None:
    if as_json:
        print(_json.dumps({"results": results}, indent=2))


def _print_remove_empty(*, as_json: bool) -> None:
    if as_json:
        _print_remove_results([], as_json=True)
    else:
        print("No matching sessions to remove.")


PRUNE_DEFAULT_DAYS = 7
#: Shortest age prune accepts: a younger draft may belong to a console that
#: is open right now and has not sent its first message yet.
PRUNE_MIN_DAYS = 1


def _handle_prune(args: Namespace) -> int:
    """Remove empty companion drafts older than N days (default 7, at least 1).

    A draft is a console start that never got a message, a rename, a pin, a
    project binding, a state or a session setting (``is_empty_draft``). A
    draft whose console is live on the local session bus is skipped: its
    pin, rename and conclude need the row. Listing first; removal needs
    ``--yes``, as every bulk remove does.
    """
    as_json = bool(getattr(args, "as_json", False))
    days = getattr(args, "older_than_days", None)
    days = PRUNE_DEFAULT_DAYS if days is None else days
    if days < PRUNE_MIN_DAYS:
        print(f"--older-than-days must be at least {PRUNE_MIN_DAYS} for prune.", file=sys.stderr)
        _print_prune_results([], as_json=as_json)
        return 2
    errors: list[dict[str, Any]] = []
    targets = _select_prune_targets(args, days, errors if as_json else None)
    if not getattr(args, "yes", False):
        return _prune_dry_run(targets, days, errors, as_json=as_json)
    return _prune_sessions(targets, days, errors, as_json=as_json)


def _select_prune_targets(
    args: Namespace, days: int, errors: list[dict[str, Any]] | None
) -> list[dict[str, Any]]:
    merge_remote = not getattr(args, "no_remote", False)
    if errors is None or not merge_remote:
        return _prune_targets(days, merge_remote=merge_remote)
    return _prune_targets(days, merge_remote=merge_remote, errors=errors)


def _prune_dry_run(
    targets: list[dict[str, Any]],
    days: int,
    errors: list[dict[str, Any]],
    *,
    as_json: bool,
) -> int:
    if as_json:
        results = errors + [_prune_dry_run_result(target) for target in targets]
        _print_prune_results(results, as_json=True)
    else:
        print(
            f"{len(targets)} empty session(s) older than {days} day(s); "
            "rerun with --yes to remove them."
        )
    return 2 if errors else 0


def _prune_sessions(
    targets: list[dict[str, Any]],
    days: int,
    errors: list[dict[str, Any]],
    *,
    as_json: bool,
) -> int:
    results = list(errors)
    removed = 0
    for target in targets:
        result = _prune_target(target)
        results.append(result)
        removed += int(result["deleted"])
    if as_json:
        _print_prune_results(results, as_json=True)
    else:
        print(f"Removed {removed} empty session(s) older than {days} day(s).")
    if errors:
        return 2
    return 0 if removed == len(targets) else 1


def _prune_target(target: dict[str, Any]) -> dict[str, Any]:
    deleted = bool(_remove_session("companion", target["id"]))
    return {"kind": target["kind"], "id": target["id"], "deleted": deleted}


def _prune_dry_run_result(target: dict[str, Any]) -> dict[str, Any]:
    return {
        "kind": target["kind"],
        "id": target["id"],
        "deleted": False,
        "dry_run": True,
    }


def _print_prune_results(results: list[dict[str, Any]], *, as_json: bool) -> None:
    if as_json:
        print(_json.dumps({"results": results}, indent=2))


def _prune_targets(
    days: int,
    *,
    merge_remote: bool = True,
    errors: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Empty drafts older than ``days`` whose console is not live right now."""
    live = _live_bus_ids()
    rows = _companion_rows()
    if merge_remote:
        rows = _merge_remote_companion(rows)
    targets: list[dict[str, Any]] = []
    for row in rows:
        if row["id"] in live or not _older_than(row["updated_at"], days):
            continue
        if errors is None:
            materialized = _materialize_prune_row(row)
        else:
            materialized = _materialize_prune_row(row, errors=errors)
        if materialized is None:
            continue
        row = materialized
        if _is_prune_candidate(row, days):
            targets.append(row)
    return targets


def _is_prune_candidate(row: dict[str, Any], days: int) -> bool:
    """The detail-backed draft decision plus prune's retention protections."""
    return (
        bool(row.get("empty_draft"))
        and not row.get("pinned")
        and not row.get("named")
        and not row.get("archived_at")
        and row.get("state") != "archived"
        and _older_than(row["updated_at"], days)
    )


def _materialize_prune_row(
    row: dict[str, Any], *, errors: list[dict[str, Any]] | None = None
) -> dict[str, Any] | None:
    """Pull a remote candidate, then use the store's full draft decision."""
    if errors is None:
        try:
            return _materialize_remote_row(row)
        except _SessionMaterializationError:
            return None
    try:
        materialized = _materialize_remote_row(row, fail_on_missing=True)
    except _SessionMaterializationError as exc:
        _record_prune_materialization_error(row, str(exc), errors)
        return None
    except (OSError, sqlite3.Error) as exc:
        message = f"local storage error for {row['id']}: {exc}"
        _record_prune_materialization_error(row, message, errors)
        return None
    if materialized is None and row.get("sync") == "remote-only":
        message = (
            f"Session {row['id']} could not be materialized from the remote journal; "
            "no local changes were made"
        )
        _record_prune_materialization_error(row, message, errors)
    return materialized


def _record_prune_materialization_error(
    row: dict[str, Any], message: str, errors: list[dict[str, Any]]
) -> None:
    errors.append(
        {
            "kind": row["kind"],
            "id": row["id"],
            "deleted": False,
            "error": message,
        }
    )
    print(message, file=sys.stderr)


def _materialize_remote_row(
    row: dict[str, Any], *, fail_on_missing: bool = False
) -> dict[str, Any] | None:
    """Materialize a remote-only row and retain its local lifecycle flags."""
    if row.get("sync") != "remote-only":
        return row
    if _explicit_action_record(row["id"], "companion", fail_on_missing=fail_on_missing) is None:
        return None
    from ..companion.session import CompanionSessionStore

    record = CompanionSessionStore().get_session_record(row["id"])
    if record is None:
        if fail_on_missing:
            raise _SessionMaterializationError(
                f"Session {row['id']} was pulled but failed to materialize a local session record; "
                "retry the pull and check the local session store"
            )
        return None
    return {
        **row,
        "updated_at": record.get("updated_at", row["updated_at"]),
        "archived_at": record.get("archived_at", row.get("archived_at", "")),
        "empty_draft": bool(record.get("empty_draft")),
        "pinned": bool(record.get("pinned")),
        "named": bool(record.get("named")),
    }


def _live_bus_ids() -> set[str]:
    """Ids of the consoles on the local session bus (empty when unreadable)."""
    from r4.companion.session_bus import SessionBus, SessionBusError

    try:
        return {entry.session_id for entry in SessionBus().live_sessions()}
    except (SessionBusError, OSError):
        return set()


def _action_targets(
    args: Namespace, *, include_archived: bool, protect_named: bool
) -> tuple[list[dict[str, Any]], str | None]:
    """Rows one archive/remove acts on: the named id, else every row older
    than --older-than-days except those the user kept (hunt 14, 2026-11-23:
    pinned rows, and for remove the rows the user named; the retention
    sweep exempts pinned rows the same way). An explicit id acts on any row.
    """
    session_id = getattr(args, "session_id", None)
    older_than_days = getattr(args, "older_than_days", None)
    if session_id:
        return _explicit_action_targets(session_id, getattr(args, "kind", "all"))
    if older_than_days is None:
        return [], "session archive/remove requires a session ID or --older-than-days"
    try:
        rows = _collect_rows(
            args,
            include_archived=include_archived,
            apply_limit=False,
            merge_remote=not getattr(args, "no_remote", False),
            materialize_remote=True,
        )
    except _SessionMaterializationError as exc:
        return [], str(exc)
    aged = [row for row in rows if _older_than(row.get("updated_at", ""), older_than_days)]
    targets = [row for row in aged if not _kept_by_user(row, protect_named=protect_named)]
    if len(targets) < len(aged):
        print(
            f"Skipped {len(aged) - len(targets)} pinned or named session(s); "
            "name one by id to act on it.",
            file=sys.stderr,
        )
    return targets, None


class _SessionMaterializationError(RuntimeError):
    """An explicit remote pull cannot provide a local row for a lifecycle action."""


def _materialize_action_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Materialize before filtering; an unavailable pull aborts the bulk action."""
    materialized: list[dict[str, Any]] = []
    for row in rows:
        record = _materialize_remote_row(row, fail_on_missing=True)
        if record is not None:
            materialized.append(record)
    return materialized


def _raise_for_unavailable_pull(outcome: str, session_id: str, *, fail_on_missing: bool) -> None:
    """Fail an explicit lifecycle action when the remote journal is unavailable."""
    if outcome == "unavailable" and fail_on_missing:
        raise _SessionMaterializationError(
            f"Session {session_id} could not be pulled because the remote journal is unavailable; "
            "no local changes were made"
        )


def _explicit_action_targets(
    session_id: str, kind_filter: str
) -> tuple[list[dict[str, Any]], str | None]:
    try:
        record = _explicit_action_record(session_id, kind_filter, fail_on_missing=True)
    except _SessionMaterializationError as exc:
        return [], str(exc)
    return ([record] if record else []), None


def _explicit_action_record(
    session_id: str, kind_filter: str, *, fail_on_missing: bool = False
) -> dict[str, Any] | None:
    """Find an explicit target, materializing a remote-only companion once."""
    record = _find_record(session_id, kind_filter)
    if record is not None or kind_filter not in ("all", "companion"):
        return record

    from ..client import Client
    from ..companion.session_store import CompanionSessionStore

    store = CompanionSessionStore()
    try:
        client = Client()
    except Exception:  # noqa: BLE001 — an offline pull keeps the old empty result
        return None
    outcome = store.pull_session(client, session_id)
    _raise_for_unavailable_pull(outcome, session_id, fail_on_missing=fail_on_missing)
    if outcome not in ("pulled", "already-local"):
        return None
    record = _find_record(session_id, kind_filter)
    if record is None and outcome == "pulled" and fail_on_missing:
        raise _SessionMaterializationError(
            f"Session {session_id} was pulled but failed to materialize a local session record; "
            "retry the pull and check the local session store"
        )
    return record


def _kept_by_user(row: dict[str, Any], *, protect_named: bool) -> bool:
    """A row a bulk action by age leaves alone: pinned, or (remove) named."""
    return bool(row.get("pinned")) or (protect_named and bool(row.get("named")))


def _collect_rows(
    args: Namespace,
    *,
    include_archived: bool | None = None,
    apply_limit: bool = True,
    merge_remote: bool = True,
    materialize_remote: bool = False,
) -> list[dict[str, Any]]:
    show_archived = (
        getattr(args, "include_archived", False) if include_archived is None else include_archived
    )
    rows: list[dict[str, Any]] = []
    for kind in _selected_kinds(getattr(args, "kind", "all")):
        try:
            rows.extend(_rows_for_kind(kind))
        except Exception as exc:
            print(f"warning: {kind} registry unavailable: {exc}", file=sys.stderr)
    if _merge_remote_requested(args, merge_remote=merge_remote):
        rows = _merge_remote_companion(rows, include_archived=show_archived)
    if materialize_remote:
        rows = _materialize_action_rows(rows)
    rows = _filter_rows(rows, args, include_archived=include_archived)
    rows.sort(key=lambda session_row: session_row.get("updated_at", ""), reverse=True)
    limit = int(getattr(args, "limit", 50) or 0)
    if apply_limit and limit > 0:
        rows = rows[:limit]
    return rows


def _merge_remote_requested(args: Namespace, *, merge_remote: bool) -> bool:
    wants_companion = "companion" in _selected_kinds(getattr(args, "kind", "all"))
    return merge_remote and wants_companion and not getattr(args, "no_remote", False)


def _fetch_session_journal(
    *, include_archived: bool = False
) -> tuple[list[dict[str, Any]], str | None]:
    """Fetch the snapshot journal; (snapshots, error) — error means unavailable."""
    try:
        from ..client import Client
        from ..companion.session_store import journal_prefix

        client = Client()
        query = "?limit=200"
        if include_archived:
            query += "&include_archived=true"
        listing = client.get(f"{journal_prefix(client)}/companion/sessions{query}")
        if not isinstance(listing, dict):
            return [], "malformed remote session journal response"
        snapshots = listing.get("snapshots")
        if not isinstance(snapshots, list) or not all(
            isinstance(snapshot, dict) for snapshot in snapshots
        ):
            return [], "malformed remote session journal response"
        return snapshots, None
    except Exception as exc:  # noqa: BLE001 — journal optional for listing
        return [], str(exc)


def _merge_remote_companion(
    rows: list[dict[str, Any]], *, include_archived: bool = False
) -> list[dict[str, Any]]:
    """Merge server snapshot journal rows with local companion rows.

    One unified listing (plan 2026-09-09): local row wins when an id is on
    both sides (SQLite is the read-model); absent-only-remote rows enter
    with sync='remote-only'; badges use the §8a vocabulary — local-only /
    remote-only / mirrored. Journal unreachable → local rows keep
    sync='local-only' and a warning is printed (never silent emulation).
    """
    snapshots, error = _fetch_session_journal(include_archived=include_archived)
    if error is not None:
        print(f"warning: remote session journal unreachable: {error}", file=sys.stderr)
        _mark_sync(rows, set(), degraded=False)
        return rows
    remote_ids = {str(snap.get("session_id") or "") for snap in snapshots}
    _mark_sync(rows, remote_ids, degraded=False)
    local_ids = {row["id"] for row in rows if row.get("kind") == "companion"}
    for snap in snapshots:
        remote_row = _remote_snapshot_row(snap, local_ids)
        if remote_row is not None:
            rows.append(remote_row)
    return rows


def _mark_sync(rows: list[dict[str, Any]], remote_ids: set[str], *, degraded: bool) -> None:
    """Assign the §8a badge to every companion row (mutates in place)."""
    for row in rows:
        if row.get("kind") != "companion":
            continue
        if row["id"] in remote_ids:
            row["sync"] = "degraded" if degraded else "mirrored"
        else:
            row["sync"] = "local-only"


def _remote_snapshot_row(snap: dict[str, Any], local_ids: set[str]) -> dict[str, Any] | None:
    """Row for a journal snapshot absent locally; None when mirrored/junk."""
    sid = str(snap.get("session_id") or "")
    if not sid or sid in local_ids:
        return None
    row = _base_row(
        kind="companion",
        session_id=sid,
        name=str(snap.get("name") or ""),
        updated_at=str(snap.get("updated_at") or ""),
        created_at="",
        project="",
        endpoints=[],
        info="",
        archived_at=str(snap.get("archived_at") or ""),
    )
    row.update(
        {
            "venue": str(snap.get("venue") or ""),
            "state": str(snap.get("state") or ""),
            "sync": "remote-only",
        }
    )
    return row


def _rows_for_kind(kind: str) -> list[dict[str, Any]]:
    if kind == "agent":
        return _agent_rows()
    if kind == "companion":
        return _companion_rows()
    if kind == "teamup":
        return _teamup_rows()
    return []


def _agent_rows() -> list[dict[str, Any]]:
    from ..agent.session import sessions_dir

    rows: list[dict[str, Any]] = []
    root = sessions_dir()
    if not root.exists():
        return rows
    for session_path in root.glob("*.json"):
        data = _read_json_object(session_path)
        if data:
            rows.append(_agent_row(data))
    return rows


def _companion_rows() -> list[dict[str, Any]]:
    from ..companion.session import CompanionSessionStore

    rows: list[dict[str, Any]] = []
    store = CompanionSessionStore()
    for session in store.list_sessions(limit=0, include_archived=True, include_empty=True):
        row = _base_row(
            kind="companion",
            session_id=session["id"],
            name=session.get("name", ""),
            updated_at=session.get("updated_at", ""),
            created_at=session.get("created_at", ""),
            project=session.get("project_id", ""),
            endpoints=session.get("endpoints", []),
            info=f"{session.get('message_count', 0)} msgs",
            archived_at=session.get("archived_at", ""),
        )
        row["venue"] = session.get("venue", "local")
        row["state"] = session.get("state", "")
        row["empty_draft"] = bool(session.get("empty_draft"))
        row["pinned"] = bool(session.get("pinned"))
        row["named"] = bool(session.get("named"))
        rows.append(row)
    return rows


def _subagent_row(session: dict[str, Any]) -> dict[str, Any]:
    row = _base_row(
        kind="subagent",
        session_id=session["id"],
        name=session.get("name", ""),
        updated_at=session.get("updated_at", ""),
        created_at=session.get("created_at", ""),
        project=session.get("project_id", ""),
        endpoints=session.get("endpoints", []),
        info=f"{session.get('message_count', 0)} msgs",
        archived_at=session.get("archived_at", ""),
    )
    row.update(
        {
            "session_kind": "subagent",
            "parent_session_id": session.get("parent_session_id", ""),
            "agent_id": session.get("agent_id", ""),
            "execution_kind": session.get("execution_kind", ""),
            "subagent_status": session.get("subagent_status", ""),
        }
    )
    return row


def _teamup_rows() -> list[dict[str, Any]]:
    from ..teamup.session import teamup_sessions_dir

    rows: list[dict[str, Any]] = []
    root = teamup_sessions_dir()
    if not root.exists():
        return rows
    for session_dir in root.iterdir():
        if not session_dir.is_dir():
            continue
        data = _read_json_object(session_dir / "session.json")
        if data:
            rows.append(_teamup_row(data))
    return rows


def _agent_row(data: dict[str, Any]) -> dict[str, Any]:
    metadata = _dict_value(data.get("metadata"))
    messages = _list_value(data.get("messages"))
    return _base_row(
        kind="agent",
        session_id=str(data.get("id", "")),
        name=str(data.get("name", "")),
        updated_at=str(data.get("updated_at") or ""),
        created_at=str(data.get("created_at") or ""),
        project=_project_from_data(data),
        endpoints=_endpoint_labels(metadata),
        info=f"{len(messages)} msgs",
        archived_at=_archived_at(metadata),
    )


def _teamup_row(data: dict[str, Any]) -> dict[str, Any]:
    metadata = _dict_value(data.get("metadata"))
    config = _dict_value(data.get("config"))
    return _base_row(
        kind="teamup",
        session_id=str(data.get("session_id", "")),
        name=str(config.get("name") or data.get("name") or ""),
        updated_at=str(data.get("updated_at") or ""),
        created_at=str(data.get("started_at") or data.get("created_at") or ""),
        project=_project_from_data(data),
        endpoints=_endpoint_labels(metadata),
        info=f"{data.get('status', '?')} iter={data.get('iteration', 0)}",
        archived_at=_archived_at(metadata),
    )


def _base_row(
    *,
    kind: str,
    session_id: str,
    name: str,
    updated_at: str,
    created_at: str,
    project: str,
    endpoints: list[str],
    info: str,
    archived_at: str,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "id": session_id,
        "name": name,
        "created_at": created_at,
        "updated_at": updated_at,
        "project": project,
        "project_id": project,
        "endpoint": ",".join(endpoints),
        "endpoints": endpoints,
        "info": info,
        "archived_at": archived_at,
    }


def _row_kept(
    session_row: dict[str, Any],
    *,
    show_archived: bool,
    show_empty: bool = True,
    endpoint_filter: str | None,
    project_filter: str | None,
    older_than_days: int | None,
    venue_filter: list[str],
    state_filter: list[str],
) -> bool:
    """Filter predicate for one row (extracted for the complexity gate)."""
    if not _visibility_kept(session_row, show_archived=show_archived, show_empty=show_empty):
        return False
    if endpoint_filter and not _matches_endpoint(session_row.get("endpoints", []), endpoint_filter):
        return False
    if project_filter and session_row.get("project_id") != project_filter:
        return False
    if older_than_days is not None and not _older_than(
        session_row.get("updated_at", ""), older_than_days
    ):
        return False
    return _venue_state_kept(session_row, venue_filter, state_filter)


def _visibility_kept(session_row: dict[str, Any], *, show_archived: bool, show_empty: bool) -> bool:
    """Archived rows and empty drafts (lane C) are hidden unless asked for."""
    if session_row.get("archived_at") and not show_archived:
        return False
    return show_empty or not session_row.get("empty_draft")


def _venue_state_kept(
    session_row: dict[str, Any], venue_filter: list[str], state_filter: list[str]
) -> bool:
    """Venue/state csv filter predicate; archived wins over recorded state."""
    if venue_filter and session_row.get("venue", "") not in venue_filter:
        return False
    if state_filter:
        computed = "archived" if session_row.get("archived_at") else session_row.get("state", "")
        if computed not in state_filter:
            return False
    return True


def _filter_rows(
    rows: list[dict[str, Any]],
    args: Namespace,
    *,
    include_archived: bool | None,
) -> list[dict[str, Any]]:
    show_archived = (
        getattr(args, "include_archived", False) if include_archived is None else include_archived
    )
    return [
        row
        for row in rows
        if _row_kept(
            row,
            show_archived=show_archived,
            show_empty=bool(getattr(args, "include_empty", False)),
            endpoint_filter=getattr(args, "endpoint", None),
            project_filter=getattr(args, "project", None),
            older_than_days=getattr(args, "older_than_days", None),
            venue_filter=_csv(getattr(args, "venue", None)),
            state_filter=_csv(getattr(args, "state", None)),
        )
    ]


def _find_record(session_id: str, kind_filter: str) -> dict[str, Any] | None:
    for kind in _selected_kinds(kind_filter):
        record = _record_for_kind(kind, session_id)
        if record is not None:
            return record
    return None


def _record_for_kind(kind: str, session_id: str) -> dict[str, Any] | None:
    if kind == "agent":
        return _agent_record(session_id)
    if kind == "companion":
        return _companion_record(session_id)
    if kind == "teamup":
        return _teamup_record(session_id)
    return None


def _agent_record(session_id: str) -> dict[str, Any] | None:
    from ..agent.session import sessions_dir

    data = _read_json_object(sessions_dir() / f"{session_id}.json")
    if not data:
        return None
    metadata = _dict_value(data.get("metadata"))
    return {
        **_agent_row(data),
        "messages": _list_value(data.get("messages")),
        "metadata": metadata,
        "context": _dict_value(data.get("context")),
        "config": _dict_value(data.get("config")),
        "workflows": _list_value(data.get("workflows")),
    }


def _companion_record(session_id: str) -> dict[str, Any] | None:
    from ..companion.session import CompanionSessionStore

    record = CompanionSessionStore().get_session_record(session_id)
    if record is None:
        return None
    return {
        **_base_row(
            kind="companion",
            session_id=record["id"],
            name=record.get("name", ""),
            updated_at=record.get("updated_at", ""),
            created_at=record.get("created_at", ""),
            project=record.get("project_id", ""),
            endpoints=record.get("endpoints", []),
            info=f"{record.get('message_count', 0)} msgs",
            archived_at=record.get("archived_at", ""),
        ),
        "messages": record.get("messages", []),
        "metadata": record.get("metadata", {}),
        "active_skills": record.get("active_skills", []),
        "memory": record.get("memory", {}),
        "model": record.get("model", ""),
        "venue": record.get("venue", ""),
        "state": record.get("state", ""),
    }


def _teamup_record(session_id: str) -> dict[str, Any] | None:
    from ..teamup.session import teamup_sessions_dir

    data = _read_json_object(teamup_sessions_dir() / session_id / "session.json")
    if not data:
        return None
    return {
        **_teamup_row(data),
        "messages": [],
        "metadata": {
            "config": _dict_value(data.get("config")),
            "status": data.get("status"),
            "agent_states": _dict_value(data.get("agent_states")),
            **_dict_value(data.get("metadata")),
        },
    }


def _archive_session(kind: str, session_id: str) -> bool:
    if kind == "companion":
        from ..companion.session import CompanionSessionStore

        archived = CompanionSessionStore().archive(session_id)
        if archived:
            # ADR-035 item-8: server owns the trust rows → converge on the
            # server archive endpoint (tombstone + cascade + audit, one tx).
            # Best-effort; the 86400s TTL is the crash bound.
            try:
                from ..client import Client

                Client().companion_session_archive(session_id)
            except Exception:  # noqa: BLE001 — offline archives stay TTL-bound
                print(
                    f"note: server-side trust cascade unreachable for {session_id}; "
                    "session-scoped grants expire by TTL (≤24h)",
                    file=sys.stderr,
                )
        return archived
    return _update_file_metadata(kind, session_id, archive=True)


def _remove_companion(session_id: str) -> bool:
    from ..client import Client
    from ..companion.session import CompanionSessionStore

    try:
        client = Client()
    except Exception:  # noqa: BLE001 — tombstone survives offline delete
        client = None
    try:
        outcome = CompanionSessionStore().delete(session_id, client=client)
    except ValueError as exc:  # a subagent row whose parent still exists
        print(f"{exc}; remove its parent session instead", file=sys.stderr)
        return False
    if outcome == "mirror-pending":
        print(
            f"  note: journal delete pending for {session_id} "
            "(tombstone recorded; retried at next reconcile)",
            file=sys.stderr,
        )
    return outcome is not None


def _remove_session(kind: str, session_id: str) -> bool:
    if kind == "companion":
        return _remove_companion(session_id)
    session_path = _session_path(kind, session_id)
    if session_path is None or not session_path.exists():
        return False
    if kind == "teamup":
        shutil.rmtree(session_path.parent)
    else:
        session_path.unlink()
    return True


def _update_file_metadata(kind: str, session_id: str, *, archive: bool) -> bool:
    session_path = _session_path(kind, session_id)
    if session_path is None:
        return False
    data = _read_json_object(session_path)
    if not data:
        return False
    metadata = _dict_value(data.get("metadata"))
    if archive:
        metadata.setdefault("archived_at", datetime.now(timezone.utc).isoformat())
    data["metadata"] = metadata
    session_path.write_text(_json.dumps(data, indent=2, default=str) + "\n")
    return True


def _session_path(kind: str, session_id: str) -> Path | None:
    if kind == "agent":
        from ..agent.session import sessions_dir

        return sessions_dir() / f"{session_id}.json"
    if kind == "teamup":
        from ..teamup.session import teamup_sessions_dir

        return teamup_sessions_dir() / session_id / "session.json"
    return None


def _print_subagent_rows(rows: list[dict[str, Any]], parent_session_id: str | None) -> None:
    if parent_session_id:
        print(f"Parent session: {parent_session_id}")
    if not rows:
        print("No subagent sessions found.")
        return
    print(
        f"{'CHILD ID':<36} {'PARENT SESSION':<36} {'AGENT':<20} "
        f"{'EXECUTION':<12} {'STATUS':<12} {'NAME':<22} UPDATED"
    )
    print("-" * 163)
    for row in rows:
        print(
            f"{row['id']:<36} {row['parent_session_id']:<36} "
            f"{row['agent_id'][:20]:<20} {row['execution_kind'][:12]:<12} "
            f"{row['subagent_status'][:12]:<12} {str(row.get('name') or '')[:22]:<22} "
            f"{row.get('updated_at', '')[:19]}"
        )


def _print_rows(rows: list[dict[str, Any]]) -> None:
    print(
        f"{'KIND':<10} {'VENUE':<9} {'STATE':<10} {'SYNC':<12} {'ID':<36} {'NAME':<22} "
        f"{'PROJECT':<14} {'ENDPOINT':<18} {'INFO':<12} UPDATED"
    )
    print("-" * 152)
    for session_row in rows:
        updated = session_row.get("updated_at", "")[:19]
        computed = "archived" if session_row.get("archived_at") else session_row.get("state", "")
        print(
            f"{session_row['kind']:<10} "
            f"{session_row.get('venue', '-'):<9} "
            f"{computed or '-':<10} "
            f"{session_row.get('sync', '-'):<12} "
            f"{session_row['id'][:36]:<36} "
            f"{session_row['name'][:20]:<22} "
            f"{session_row.get('project_id', '')[:12]:<14} "
            f"{session_row.get('endpoint', '')[:16]:<18} "
            f"{session_row.get('info', '')[:10]:<12} {updated}"
        )


def _print_venue_state(record: dict[str, Any]) -> None:
    """Print venue/state lines only when recorded (never fabricated)."""
    if record.get("venue"):
        print(f"Venue: {record['venue']}")
    if record.get("state") or record.get("archived_at"):
        print(f"State: {'archived' if record.get('archived_at') else record.get('state', '')}")


def _print_record_header(record: dict[str, Any]) -> None:
    """Header + metadata block (extracted for the complexity gate)."""
    print(f"Kind: {record.get('kind', '')}")
    print(f"ID: {record.get('id', '')}")
    print(f"Name: {record.get('name', '')}")
    _print_venue_state(record)
    print(f"Project: {record.get('project_id', '') or '-'}")
    print(f"Endpoint: {record.get('endpoint', '') or '-'}")
    print(f"Created: {record.get('created_at', '') or '-'}")
    print(f"Updated: {record.get('updated_at', '') or '-'}")
    if record.get("archived_at"):
        print(f"Archived: {record['archived_at']}")
    print("\nMetadata:")
    print(_json.dumps(record.get("metadata", {}), indent=2, default=str))


def _print_record_message(message: dict[str, Any]) -> None:
    """One message block (extracted for the complexity gate)."""
    role = str(message.get("role", "message"))
    timestamp = str(message.get("timestamp", ""))
    content = str(message.get("content", ""))
    header = f"[{timestamp}] {role}" if timestamp else role
    print(f"\n{header}:")
    print(content)


def _print_record(record: dict[str, Any]) -> None:
    _print_record_header(record)
    print("\nMessages:")
    messages = _list_value(record.get("messages"))
    if not messages:
        print("No message history recorded.")
        return
    for message in messages:
        if isinstance(message, dict):
            _print_record_message(message)


def _selected_kinds(kind_filter: str) -> tuple[str, ...]:
    return SESSION_KINDS if kind_filter == "all" else (kind_filter,)


def _read_json_object(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        value = _json.loads(path.read_text())
    except (_json.JSONDecodeError, OSError):
        return {}
    return value if isinstance(value, dict) else {}


def _dict_value(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list_value(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _project_from_data(data: dict[str, Any]) -> str:
    metadata = _dict_value(data.get("metadata"))
    context = _dict_value(data.get("context"))
    config = _dict_value(data.get("config"))
    metadata_config = _dict_value(metadata.get("config"))
    for candidate in (
        metadata.get("project_id"),
        metadata.get("project"),
        metadata_config.get("project_id"),
        metadata_config.get("project"),
        context.get("project_id"),
        config.get("project_id"),
    ):
        if candidate:
            return str(candidate)
    return ""


def _endpoint_labels(metadata: dict[str, Any]) -> list[str]:
    labels: list[str] = []
    for key in ("endpoint", "endpoint_id", "instance_id"):
        if metadata.get(key):
            labels.append(str(metadata[key]))
    endpoints = metadata.get("active_endpoints") or metadata.get("endpoints")
    if isinstance(endpoints, list):
        for endpoint in endpoints:
            if isinstance(endpoint, dict):
                label = _endpoint_label(endpoint)
                if label:
                    labels.append(label)
            elif endpoint:
                labels.append(str(endpoint))
    return list(dict.fromkeys(labels))


def _endpoint_label(endpoint: dict[str, Any]) -> str:
    for key in ("instance_id", "endpoint_id", "id", "job_id", "name", "model"):
        if endpoint.get(key):
            return str(endpoint[key])
    return ""


def _matches_endpoint(endpoints: list[str], endpoint_filter: str) -> bool:
    needle = endpoint_filter.lower()
    return any(needle in endpoint.lower() for endpoint in endpoints)


def _archived_at(metadata: dict[str, Any]) -> str:
    archived_at = metadata.get("archived_at")
    if archived_at:
        return str(archived_at)
    return "archived" if metadata.get("archived") else ""


def _older_than(updated_at: str, days: int) -> bool:
    parsed = _parse_datetime(updated_at)
    if parsed is None:
        return False
    now = datetime.now(parsed.tzinfo) if parsed.tzinfo else datetime.now()
    return now - parsed >= timedelta(days=days)


def _parse_datetime(value: str) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError:
        return None


def cmd_sessions(args: Namespace) -> int:
    return SessionsCommand().handle(args)
