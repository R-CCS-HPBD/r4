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
    (0, 6),  # day of week (0=Sun in classic cron; we accept Python Mon=0 too)
]

_FIELD_NAMES = ["minute", "hour", "day_of_month", "month", "day_of_week"]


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
        a, b = int(bounds[0]), int(bounds[1])
    except ValueError:
        return f"{field_name}: non-numeric range '{token}'"
    if a < lo or b > hi or a > b:
        return f"{field_name}: range {a}-{b} out of bounds ({lo}-{hi})"
    return None


def _validate_value(token: str, field_name: str, lo: int, hi: int) -> str | None:
    """Validate one numeric cron token."""
    try:
        value = int(token)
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


def _cron_field_matches(field_expr: str, value: int) -> bool:
    """Check if a value matches a single cron field expression."""
    if field_expr == "*":
        return True
    if field_expr.startswith("*/"):
        step = int(field_expr[2:])
        return value % step == 0
    for token in field_expr.split(","):
        if "-" in token:
            a, b = token.split("-")
            if int(a) <= value <= int(b):
                return True
        elif int(token) == value:
            return True
    return False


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
        and _cron_field_matches(dom, dt.day)
        and _cron_field_matches(month, dt.month)
        and _cron_field_matches(dow, dt.weekday())
    )
