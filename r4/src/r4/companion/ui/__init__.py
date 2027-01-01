"""Companion UI — frontend entry-point for the research companion.

The JavaScript (Ink) TUI has been removed (ADR-014, 2026-09-11 deletion leg).
The interactive surface is Console v3 (OpenTUI). When the console is
unavailable, or when ``force_repl=True``, a Rich-based Python REPL is
auto-started as a fallback."""

from __future__ import annotations

import logging
import re
import sys
from collections.abc import Callable, MutableMapping
from typing import Any

logger = logging.getLogger(__name__)


def _cli_flag_value(flag: str) -> str | None:
    """Read a companion CLI flag from ``sys.argv`` when not passed explicitly."""
    argv = sys.argv[1:]
    prefix = f"{flag}="
    for index, arg in enumerate(argv):
        if arg == flag and index + 1 < len(argv):
            return argv[index + 1]
        if arg.startswith(prefix):
            return arg[len(prefix) :]
    return None


def launch(
    *,
    client,
    session_id: str | None = None,
    force_repl: bool = False,
    model: str | None = None,
    skill: str | None = None,
    system: str | None = None,
    source_name: str | None = None,
    ui: str | None = None,
    prompt: str | None = None,
    secure: bool = False,
    fs_root: str | None = None,
    allow_all_tools: bool = False,
    mode: str | None = None,
    effort: str | None = None,
    **kwargs,
) -> None:
    """Launch the companion interactive UI.

    Post-Ink-deletion (ADR-014, 2026-09-11): the interactive surface is
    Console v3 (OpenTUI) when available. ``force_repl=True`` or
    ``--legacy-tui`` picks the Rich REPL; the R4_COMPANION_TUI=ink env knob
    no longer has meaning (Ink was deleted).
    """
    if prompt and prompt.strip() and not force_repl:
        _launch_headless(
            client=client,
            prompt=prompt.strip(),
            session_id=session_id,
            model=model,
            skill=skill,
            system=system,
            allow_all_tools=allow_all_tools,
            mode=mode,
            effort=effort,
        )
        return

    if force_repl:
        logger.info("Launching REPL (force_repl=True)")
        _launch_repl(
            client=client,
            session_id=session_id,
            model=model,
            skill=skill,
            system=system,
        )
        return

    # Ink TUI deleted (ADR-014): the only interactive surfaces are Console v3
    # (OpenTUI), or REPL when it is unavailable.
    if _should_launch_v3(kwargs.get("legacy_tui", False)):
        if _launch_v3_console() is not None:
            return
        logger.warning("v3 console launch failed")

    logger.warning("falling back to REPL")
    _launch_repl(
        client=client,
        session_id=session_id,
        model=model,
        skill=skill,
        system=system,
    )


def _should_launch_v3(legacy_tui: bool) -> bool:
    """Surface decision: v3 (OpenTUI) availability; legacy flag keeps REPL.

    Ink is gone (ADR-014), so `--legacy-tui` no longer selects Ink; it makes
    the companion fall through to the Rich REPL instead. R4_COMPANION_TUI=ink
    support removed with it (unknown values are ignored).
    """
    if legacy_tui:
        return False
    try:
        from ..._cli.console import console_available

        return console_available()
    except Exception:  # pragma: no cover - probe must never break launch
        logger.debug("console_available probe failed", exc_info=True)
        return False


def _launch_v3_console() -> int | None:
    """Launch Console v3 via the existing console command path.

    Returns the exit code, or None when the launch failed before exec so the
    caller can fall back to the Ink TUI.
    """
    try:
        from argparse import Namespace

        from ..._cli.console import cmd_console

        return cmd_console(Namespace(demo=False, offline=False, backend=None))
    except Exception:  # noqa: BLE001 - fall back rather than crash the UI
        logger.exception("v3 console launch failed")
        return None


