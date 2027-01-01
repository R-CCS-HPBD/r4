"""``r4 chat`` command handler (Phase 2m, 2026-04-28).

Owns both the argparse subparser and dispatch. The actual chat
implementation still lives in :func:`r4.cli.cmd_chat` for now (will
move here once helper extraction Phase 3 lands); we delegate to it.
"""

from __future__ import annotations

import os
import sys
from argparse import SUPPRESS, ArgumentParser, Namespace
from functools import partial
from typing import Any, Callable, Iterator

from ._helpers import _die
from .agent import _format_thinking
from .base import CommandHandler
from .registry import command


@command
class ChatCommand(CommandHandler):
    """``r4 chat`` — quick one-shot chat with the AI model.

    Routing flags: ``--task`` / ``--agent`` are forwarded as the
    ``X-R4-Task`` header so the gateway can log per-task usage and
    apply per-agent quota policies.
    """

    name = "chat"
    help = "Quick one-shot chat with the AI model"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(self.name, help=self.help)
        p.add_argument("message", nargs="?", help="Message to send")
        p.add_argument("--model", "-m", help="Model to use")
        p.add_argument("--system", "-s", help="System prompt")
        p.add_argument("--stream", action="store_true", help="Stream response")
        p.add_argument("--temperature", "-t", type=float, default=0.7)
        p.add_argument("--max-tokens", type=int, help="Max tokens")
        p.add_argument(
            "--effort",
            metavar="LEVEL",
            help="The model's reasoning effort, as its catalog names it, for this message "
            "('default' sends none); not for the console",
        )
        p.add_argument("--interactive", "-i", action="store_true", help="Interactive mode")
        p.add_argument(
            "--companion",
            action="store_true",
            help="Launch the research companion UI",
        )
        p.add_argument(
            "--legacy-tui",
            action="store_true",
            help=(
                "(was: Ink TUI — deleted 2026-09-11 per ADR-014) "
                "With --companion, use the Rich REPL fallback instead of Console v3"
            ),
        )
        # Keep parsing the retired flag so old invocations get a migration error.
        p.add_argument("--teamup", action="store_true", help=SUPPRESS)
        p.add_argument(
            "--resume",
            metavar="SESSION_ID",
            help="With --companion, resume a previous companion session",
        )
        p.add_argument(
            "--skill",
            help="With --companion, pre-activate a companion skill",
        )
        p.add_argument(
            "--fs-root",
            nargs="?",
            const=".",
            help=(
                "Enable read-only local filesystem tools rooted at PATH. "
                "If provided without a value, uses the current directory."
            ),
        )
        # Routing flags — forwarded as ``X-R4-Task`` header by ``cmd_chat``.
        p.add_argument("--task", help="Task name for routing/logging")
        p.add_argument("--agent", help="Agent name for routing/logging")
        p.add_argument(
            "--source",
            metavar="NAME",
            help="Endpoint source to use (see `r4 source list`)",
        )
        p.add_argument(
            "--secure",
            action="store_true",
            help=(
                "Enable secure chat mode: no auto-retry, no fallback "
                "endpoints, pre-send PII/secret scanning, per-file attachment "
                "consent, and /save disabled."
            ),
        )
        p.add_argument(
            "--no-discover",
            action="store_true",
            dest="no_discover",
            help=(
                "Disable auto-discovery: fail fast if the model is not on "
                "the active source instead of probing all sources."
            ),
        )
        p.add_argument(
            "--knowledge",
            "-k",
            metavar="BUNDLE",
            help=(
                "Load a knowledge bundle (.kb file or directory) for RAG-augmented chat (ADR-013)"
            ),
        )
        return p

    def handle(self, args: Namespace) -> int:
        _reject_retired_teamup(args)

        from ..source import resolve_active_source
        from ..source_context import use_source

        # Source resolution: --source flag or active source override config.
        # The source gets only its own credential (onboarding plan S1).
        _source = resolve_active_source(getattr(args, "source", None))
        if _source is not None:
            use_source(_source)

        from ._helpers import _preflight_check

        _preflight_check(action="chat")

        cmd_chat(args)
        return 0


def _launch_companion(args, client=None) -> None:
    """Launch the companion on ``client`` (a new one, with ``--knowledge``
    loaded, when none is given), so its router and ``search_docs`` search
    the bundle ``r4 chat --knowledge`` loaded."""
    from ..client import Client
    from ..companion.ui import launch

    if client is None:
        client = Client()
        _chat_load_knowledge(client, args)
    launch(
        client=client,
        session_id=getattr(args, "resume", None),
        model=getattr(args, "model", None),
        skill=getattr(args, "skill", None),
        system=getattr(args, "system", None),
        # Threaded only when explicitly set — keeps the legacy call shape.
        **({"legacy_tui": True} if getattr(args, "legacy_tui", False) else {}),
    )


