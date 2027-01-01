#!/usr/bin/env python3
"""Read the JSON status of one run on stdin and print how it stands.

Usage: r4 workflow status ID --json | run_state.py workflow

Prints one line: ``ok <status>``, ``failed <status>: <reason>`` or
``running <status>``. The kinds are workflow, loop, job and vision.
"""

from __future__ import annotations

import json
import sys
from typing import Any

GOOD = {"completed", "succeeded", "success", "done", "all_complete"}
BAD = {"failed", "failure", "error", "cancelled", "canceled"}


def _workflow_reason(record: dict[str, Any]) -> str:
    steps = [s.get("name") for s in record.get("steps") or [] if s.get("status") in BAD]
    return str(record.get("error") or "") or ("failed steps: " + ", ".join(map(str, steps)))


def _job_reason(record: dict[str, Any]) -> str:
    reasons = [str(a["exit_reason"]) for a in record.get("attempts") or [] if a.get("exit_reason")]
    return reasons[-1] if reasons else ""


def _loop_reason(record: dict[str, Any]) -> str:
    return str((record.get("metadata") or {}).get("error") or "")


def _loop_status(record: dict[str, Any], status: str) -> str:
    """A loop ends "stopped" both when it is done and when it was cut short;
    its phase and its recorded error tell which."""
    phase = str(record.get("phase") or "").lower()
    if status != "stopped":
        return status
    if phase in BAD:
        return phase
    return "failed" if _loop_reason(record) else "completed"


REASONS = {"workflow": _workflow_reason, "job": _job_reason, "loop": _loop_reason}


def verdict(kind: str, record: dict[str, Any]) -> str:
    """The one line for this record."""
    status = str(record.get("status") or "unknown").lower()
    if kind == "loop":
        status = _loop_status(record, status)
    if status in GOOD:
        return f"ok {status}"
    if status not in BAD:
        return f"running {status}"
    reason = REASONS.get(kind, lambda r: str(r.get("error") or ""))(record)
    return f"failed {status}: {' '.join(reason.split()) or 'no reason was recorded'}"


def main() -> int:
    try:
        record = json.load(sys.stdin)
    except ValueError:
        record = None
    print(
        verdict(sys.argv[1], record)
        if isinstance(record, dict)
        else "running but its status could not be read"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
