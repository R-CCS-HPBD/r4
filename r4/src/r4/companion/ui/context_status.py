"""Pure, detached context snapshots for the graphical ``/context`` popup."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from ..cost_event import context_window_usage
from .command_bridge import CompanionSessionAdapter

_REQUEST_INT_FIELDS = (
    "system_tokens",
    "instruction_tokens",
    "instruction_cap_chars",
    "skill_body_tokens",
    "history_tokens",
    "history_kept",
    "history_total",
    "tool_schemas",
    "tool_callable",
    "tool_tokens",
    "turn_context_tokens",
    "retrieval_tokens",
    "message_tokens",
    "reserve_tokens",
    "total_tokens",
)


def _integer(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _window(value: Any) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return None


def _threshold(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return None


def _request_status(context: Any) -> dict[str, Any] | None:
    """Project one recorded request; never invent one before the first turn."""
    request = getattr(context, "last_request", None)
    if not isinstance(request, dict):
        return None
    status: dict[str, Any] = {name: _integer(request.get(name)) for name in _REQUEST_INT_FIELDS}
    files = request.get("instruction_files")
    basis = request.get("window_basis")
    status.update(
        {
            "instruction_files": deepcopy(files) if isinstance(files, list) else [],
            "window": _window(request.get("window")),
            "window_basis": str(basis) if basis is not None else None,
            "budget": _integer(request.get("budget")),
        }
    )
    return status


def context_status(session: Any) -> dict[str, Any]:
    """Return current context accounting without refresh, I/O or mutation.

    ``current`` is the latest measured model-round prompt and effective limit,
    exactly as the footer cost event reports it. ``last_request`` remains the
    separate turn-initial estimate. Session totals are cumulative, not occupancy.
    """
    adapted = CompanionSessionAdapter(session)
    context = getattr(session, "context", None)
    prompt_tokens = adapted.total_prompt_tokens
    completion_tokens = adapted.total_completion_tokens
    used, limit = context_window_usage(session)
    current = {"used_tokens": used, "limit_tokens": limit} if used > 0 else None
    return {
        "window": _window(getattr(context, "model_context_window", None)),
        "window_basis": str(getattr(context, "context_window_basis", None) or ""),
        "budget": _integer(getattr(context, "max_context_tokens", 0)),
        "compaction_threshold": _threshold(getattr(context, "compaction_threshold", None)),
        "last_request": _request_status(context),
        "current": current,
        "turns": len(adapted.turns),
        "messages": len(adapted.messages),
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": prompt_tokens + completion_tokens,
    }
