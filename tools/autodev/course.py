"""What still stands between the tree and the alpha, and what a planning turn
may propose beside it (ADR-126 D-32).

2026-12-19 to 2027-01-01: about 1,800 pull requests merged and no gap row
became Implemented. "At least half of the tasks carry a row id" was a
sentence in a prompt: 119 merged tasks of the last week named a row that was
already Implemented, 309 a feature the alpha does not count, and the rest
polished open rows whose missing piece stayed missing. So the missing pieces
are written down, each with an id, and the line counts.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

#: The list, relative to the parent checkout.
FILE = "docs/development/alpha-remaining.json"
#: Tasks of one planning turn that advance no slice.
OTHERS = 1
_ROW = re.compile(r"^(D-\d+)\b")


@dataclass(frozen=True)
class Course:
    """The open rows by what they wait for, and the slices of code left."""

    rows: dict[str, dict[str, Any]] = field(default_factory=dict)

    def slices(self) -> dict[str, dict[str, Any]]:
        every = (piece for row in self.rows.values() for piece in row.get("slices") or [])
        return {str(piece["id"]): piece for piece in every}

    def waiting(self, state: str) -> list[str]:
        return [name for name, row in self.rows.items() if row.get("state") == state]


def parse(text: str) -> Course:
    """The list; an empty course when it is missing or cannot be read, which
    switches the rule off rather than stopping the planner."""
    try:
        rows = json.loads(text)["rows"]
        course = Course(rows)
        course.slices()
    except (ValueError, KeyError, TypeError, AttributeError):
        return Course()
    return course


def read(checkout: Path) -> Course:
    try:
        return parse((checkout / FILE).read_text(encoding="utf-8"))
    except OSError:
        return Course()


def text(course: Course, repo: str = "") -> str:
    """The slices a planning turn picks from, for its own repository."""
    lines = [
        f"- `{name}` ({piece['repo']}, about {piece.get('lines', '?')} lines"
        + (f", after {', '.join(piece['after'])}" if piece.get("after") else "")
        + f"): {piece['title']}. Done when: {piece['done']}"
        for name, piece in course.slices().items()
        if not repo or piece["repo"] == repo
    ]
    return "\n".join(lines)


def _off_row(item: dict[str, Any], course: Course) -> str:
    """Why a task may not carry this row's id: nothing in the row waits for
    code, and no defect somebody hits is named."""
    row = _ROW.match(str(item.get("title") or "").strip())
    if not row or str(item.get("defect") or "").strip():
        return ""
    known = course.rows.get(row.group(1))
    if known is None:
        return f"{row.group(1)} is done: name in `defect` who hits what today, or leave it"
    if known.get("slices"):
        return f"{row.group(1)} needs its listed slices: name one in `slice`"
    return f"{row.group(1)} waits for no code ({known.get('state')}): {known.get('waits', '')}"


def _verdict(item: dict[str, Any], course: Course, others: int) -> tuple[bool, str]:
    """Whether the task is beside the slices, and why it is refused."""
    if str(item.get("slice") or "").strip() in course.slices() or item.get("replaces"):
        return False, ""
    why = _off_row(item, course)
    if not why and others >= OTHERS:
        why = f"only {OTHERS} task of a turn may advance no alpha slice"
    return True, why


def keep(plan: Any, course: Course, refused: dict[str, str]) -> Any:
    """The plan file without the tasks that lead away from the alpha."""
    items = plan.get("tasks") if isinstance(plan, dict) else None
    if not course.slices() or not isinstance(items, list):
        return plan
    kept: list[Any] = []
    others = 0
    for item in items:
        beside, why = _verdict(item, course, others) if isinstance(item, dict) else (False, "")
        if why:
            refused[str(item.get("title"))] = why
            continue
        others += beside
        kept.append(item)
    return {**plan, "tasks": kept}


def told(course: Course) -> str:
    """One sentence for the progress report."""
    if not course.rows:
        return ""
    counts = {state: course.waiting(state) for state in ("code", "decision", "live")}
    return (
        f"Of the open rows, {len(counts['code'])} still need code "
        f"({len(course.slices())} listed slices), {len(counts['decision'])} a decision "
        f"({', '.join(counts['decision']) or 'none'}), and {len(counts['live'])} only live steps "
        f"({', '.join(counts['live']) or 'none'})."
    )