def _launch_headless(
    *,
    client,
    prompt: str,
    session_id: str | None,
    model: str | None,
    skill: str | None,
    system: str | None,
    allow_all_tools: bool = False,
    mode: str | None = None,
    effort: str | None = None,
) -> None:
    """Run a single headless Companion turn (``r4 -p`` golden path) and print
    its answer. The turn itself is :func:`run_headless_turn`, which
    ``r4 worker run`` shares (ADR-120 D-1)."""
    answer, _session = run_headless_turn(
        client,
        prompt,
        session_id=session_id,
        model=model,
        skill=skill,
        system=system,
        allow_all_tools=allow_all_tools,
        mode=mode,
        before_send=None if effort is None else lambda session: _set_effort(session, effort),
    )
    print(answer)


def _set_effort(session: Any, effort: str) -> None:
    """``r4 -p --effort`` on the opened session, whose model is settled;
    a refusal ends the run before the prompt is sent (ADR-129 D-3, D-5)."""
    from ...model_effort import settle

    agent = session.agent
    agent.reasoning_effort, notice = settle(session.client, agent._effective_model() or "", effort)
    if notice:
        _stderr(f"effort: {notice}")


def run_headless_turn(
    client: Any,
    prompt: str,
    *,
    session_id: str | None,
    model: str | None,
    skill: str | None,
    system: str | None,
    allow_all_tools: bool,
    mode: str | None,
    sandbox: str | None = None,
    before_send: Callable[[Any], None] | None = None,
) -> tuple[str, Any]:
    """One headless Companion turn: ``(answer, session)``, the session saved.

    ``--allow-all-tools`` / ``--yolo`` runs the turn in autopilot, as the
    console bridge does with the same flag (ADR-104 D-1,
    ``agent_settings._interaction_mode``): every local ask is auto-answered
    and audited, denials stay denials, and a user-file deletion still asks,
    which headless (no approval callback) refuses. Otherwise the turn runs in
    ``--mode`` (default chat): read-only tools run, and an ask nobody can
    answer here is refused with a hint on stderr. Before the dry run of
    2026-11-23 the session kept ``ask_always``, so even ``final_output`` and
    ``file_read`` were refused, and ``--mode`` was dropped.

    The headless mode holds for this turn only: the session is saved with the
    mode (and plan state) it was opened with, so ``r4 -p --session ID`` on a
    session left in autopilot or plan does not rewrite it to chat.

    ``sandbox`` (``on`` | ``off``) is the caller's launch choice, handed to
    ``apply_local_sandbox`` instead of ``R4_LAUNCH_SANDBOX``. ``before_send``
    runs on the opened session after the mode, sandbox and web access are
    settled and before the prompt is sent: the worker enters its worktree and
    adds its deny rules there (ADR-120 D-1)."""
    from ..session_store import CompanionSessionStore
    from ..tool_selection import CODING_TOOLS
    from .repl import open_cli_session

    session = open_cli_session(
        client, name="Headless", session_id=session_id, model=model, skill=skill, system=system
    )
    stored = _metadata_snapshot(session)
    applied = _apply_headless_mode(session, allow_all_tools=allow_all_tools, mode=mode)
    turn_only = _changed_keys(stored, _metadata_snapshot(session))
    _settle_headless_surroundings(session, client, sandbox)
    if applied == "autopilot":  # --yolo or --mode autopilot
        # Nobody can answer "I have no shell here" in an unattended run.
        session.agent.needed_tools = CODING_TOOLS
    if before_send is not None:
        before_send(session)
    response = session.send(prompt)
    _restore_keys(session, stored, turn_only)
    CompanionSessionStore().save(session)
    return response, session


def _settle_headless_surroundings(session: Any, client: Any, sandbox: str | None) -> None:
    """The sandbox, then web access, of a headless session.

    ADR-101 D-1/D-2: ``sandbox`` when the caller names it, else
    ``r4 --sandbox`` (R4_LAUNCH_SANDBOX), the session's own choice,
    R4_SANDBOX, the profile default, else off, with one notice line.
    ADR-099 D-2: no question here — ``r4 --web`` (R4_LAUNCH_WEB_ACCESS),
    R4_WEB_ACCESS, the remembered choice, else off, with a notice line."""
    from ..._cli.sandbox_prompt import apply_local_sandbox
    from ..._cli.web_access_prompt import apply_local_web_access

    if sandbox:
        from ..sandbox import SANDBOX_LAUNCH_ENV

        apply_local_sandbox(session, launch_env={SANDBOX_LAUNCH_ENV: sandbox})
    else:
        apply_local_sandbox(session)
    apply_local_web_access(session, client.config)