def _maybe_discover_source(model: str) -> None:
    """Auto-discover and persist a source binding for *model* if needed.

    Skips discovery when the model already has a stored route, when
    ``@source`` notation is used, or when only one source is registered.
    """
    import sys

    from ..config import Config, ProfileConfigStore
    from ..model_routing import (
        discover_model_source,
        parse_model_ref,
        update_model_route_map,
    )
    from ..source import get_source_store

    ref = parse_model_ref(model)
    if ref.source is not None:
        return  # explicit @source — no discovery needed

    cfg = Config.from_env()
    routes = cfg.model_routes
    if ref.model in routes:
        return  # already has a route binding

    store = get_source_store()
    sources = store.list()
    if len(sources) <= 1:
        return  # only one source — nothing to discover

    active = store.get_active()
    found = discover_model_source(ref.model, active_source_name=active)
    if found and found != active:
        # Persist route binding so subsequent calls are instant
        new_routes = update_model_route_map(cfg, ref.model, found)
        ProfileConfigStore().save(cfg.profile, model_routes=new_routes)
        print(
            f"info: model '{ref.model}' found on source '{found}', routing there.",
            file=sys.stderr,
        )


def _is_bundle_path(path) -> bool:
    """A .kb file, a .kb.tar.gz export archive or a bundle directory."""
    if not path.exists():
        return False
    return path.is_dir() or path.suffix == ".kb" or path.name.endswith(".tar.gz")


def _bundle_summary_line(path, summary: dict) -> str:
    """``Loaded knowledge bundle: <path> (v1.3, 318 chunks: 318 node; offline BM25)``."""
    sources = summary.get("text_sources") or {}
    mix = ", ".join(f"{n} {source}" for source, n in sorted(sources.items()))
    search = "BM25" + (f" + vectors in {summary['space']}" if summary.get("vectors") else "")
    version = f"v{summary['version']}, " if summary.get("version") else ""
    return (
        f"Loaded knowledge bundle: {path} ({version}{summary.get('chunks', 0)} chunks"
        f"{': ' + mix if mix else ''}; offline {search})"
    )


def _report_bundle(path, summary: dict) -> None:
    """What ``--knowledge`` loaded, and the excerpt caveat."""
    print(_bundle_summary_line(path, summary))
    if summary.get("text_sources", {}).get("excerpt"):
        print(
            "  Note: excerpt chunks carry only their first 500 characters; a bundle "
            "exported with --chunk-text (r4-kb v1.3) carries whole chunks."
        )


def _chat_load_knowledge(client, args) -> None:
    """Load the --knowledge bundle as the client's RAG backend (ADR-013,
    ADR-093 D-12) and export its path in ``R4_KNOWLEDGE_BUNDLE``, so the
    companion this command launches searches it too (the console's bridge
    process inherits the environment). Without a configured project the
    retrieval router labels the turn with the bundle's project
    (``retrieval_router._project_id``); the session's configuration is left
    as it is."""
    knowledge_bundle = getattr(args, "knowledge", None)
    if not knowledge_bundle:
        return
    from pathlib import Path

    from ..rag import KNOWLEDGE_BUNDLE_ENV

    bundle_path = Path(knowledge_bundle)
    if not _is_bundle_path(bundle_path):
        print(f"Loading knowledge for project: {knowledge_bundle}")
        return
    try:
        client.rag.load_bundle(bundle_path)
    except Exception as exc:  # noqa: BLE001 - a bad archive or JSONL row, named to the user
        _die(f"Cannot load knowledge bundle {bundle_path}: {exc}", action="chat --knowledge")
        return
    os.environ[KNOWLEDGE_BUNDLE_ENV] = str(bundle_path.resolve())
    _report_bundle(bundle_path, client.rag.local_bundle_summary())


def _chat_discover_source(args) -> None:
    """Auto-discover model source when not explicitly routed."""
    model_name = getattr(args, "model", None)
    if model_name and not getattr(args, "no_discover", False):
        _maybe_discover_source(model_name)


def _resolve_secure_flag(args) -> bool:
    """Effective secure mode: CLI flag, env var (R4_SECURITY_LEVEL), or project setting."""
    if getattr(args, "secure", False):
        return True
    if os.environ.get("R4_SECURITY_LEVEL", "").lower() == "high":
        return True
    try:
        from ..project import get_project_manager

        proj = get_project_manager().get_current_config()
        return bool(proj and proj.security_level == "high")
    except Exception:
        return False


def _settle_effort(client: Any, args: Namespace) -> None:
    """Put the effort the requests carry in ``args.effort`` ("" sends none), or
    end with the reason it cannot be sent (ADR-129 D-3, D-5)."""
    from ..model_effort import EffortRefused, effective

    model = getattr(args, "model", None) or getattr(getattr(client, "config", None), "model", "")
    try:
        args.effort, notice = effective(client, model or "", getattr(args, "effort", None))
    except EffortRefused as exc:
        _die(str(exc), action="chat --effort")
    if notice:
        print(f"effort: {notice}", file=sys.stderr)


def _effort_field(args: Namespace) -> dict[str, str]:
    """The request field, only when set (D-2)."""
    return {"reasoning_effort": args.effort} if getattr(args, "effort", None) else {}


