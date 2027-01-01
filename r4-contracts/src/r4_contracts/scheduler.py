"""Cron expression validation and matching.

Pure-stdlib utilities used by clients (r4 CLI) to validate cron strings
locally before submitting a schedule to UMRS. UMRS remains the owner of
the durable schedule store and execution.

Supports the standard 5-field cron format:
    minute hour day_of_month month day_of_week
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any

__all__ = [
    "ScheduleStatus",
    "ScheduleSpec",
    "validate_cron",
    "cron_matches",
]


class ScheduleStatus(Enum):
    ACTIVE = "active"
    PAUSED = "paused"
    COMPLETED = "completed"
    FAILED = "failed"


@dataclass
class ScheduleSpec:
    """A scheduled job specification (client-visible DTO)."""

    schedule_id: str = ""
    name: str = ""
    cron_expr: str = ""  # 5-field cron: minute hour dom month dow
    job_type: str = ""  # e.g. "connector_sync", "recipe_run", "maintenance"
    job_config: dict[str, Any] = field(default_factory=dict)
    owner_id: str = ""
    project_id: str | None = None
    status: ScheduleStatus = ScheduleStatus.ACTIVE
    created_at: datetime | None = None
    last_run: datetime | None = None
    next_run: datetime | None = None
    run_count: int = 0
    max_runs: int | None = None
    timezone_name: str = "UTC"


# ── Cron parser (minimal, 5-field) ──────────────────────────────────────────

_CRON_FIELD_RANGES = [
    (0, 59),  # minute
    (0, 23),  # hour
    (1, 31),  # day of month
    (1, 12),  # month
    (0, 6),  # day of week (0=Sun in classic cron)
]

_FIELD_NAMES = ["minute", "hour", "day_of_month", "month", "day_of_week"]

_MONTH_ALIASES = {
    "JAN": 1,
    "FEB": 2,
    "MAR": 3,
    "APR": 4,
    "MAY": 5,
    "JUN": 6,
    "JUL": 7,
    "AUG": 8,
    "SEP": 9,
    "OCT": 10,
    "NOV": 11,
    "DEC": 12,
}
_WEEKDAY_ALIASES = {
    "SUN": 0,
    "MON": 1,
    "TUE": 2,
    "WED": 3,
    "THU": 4,
    "FRI": 5,
    "SAT": 6,
}
_FIELD_ALIASES = {
    "month": _MONTH_ALIASES,
    "day_of_week": _WEEKDAY_ALIASES,
}
# The names are disjoint, so direct matcher callers need no field-name argument.
_CRON_ALIASES = {**_MONTH_ALIASES, **_WEEKDAY_ALIASES}


def _cron_value(token: str, field_name: str | None = None) -> int:
    """Convert a numeric token or a field-appropriate named alias to an integer."""
    aliases = _CRON_ALIASES if field_name is None else _FIELD_ALIASES.get(field_name, {})
    normalized = token.upper()
    if normalized in aliases:
        return aliases[normalized]
    return int(token)


def _validate_step(part: str, field_name: str) -> str | None:
    """Validate the numeric portion of a wildcard step expression."""
    try:
        step = int(part[2:])
    except ValueError:
        return f"{field_name}: invalid step '{part}'"
    if step < 1:
        return f"{field_name}: step must be >= 1"
    return None


def _validate_range(token: str, field_name: str, lo: int, hi: int) -> str | None:
    """Validate one inclusive range token."""
    bounds = token.split("-")
    if len(bounds) != 2:
        return f"{field_name}: invalid range '{token}'"
    try:
        a = _cron_value(bounds[0], field_name)
        b = _cron_value(bounds[1], field_name)
    except ValueError:
        return f"{field_name}: non-numeric range '{token}'"
    if a < lo or b > hi or a > b:
        return f"{field_name}: range {a}-{b} out of bounds ({lo}-{hi})"
    return None


def _validate_value(token: str, field_name: str, lo: int, hi: int) -> str | None:
    """Validate one numeric cron token."""
    try:
        value = _cron_value(token, field_name)
    except ValueError:
        return f"{field_name}: non-numeric value '{token}'"
    if value < lo or value > hi:
        return f"{field_name}: value {value} out of bounds ({lo}-{hi})"
    return None


def _validate_token(token: str, field_name: str, lo: int, hi: int) -> str | None:
    """Dispatch a comma-separated token to its range or scalar validator."""
    if "-" in token:
        return _validate_range(token, field_name, lo, hi)
    return _validate_value(token, field_name, lo, hi)


def _validate_field(part: str, field_name: str, lo: int, hi: int) -> list[str]:
    """Return all validation errors for one cron field, in token order."""
    if part == "*":
        return []
    if part.startswith("*/"):
        error = _validate_step(part, field_name)
        return [error] if error else []

    errors: list[str] = []
    for token in part.split(","):
        error = _validate_token(token, field_name, lo, hi)
        if error:
            errors.append(error)
    return errors


def validate_cron(expr: str) -> list[str]:
    """Validate a 5-field cron expression. Returns list of errors (empty=valid)."""
    parts = expr.strip().split()
    if len(parts) != 5:
        return [f"Expected 5 fields, got {len(parts)}"]

    errors: list[str] = []
    fields = zip(parts, _FIELD_NAMES, _CRON_FIELD_RANGES, strict=True)
    for part, field_name, (lo, hi) in fields:
        errors.extend(_validate_field(part, field_name, lo, hi))
    return errors


def _cron_field_matches(field_expr: str, value: int, minimum: int = 0) -> bool:
    """Check if a value matches a single cron field expression."""
    if field_expr == "*":
        return True
    if field_expr.startswith("*/"):
        step = int(field_expr[2:])
        return value >= minimum and (value - minimum) % step == 0
    for token in field_expr.split(","):
        if "-" in token:
            a, b = token.split("-")
            if _cron_value(a) <= value <= _cron_value(b):
                return True
        elif _cron_value(token) == value:
            return True
    return False


def _cron_day_matches(dom: str, dow: str, dt: datetime) -> bool:
    """Match cron day fields with Sunday=0 and standard DOM/DOW semantics."""
    dom_matches = _cron_field_matches(dom, dt.day, 1)
    # datetime uses Monday=0; cron uses Sunday=0.
    dow_matches = _cron_field_matches(dow, (dt.weekday() + 1) % 7)
    if dom == "*" or dow == "*":
        return dom_matches and dow_matches
    return dom_matches or dow_matches


def cron_matches(expr: str, dt: datetime) -> bool:
    """Check if a datetime matches a cron expression."""
    parts = expr.strip().split()
    if len(parts) != 5:
        return False
    if validate_cron(expr):
        return False
    minute, hour, dom, month, dow = parts
    return (
        _cron_field_matches(minute, dt.minute)
        and _cron_field_matches(hour, dt.hour)
        and _cron_field_matches(month, dt.month, 1)
        and _cron_day_matches(dom, dow, dt)
    )
