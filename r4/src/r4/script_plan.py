"""How a signed UMRS plan is recognised and shown (ADR-105 D-4).

The companion's approval card and ``r4 job plan`` print a script job's plan
with the same lines, from its signed values only.
"""

from __future__ import annotations

import json
from typing import Any

#: The value a signed field has when the arguments do not say, and its text.
_UNSAID: dict[str, tuple[Any, str]] = {
    "cpus": (None, "not determined"),
    "partition": (None, "not named (the script or Slurm decides)"),
    "account": (None, "not named (the script or Slurm decides)"),
    "attempt_seconds": (0, "not named (the script or Slurm decides)"),
    "max_wall_seconds": (0, "not determined"),
}
ESTIMATE_WARNING = (
    "WARNING: the job may use more than max_gpu_hours. The sbatch arguments do not "
    "bound its GPU hours, and #SBATCH lines in the script are not read."
)
CONTENT_NOTE = (
    "Approval covers the script's path and arguments, not its content: each attempt "
    "runs what the file holds when it is submitted."
)


def signed_plan_kind(signed: dict[str, Any]) -> str:
    """``workflow`` or ``script`` from what UMRS signed; '' for neither or both."""
    is_workflow = bool(signed.get("workflow_name"))
    is_script = signed.get("job_type") == "hpc_script"
    if is_workflow == is_script:
        return ""
    return "workflow" if is_workflow else "script"


def _shown(key: str, value: Any) -> str:
    unsaid, text = _UNSAID.get(key, (value, None))
    if text is not None and value == unsaid:
        return text
    shown = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    # A line break or a text-direction mark in an argument could fake a line.
    return shown if shown.isprintable() else json.dumps(value)


def script_plan_lines(signed: dict[str, Any]) -> list[str]:
    """One line per signed value, then what an approval does not cover."""
    lines = [f"  {key}: {_shown(str(key), signed[key])}" for key in sorted(signed)]
    if signed.get("estimate_complete") is not True:
        lines.append(ESTIMATE_WARNING)
    return [*lines, CONTENT_NOTE]