def _drop_rejected_effort(args: Namespace, exc: Exception) -> bool:
    """D-6: whether the server rejected the effort sent; then the requests go
    without it from here on, and the user is told."""
    from ..model_effort import rejected_by_server

    if not _effort_field(args) or not rejected_by_server(exc):
        return False
    print(
        f"effort: the model backend rejected reasoning effort {args.effort!r}; sending none",
        file=sys.stderr,
    )
    args.effort = ""
    return True


def _ask(args: Namespace, call: Callable[..., Any]) -> Any:
    """``call`` with the effort; once more without it when the server rejects it."""
    try:
        return call(**_effort_field(args))
    except Exception as exc:  # noqa: BLE001 - any other failure is raised again
        if not _drop_rejected_effort(args, exc):
            raise
    return call()


def _ask_stream(args: Namespace, call: Callable[..., Any]) -> Iterator[str]:
    """:func:`_ask` for a stream, whose refusal comes on the first read."""
    try:
        yield from call(stream=True, **_effort_field(args))
        return
    except Exception as exc:  # noqa: BLE001 - any other failure is raised again
        if not _drop_rejected_effort(args, exc):
            raise
    yield from call(stream=True)


def _refuse_console_effort(args: Namespace) -> None:
    """The console takes ``/effort``, no flag (ADR-129): say so, never drop it."""
    if getattr(args, "effort", None) is not None:
        _die(
            "--effort sets one message (r4 chat MESSAGE --effort LEVEL); "
            "in the console, use /effort LEVEL",
            action="chat --effort",
        )


def _interactive_chat_loop(client, args) -> None:
    """Legacy input()/print() interactive REPL (R4_CHAT_LEGACY=1 path)."""
    from ..client import ChatMessage

    print("Interactive chat mode (Ctrl+C to exit)")
    print("=" * 40)

    messages = []
    if args.system:
        messages.append(ChatMessage.system(args.system))

    while True:
        try:
            user_input = input("\nYou: ").strip()
            if not user_input:
                continue

            if user_input.lower() in ("/quit", "/exit", "/q"):
                break

            messages.append(ChatMessage.user(user_input))

            print("\nAssistant: ", end="", flush=True)

            call = partial(
                client.chat_completion,
                messages,
                model=args.model,
                temperature=args.temperature,
                max_tokens=args.max_tokens,
            )
            if args.stream:
                response_text = ""
                for chunk in _ask_stream(args, call):
                    print(chunk, end="", flush=True)
                    response_text += chunk
                print()
                messages.append(ChatMessage.assistant(response_text))
            else:
                response = _ask(args, call)
                print(_format_thinking(response.content))
                messages.append(ChatMessage.assistant(response.content))

        except KeyboardInterrupt:
            print("\n")
            break


def _one_shot_chat(client, args) -> None:
    """Single-message chat (stdin fallback) with optional streaming."""
    if not args.message:
        args.message = sys.stdin.read().strip()

    if not args.message:
        _die("No message provided", action="chat")

    call = partial(
        client.chat,
        args.message,
        model=args.model,
        system=args.system,
        temperature=args.temperature,
        max_tokens=args.max_tokens,
        task=getattr(args, "task", None),
        agent=getattr(args, "agent", None),
    )
    if args.stream:
        print(_format_thinking("".join(_ask_stream(args, call))))
    else:
        print(_format_thinking(_ask(args, call).content))


def _is_interactive(args) -> bool:
    """Interactive when asked, or when no message on a full TTY."""
    return bool(
        args.interactive or (not args.message and sys.stdin.isatty() and sys.stdout.isatty())
    )


def _use_legacy_repl() -> bool:
    """R4_CHAT_LEGACY=1 opts into the legacy input() REPL."""
    return os.environ.get("R4_CHAT_LEGACY", "").lower() in ("1", "true", "yes")


def _reject_retired_teamup(args) -> None:
    """Reject the generic role session before any client or session setup."""
    if getattr(args, "teamup", False):
        _die(
            "`r4 chat --teamup` is retired; use typed background sub-agents "
            "or declarative team plans.",
            action="chat --teamup",
            hint="Run `r4 team plan --help` to get started.",
        )


def cmd_chat(args):
    """Handle chat command."""
    from ..client import Client

    _reject_retired_teamup(args)

    if getattr(args, "companion", False):
        _refuse_console_effort(args)
        _launch_companion(args)
        return

    # bug.memo D2 hard-removal (Phase 2h, 2026-04-25): plain chat stays a
    # permanent first-class one-shot command alongside `r4 companion`.
    client = Client()
    _chat_load_knowledge(client, args)
    _chat_discover_source(args)
    _resolve_secure_flag(args)

    interactive_mode = _is_interactive(args)
    if interactive_mode and not _use_legacy_repl():
        _refuse_console_effort(args)
        _launch_companion(args, client)
        return

    _settle_effort(client, args)
    if interactive_mode:
        _interactive_chat_loop(client, args)
    else:
        _one_shot_chat(client, args)