_MISSING = object()


def _metadata_snapshot(session: Any) -> dict[str, Any]:
    """A shallow copy of the session's metadata (empty when it has none)."""
    metadata = getattr(session, "metadata", None)
    return dict(metadata) if isinstance(metadata, MutableMapping) else {}


def _changed_keys(before: dict[str, Any], after: dict[str, Any]) -> set[str]:
    """The metadata keys that differ between two snapshots."""
    keys = set(before) | set(after)
    return {key for key in keys if before.get(key, _MISSING) != after.get(key, _MISSING)}


def _restore_keys(session: Any, before: dict[str, Any], keys: set[str]) -> None:
    """Put ``keys`` of the session's metadata back to their ``before`` values."""
    metadata = getattr(session, "metadata", None)
    if not isinstance(metadata, MutableMapping):
        return
    for key in keys:
        if key in before:
            metadata[key] = before[key]
        else:
            metadata.pop(key, None)


_HEADLESS_NOTICES = {
    "autopilot": (
        "mode: autopilot{flag}: tools run without asking; deny rules hold; "
        "deletions refused headless"
    ),
    "chat": (
        "mode: chat: read-only tools run; anything that asks is refused headless "
        "(--yolo runs it, or add an allow rule to {rules})"
    ),
    "plan": "mode: plan: read-only tools only; the turn writes a plan",
}


def _apply_headless_mode(session: Any, *, allow_all_tools: bool, mode: str | None) -> str:
    """Put the headless session in its mode, say so on stderr, and wire the
    stderr notes (asks nobody answers, what autopilot let through)."""
    from ..agent_mode import apply_mode
    from ..permission_rules import user_rules_path

    applied = apply_mode(session, "autopilot" if allow_all_tools else (mode or "chat"))
    flag = " (--yolo)" if allow_all_tools else ""
    _stderr(_HEADLESS_NOTICES[applied].format(flag=flag, rules=user_rules_path()))
    permissions = getattr(session, "permissions", None)
    if permissions is not None:
        permissions.no_approver_notice = _refusal_hint_for(applied)
    on_event = getattr(getattr(session, "agent", None), "on_event", None)
    if callable(on_event):
        on_event(_print_headless_event)
    return applied


_ASK_USER_REFUSAL = (
    "r4 -p: ask_user refused: nobody can answer a question here. Put what the "
    "agent needs in the prompt, or run the task in the console."
)


def _refusal_hint_for(applied: str) -> Callable[..., None]:
    """The no-approver notice for the mode the headless turn runs in."""

    def _hint(tool_name: str, reason: str, arguments: dict[str, Any] | None = None) -> None:
        if tool_name == "ask_user":
            _stderr(_ASK_USER_REFUSAL)
            return
        why = f" ({reason})" if reason else ""
        head = f"r4 -p: {tool_name} refused: it needs an approval and nobody can answer here{why}."
        _stderr(f"{head} {_way_past(applied, tool_name, arguments or {})}")

    return _hint


def _way_past(applied: str, tool_name: str, arguments: dict[str, Any]) -> str:
    """How to get past a refused headless ask in this mode."""
    from ..permission_rules import user_rules_path

    if applied == "autopilot":
        return "Autopilot never answers this ask (a deletion or a fence); run it in the console."
    return (
        f"Re-run with --yolo (autopilot), or add an allow rule to {user_rules_path()}, "
        f'e.g. {{"allow": ["{_narrow_rule(tool_name, arguments)}"]}}'
    )


def _narrow_rule(tool_name: str, arguments: dict[str, Any]) -> str:
    """The narrowest allow rule worth suggesting: ``shell_exec(prefix:<first
    word>)`` for a shell command, else the tool name. The hint suggested
    ``{"allow": ["shell_exec"]}``, which allows every command (re-verification
    of 2026-11-23)."""
    command = arguments.get("command")
    words = command.split() if tool_name == "shell_exec" and isinstance(command, str) else []
    if not words or '"' in words[0] or "\\" in words[0]:
        return tool_name
    return f"{tool_name}(prefix:{words[0]})"


