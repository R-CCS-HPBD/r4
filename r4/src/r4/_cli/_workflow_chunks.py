"""What ``r4 workflow`` prints for a chunked selection (ADR-115 D-7, S8).

UMRS splits the selection and starts one run per chunk under a parent. The
CLI shows the split and the chunks as the server sends them and computes
neither. An older server sends no ``chunks``: every function then prints
nothing, and the command reads as for one run.
"""

from __future__ import annotations

from collections import Counter
from typing import Any, Mapping

_ENDED_BADLY = frozenset({"failed", "cancelled", "error"})
#: Most chunk sizes named in the plan's line; the rest are in its JSON.
_SHOWN_SIZES = 5


def chunks_of(answer: object) -> list[dict[str, Any]]:
    """The ``chunks`` rows of a server answer; [] for one run."""
    rows = answer.get("chunks") if isinstance(answer, Mapping) else None
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _runs(count: int) -> str:
    return f"{count} run" if count == 1 else f"{count} runs"


def plan_line(plan: Mapping[str, Any]) -> str:
    """How the signed plan splits its selection; "" when it does not."""
    manifest = plan.get("input_manifest")
    sizes = manifest.get("chunks") if isinstance(manifest, Mapping) else None
    if not isinstance(sizes, list) or not sizes:
        return ""
    shown = ", ".join(str(size) for size in sizes[:_SHOWN_SIZES])
    more = ", …" if len(sizes) > _SHOWN_SIZES else ""
    objects = sum(size for size in sizes if isinstance(size, int))
    return f"chunks       : {_runs(len(sizes))} for {objects} objects ({shown}{more})"


def _row(chunk: Mapping[str, Any]) -> str:
    from ..workflow_serving import clean

    index, items = clean(chunk.get("index", "-")), clean(chunk.get("items", "-"))
    status, run_id = clean(chunk.get("status", "-")), clean(chunk.get("execution_id", "-"))
    return f"  {index:>5}  {items:>7}  {status:<10}  {run_id}"


def chunk_lines(chunks: list[dict[str, Any]]) -> list[str]:
    """The count per status, then one line per chunk; [] for one run."""
    if not chunks:
        return []
    from ..workflow_serving import clean

    counts = Counter(clean(chunk.get("status", "-")) for chunk in chunks)
    summary = ", ".join(f"{count} {status}" for status, count in counts.items())
    header = f"  {'CHUNK':>5}  {'OBJECTS':>7}  {'STATUS':<10}  RUN"
    return [f"chunks       : {_runs(len(chunks))} ({summary})", header, *map(_row, chunks)]


def _urgency(chunk: Mapping[str, Any]) -> int:
    """0 for a chunk that failed or was cancelled, 1 for a running one, else 2."""
    status = chunk.get("status")
    return 0 if status in _ENDED_BADLY else 1 if status == "running" else 2


def cut_lines(chunks: list[dict[str, Any]], room: int, run_id: str) -> list[str]:
    """``chunk_lines`` in at most *room* lines: when the chunks do not fit,
    the failed, cancelled and running ones come first."""
    lines = chunk_lines(chunks)
    if len(lines) <= room:
        return lines
    if room < 3:
        # Never emit a chunk row or continuation without its header.
        return lines[: max(room, 0)]
    rows = max(room - 3, 0)  # the count, the header and the last line
    first = sorted(chunks, key=_urgency)[:rows]
    more = f"... {len(chunks) - rows} more (r4 workflow status {run_id} lists all)"
    return [*lines[:2], *map(_row, first), more]


def retry_lines(
    chunks: list[dict[str, Any]], parent_job_id: object, site: str | None = None
) -> list[str]:
    """The command that runs the failed and cancelled chunks again."""
    if not parent_job_id or not any(chunk.get("status") in _ENDED_BADLY for chunk in chunks):
        return []
    source = f"R4_SOURCE={site} " if site else ""
    return [f"run the failed chunks again: {source}r4 job reproduce {parent_job_id}"]


def exit_code(chunks: list[dict[str, Any]], parent_status: object) -> int:
    """1 when the parent of *chunks* failed or was cancelled; 0 for one run,
    whose commands keep their own rule."""
    return int(bool(chunks) and str(parent_status).lower() in _ENDED_BADLY)
