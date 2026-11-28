"""What one request put into the context window (tutorial dry run 2026-11-23).

``measure_request`` splits the messages and tools array the agent is about to
send into the parts ``/context`` shows: the system prompt, the instruction
files (R4.md / AGENTS.md / CLAUDE.md ... inside ``<repo_briefing>``), the
``<turn_context>`` block (with the active skill bodies), retrieval, history
(kept k of m messages), the tool schemas (sent vs callable) and the reply
reserve, measured with the context manager's own (calibrated) estimator.
The record lives on ``ContextManager.last_request``; it is accounting only.
"""

from __future__ import annotations

import json
import re
from typing import Any, Callable

from ..briefing import _BRIEFING_TOTAL_CHAR_CAP, SKIPPED_FILE_MARKER
from .tool_selection import estimate_schema_tokens
from .turn_context import TURN_CONTEXT_OPEN

_BRIEFING_RE = re.compile(r"<repo_briefing>\n(.*?)\n</repo_briefing>", re.DOTALL)
_FILE_HEADER_RE = re.compile(r"<!-- (\S+) @ [^\n]*? -->")


def _text(message: dict[str, Any] | None) -> str:
    content = (message or {}).get("content") or ""
    return content if isinstance(content, str) else json.dumps(content, sort_keys=True)


def instruction_files(
    system_text: str, tokens: Callable[[str], int] | None = None
) -> tuple[str, list[dict[str, Any]]]:
    """``(briefing block, [{name, chars[, tokens]}, ...])`` from the system
    message: the instruction files as loaded (after the per-file caps), in
    load order; ``tokens`` given, each file's estimated tokens too."""
    match = _BRIEFING_RE.search(system_text)
    if match is None:
        return "", []
    body = match.group(1)
    headers = list(_FILE_HEADER_RE.finditer(body))
    files = []
    for index, header in enumerate(headers):
        end = headers[index + 1].start() if index + 1 < len(headers) else len(body)
        text = body[header.end() : end].strip()
        row: dict[str, Any] = {"name": header.group(1), "chars": len(text)}
        if text.startswith(SKIPPED_FILE_MARKER):  # unreadable file (hunt #25)
            row["skipped"] = text[len(SKIPPED_FILE_MARKER) :].rstrip("]")
        if tokens is not None:
            row["tokens"] = tokens(text) if text else 0
        files.append(row)
    return match.group(0), files


def _split_user(user_text: str, retrieval_chars: int) -> dict[str, int]:
    """Chars of the user message's parts: the turn block, the retrieval pack
    (before the question) and the question itself."""
    at = user_text.find(TURN_CONTEXT_OPEN)
    turn_chars = len(user_text) - at if at >= 0 else 0
    retrieval = min(retrieval_chars, len(user_text) - turn_chars)
    return {
        "turn_context": turn_chars,
        "retrieval": retrieval,
        "message": max(0, len(user_text) - turn_chars - retrieval),
    }


def _history_counts(context: Any, sent: int) -> tuple[int, int]:
    """``(kept, total)`` messages: the last fit's numbers when it recorded
    them for this many sent messages, else everything sent was kept."""
    noted = getattr(context, "last_history", None)
    if isinstance(noted, tuple) and len(noted) == 2 and noted[0] == sent:
        return int(noted[0]), int(noted[1])
    return sent, sent


def _window_fields(context: Any) -> dict[str, Any]:
    window = getattr(context, "model_context_window", None)
    return {
        "window": window if isinstance(window, int) and window > 0 else None,
        "window_basis": getattr(context, "context_window_basis", None),
        "budget": int(getattr(context, "max_context_tokens", 0) or 0),
        "reserve_tokens": int(getattr(context, "response_reserve_tokens", 0) or 0),
    }


def measure_request(
    *,
    messages: list[dict[str, Any]],
    wire_tools: list[dict[str, Any]],
    callable_count: int,
    retrieval_chars: int,
    context: Any,
    skill_bodies: str = "",
) -> dict[str, Any]:
    """The composition of one outbound request, in estimated tokens."""
    tokens = context.estimate_tokens
    system_text = _text(messages[0] if messages else None)
    briefing, files = instruction_files(system_text, tokens)
    history = messages[1:-1]
    kept, total = _history_counts(context, len(history))
    parts = _split_user(_text(messages[-1] if len(messages) > 1 else None), retrieval_chars)
    record: dict[str, Any] = {
        "system_tokens": tokens(system_text.replace(briefing, "")) if system_text else 0,
        "instruction_tokens": tokens(briefing) if briefing else 0,
        "instruction_files": files,
        "instruction_cap_chars": _BRIEFING_TOTAL_CHAR_CAP,
        "skill_body_tokens": tokens(skill_bodies) if skill_bodies else 0,
        "history_tokens": context.estimate_messages_tokens(history),
        "history_kept": kept,
        "history_total": total,
        "tool_schemas": len(wire_tools),
        "tool_callable": callable_count,
        # The selection record's estimator, so /context and the record's
        # wire_schema_tokens agree (re-verification 2026-11-23 #12).
        "tool_tokens": estimate_schema_tokens(wire_tools),
    }
    for name, chars in parts.items():
        record[f"{name}_tokens"] = context.estimate_chars_tokens(chars) if chars else 0
    record.update(_window_fields(context))
    record["total_tokens"] = sum(
        record[key]
        for key in (
            "system_tokens",
            "instruction_tokens",
            "history_tokens",
            "tool_tokens",
            "turn_context_tokens",
            "retrieval_tokens",
            "message_tokens",
        )
    )
    return record