def _print_headless_event(event: Any) -> None:
    """Copy the turn's tool activity and permission notes to stderr: one line
    per tool call, one status line per result, and the transcript's
    ``[autopilot] …`` and ``[rule] …`` notes. Before the re-verification of 2026-11-23 a
    headless turn printed only its answer, so a false success claim (no plot
    written) could not be told from a real one."""
    line = _headless_event_line(event)
    if line:
        _stderr(line)


def _headless_event_line(event: Any) -> str:
    kind = str(getattr(getattr(event, "event_type", None), "value", "") or "")
    data = getattr(event, "data", None) or {}
    message = str(getattr(event, "message", "") or "")
    if kind == "tool_call":
        return f"r4 -p: tool {data.get('name') or '?'}"
    if kind in ("tool_result", "tool_blocked"):
        return f"r4 -p: tool {data.get('name') or '?'} -> {_result_status(kind, data, message)}"
    return f"r4 -p: {message}" if message.startswith(_NOTE_PREFIXES) else ""


_NOTE_PREFIXES = ("[autopilot] ", "[rule] ")


_EXIT_CODE_RE = re.compile(r"\[exit code: (-?\d+)\]")
_CONTRACT_RE = re.compile(r"\[tool_contract:(\w+) ")
_MARKERS = ("[exit code:", "[tool_contract:")


def _result_status(kind: str, data: dict[str, Any], message: str) -> str:
    """``<status>: <last meaningful line>`` for one tool result."""
    text = str(data.get("result") or message)
    status = "blocked" if kind == "tool_blocked" else _status_word(data, text)
    tail = _last_line(text)
    return f"{status}: {tail}" if tail else status


def _status_word(data: dict[str, Any], text: str) -> str:
    if data.get("status"):
        return str(data["status"])
    if data.get("suppressed"):
        return "suppressed"
    found = _CONTRACT_RE.search(text) or _EXIT_CODE_RE.search(text)
    if found:
        return found.group(1) if found.re is _CONTRACT_RE else f"exit {found.group(1)}"
    return "error" if text.startswith("Error") else "ok"


def _last_line(text: str, limit: int = 100) -> str:
    """The last line that is not an ``[exit code]`` / ``[tool_contract]`` marker."""
    lines = [line.strip() for line in text.splitlines()]
    kept = [line for line in lines if line and not line.startswith(_MARKERS)]
    last = kept[-1] if kept else ""
    return last if len(last) <= limit else last[: limit - 1] + "…"


def _stderr(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def _launch_repl(
    client,
    session_id: str | None,
    model: str | None,
    skill: str | None,
    system: str | None,
) -> None:
    from ..web_access import take_launch_web_access
    from .repl import launch_repl

    # ADR-099 D-2 (RS-1 round-2 fix W2-3): r4 --web answers the REPL's
    # question and stays in this process (taken out of the environment, kept
    # in the session metadata), never exported to the agent's shells.
    launch_repl(
        client=client,
        session_id=session_id,
        model=model,
        skill=skill,
        system=system,
        web_flag=take_launch_web_access(),
    )


def _companion_js_cmd(*_: object, **__: object) -> None:
    """Command composer for the removed Ink launcher — REMOVED with it
    (ADR-014 deletion leg, 2026-09-11)."""
    raise RuntimeError("Ink JS TUI was removed 2026-09-11 (ADR-014)")


def _launch_js_ui(
    **_: object,
) -> None:
    """Ink TUI launcher — REMOVED (ADR-014 deletion leg, 2026-09-11).

    Kept only as an error truth for stale call sites; the Ink tree no longer
    exists in the repo.
    """
    raise RuntimeError(
        "the Ink JS TUI was removed 2026-09-11 (ADR-014); use the OpenTUI console "
        "(`r4 console`, install via `r4 tui install`) or force the Rich REPL."
    )
