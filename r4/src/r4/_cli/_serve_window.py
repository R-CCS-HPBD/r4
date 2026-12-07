"""Serving-window helpers for ``r4 endpoint`` and ``r4 up`` (ADR-122 Slice 3).

A ``--for`` window is a hard deadline on every site (UMRS #195; capped
sites also give a non-admin endpoint a default one): it starts at READY,
``r4 endpoint extend --by`` adds time up to the site ceiling, and the
status/list payloads carry ``hard_deadline``, ``serve_remaining_sec`` and
``serve_ceiling_at``. These helpers parse the durations and render the window;
the server owns every limit (the client never clamps).
"""

from __future__ import annotations

from argparse import ArgumentTypeError
from typing import Any

_DURATION_UNITS = {"s": 1, "m": 60, "h": 3600}
_DURATION_HINT = "use e.g. 90s, 30m, 2h or plain seconds"
# A sanity bound, not a policy: the server owns every serving limit. It only
# keeps an absurd value (e.g. 10**20 h) from reaching the server at all.
_DURATION_MAX_SEC = 30 * 24 * 3600


def parse_duration_sec(text: str) -> int:
    """``"30m"`` -> 1800, ``"2h"`` -> 7200, ``"90s"``/``"90"`` -> 90.

    An argparse ``type=``: a malformed or non-positive value raises
    ``ArgumentTypeError`` so argparse prints the usage line and exits 2.
    """
    raw = str(text or "").strip().lower()
    unit = raw[-1:] if raw[-1:] in _DURATION_UNITS else ""
    number = raw[: len(raw) - len(unit)]
    if not (number.isascii() and number.isdigit()) or int(number) <= 0:
        raise ArgumentTypeError(f"invalid duration {text!r}: {_DURATION_HINT}")
    seconds = int(number) * _DURATION_UNITS.get(unit, 1)
    if seconds > _DURATION_MAX_SEC:
        raise ArgumentTypeError(f"duration {text!r} is longer than 30 days")
    return seconds


def format_duration(seconds: int) -> str:
    """A compact remaining time: ``45s``, ``42m``, ``1h05m``."""
    seconds = max(int(seconds), 0)
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{seconds // 60}m"
    hours, rest = divmod(seconds, 3600)
    return f"{hours}h{rest // 60:02d}m"


def serve_remaining_cell(endpoint: dict[str, Any]) -> str:
    """The list-table suffix for a hard-deadline row ("" for any other row)."""
    if not endpoint.get("hard_deadline"):
        return ""
    remaining = endpoint.get("serve_remaining_sec")
    if remaining is None:
        return "window@ready"
    return f"{format_duration(remaining)} left"


def serve_window_lines(endpoint: dict[str, Any], instance_id: str) -> list[str]:
    """Status lines for a hard-deadline endpoint ([] for any other)."""
    if not endpoint.get("hard_deadline"):
        return []
    remaining = endpoint.get("serve_remaining_sec")
    if remaining is None:
        return ["  Serving window: starts when the endpoint is READY"]
    lines = [f"  Serving window: {format_duration(remaining)} left"]
    ceiling = endpoint.get("serve_ceiling_at")
    if ceiling:
        lines.append(f"  Ceiling: {ceiling}")
    lines.append(f"  Extend: r4 endpoint extend {instance_id} --by 30m")
    return lines


def extend_result_lines(response: dict[str, Any], instance_id: str) -> list[str]:
    """What ``r4 endpoint extend`` prints after a 200."""
    granted = int(response.get("granted_sec") or 0)
    lines = [f"Extended endpoint {instance_id} by {format_duration(granted)}"]
    lines.append(f"  Expires: {response.get('expires_at') or 'unknown'}")
    remaining = response.get("serve_remaining_sec")
    if remaining is not None:
        lines.append(f"  Serving window: {format_duration(remaining)} left")
    if response.get("serve_ceiling_at"):
        lines.append(f"  Ceiling: {response['serve_ceiling_at']}")
    return lines


def window_request_lines(response: dict[str, Any], serve_sec: int | None) -> list[str]:
    """What ``up --for`` adds when the reply does not show the window itself.

    A fresh provision answers ``provisioning`` with no endpoint record, so
    the asked window is named (it starts at READY). A ``ready`` reply carries
    the record (``hard_deadline`` is then a key): one without a deadline is a
    running endpoint the server reused, or a server that predates windows,
    and the asked window does not apply.
    """
    if serve_sec is None or response.get("hard_deadline"):
        return []
    if str(response.get("status", "")).lower() == "failed":
        return []
    if "hard_deadline" not in response:
        asked = format_duration(serve_sec)
        return [f"  Serving window: {asked}, starts when the endpoint is READY"]
    instance_id = response.get("instance_id") or response.get("job_id") or "<id>"
    return [
        f"  Note: --for {format_duration(serve_sec)} was not applied: this endpoint "
        "has no serving window (a running endpoint was reused, or the server "
        "predates windows).",
        f"  It serves until you stop it: r4 endpoint down {instance_id}",
    ]


#: Run parameter the platform reads for trigger-time endpoint overrides
#: (ADR-123 D-7; ``umrs_protocol.endpoint_policy.ENDPOINT_OVERRIDES_KEY``).
ENDPOINT_OVERRIDES_KEY = "endpoint_overrides"


def endpoint_overrides(serve_sec: int | None, keep_endpoints: bool) -> dict[str, Any] | None:
    """``--serve-for`` / ``--keep-endpoints`` as the run's override object.

    ``{"serve_sec": n}`` sets the window of every endpoint the run starts;
    ``{"keep": "window"}`` lets them serve to that window instead of
    stopping after the run. None when neither flag is given.
    """
    overrides: dict[str, Any] = {}
    if serve_sec is not None:
        overrides["serve_sec"] = int(serve_sec)
    if keep_endpoints:
        overrides["keep"] = "window"
    return overrides or None


def keep_result_lines(response: dict[str, Any], instance_id: str) -> list[str]:
    """What ``r4 endpoint keep`` prints after a 200 (ADR-123 D-5)."""
    run = response.get("started_by_run") or "a workflow run"
    lines = [f"Kept endpoint {instance_id}: it no longer stops when {run} ends"]
    remaining = response.get("serve_remaining_sec")
    if remaining is not None:
        lines.append(f"  Serving window: {format_duration(int(remaining))} left")
    if response.get("expires_at"):
        lines.append(f"  Expires: {response['expires_at']}")
    lines.append("  Stop it earlier with `r4 endpoint down`; add time with `r4 endpoint extend`.")
    return lines
