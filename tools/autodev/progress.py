"""Progress toward the first alpha release, as an issue twice a day.

The maintainer, 2026-12-20: "i want to see the progression status of the
entire development ... by progressive bars for summary. then summarized
text attached. this report need to be generated in issues twice a day at
least. the target is the first alpha release (complete the dev of current
plan)".

The measure is the design gap analysis (AGENTS.md: the distance to the
target is its ``D-nn`` rows): a row counts 1 when Implemented, a half when
Partial (or Consistent with its execution still absent), nothing when
Absent or Contradicts. The alpha is every row Implemented. Each report
keeps the statuses it saw in a hidden record, so the next one says what
moved without any state outside GitHub.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

#: Where the rows live, relative to the parent checkout.
GAP_DOC = "docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md"
LABEL = "autodev:progress"
TITLE = "Progress toward the alpha"
WEIGHT = {"Implemented": 1.0, "Partial": 0.5, "Consistent": 0.5, "Absent": 0.0, "Contradicts": 0.0}
#: The numbered sections that hold rows (§2 transport … §8 topology).
_SECTIONS = range(2, 9)
_HEADING = re.compile(r"^## (\d+)\. (.+)")
_ROW = re.compile(r"^\| *(D-\d+) *\|")
_RECORD = re.compile(r"<!-- autodev:progress ([\w:,.-]*) -->")
_WIDTH = 20


@dataclass(frozen=True)
class Row:
    id: str
    section: str
    title: str
    status: str


@dataclass
class Activity:
    """What the line did in the period, and what waits."""

    hours: int = 12
    merged: int | None = None
    closed: int | None = None
    queue: dict[str, int] = field(default_factory=dict)
    waiting: list[tuple[int, str]] = field(default_factory=list)


def _status(cell: str) -> str:
    plain = re.sub(r"[*_`]", "", cell).strip()
    return next((name for name in WEIGHT if plain.startswith(name)), "")


def _section_of(heading: re.Match[str]) -> str:
    """A numbered section's name when it holds gap rows, else ""."""
    return heading.group(2) if int(heading.group(1)) in _SECTIONS else ""


def _continues(line: str) -> bool:
    """A wrapped row's next line: text that starts no row and no heading."""
    return bool(line.strip()) and line[0] not in "|#"


def _joined(lines: list[str]) -> list[tuple[str, str]]:
    """Each row with its continuation lines, and the section it is in."""
    found: list[tuple[str, str]] = []
    section = ""
    for line in lines:
        heading = _HEADING.match(line)
        if heading:
            section = _section_of(heading)
        elif section and _ROW.match(line):
            found.append((section, line))
        elif section and found and _continues(line):
            found[-1] = (found[-1][0], found[-1][1] + " " + line)
    return found


def rows(text: str) -> list[Row]:
    """The gap rows, each once (a row listed in two sections counts in its
    first), with the status in its second-to-last cell."""
    seen: dict[str, Row] = {}
    for section, line in _joined(text.splitlines()):
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        status = _status(cells[-2]) if len(cells) >= 4 else ""
        if cells[0] not in seen and status:
            seen[cells[0]] = Row(cells[0], section, _short(cells[1]), status)
    return list(seen.values())


def _short(text: str, limit: int = 70) -> str:
    plain = re.sub(r"[*`]", "", text).strip()
    return plain if len(plain) <= limit else plain[: limit - 1].rstrip() + "…"


def score(found: list[Row]) -> float:
    return sum(WEIGHT[row.status] for row in found) / len(found) if found else 0.0


def bar(fraction: float) -> str:
    filled = round(max(0.0, min(1.0, fraction)) * _WIDTH)
    return "█" * filled + "░" * (_WIDTH - filled) + f" {fraction * 100:.0f} %"


def record(found: list[Row]) -> str:
    return "<!-- autodev:progress " + ",".join(f"{r.id}:{r.status}" for r in found) + " -->"


def previous(body: str) -> dict[str, str]:
    """The statuses a former report saw; empty when it kept none."""
    match = _RECORD.search(body or "")
    pairs = (item.split(":", 1) for item in (match.group(1).split(",") if match else []))
    return {pair[0]: pair[1] for pair in pairs if len(pair) == 2}


def changes(found: list[Row], before: dict[str, str]) -> list[tuple[Row, str]]:
    """Rows whose status differs from ``before``, with the old status."""
    return [(row, before[row.id]) for row in found if before.get(row.id, row.status) != row.status]


def _sections(found: list[Row]) -> list[tuple[str, list[Row]]]:
    order: dict[str, list[Row]] = {}
    for row in found:
        order.setdefault(row.section, []).append(row)
    return list(order.items())


def _count(found: list[Row], *names: str) -> int:
    return sum(1 for row in found if row.status in names)


def _table(found: list[Row]) -> list[str]:
    lines = ["| Section | Progress | Done | Partly | Open |", "|---|---|---:|---:|---:|"]
    for section, members in _sections(found):
        done, partly = _count(members, "Implemented"), _count(members, "Partial", "Consistent")
        lines.append(
            f"| {section} | `{bar(score(members))}` | {done} | {partly} | "
            f"{len(members) - done - partly} |"
        )
    return lines


def _moved(found: list[Row], before: dict[str, str], since: str) -> str:
    if not before:
        return "This is the first report: the next one says which rows moved."
    moved = changes(found, before)
    if not moved:
        return f"No row changed status since the last report ({since})."
    shown = "; ".join(f"{row.id} {old} → {row.status}" for row, old in moved[:12])
    return f"{len(moved)} row(s) changed since the last report ({since}): {shown}."


def _extremes(found: list[Row]) -> str:
    ranked = sorted(_sections(found), key=lambda item: score(item[1]))
    low, high = ranked[0], ranked[-1]
    return (
        f"Furthest from done: {low[0]} ({score(low[1]) * 100:.0f} %). "
        f"Closest: {high[0]} ({score(high[1]) * 100:.0f} %)."
    )


def _line(activity: Activity) -> str:
    def told(value: int | None) -> str:
        return "?" if value is None else str(value)

    lanes = ", ".join(f"{count} {name}" for name, count in activity.queue.items()) or "unknown"
    return (
        f"In the last {activity.hours} hours the line merged {told(activity.merged)} pull "
        f"request(s) and closed {told(activity.closed)} task(s). Queue now: {lanes}."
    )


def _waiting(activity: Activity) -> str:
    if not activity.waiting:
        return "Nothing waits for a person."
    shown = ", ".join(f"#{number} {_short(title, 60)}" for number, title in activity.waiting[:8])
    return f"{len(activity.waiting)} issue(s) wait for a person: {shown}."


def _open_rows(found: list[Row]) -> list[str]:
    still = [row for row in found if WEIGHT[row.status] == 0.0]
    if not still:
        return []
    return ["", "**Not started or contradicting the design:**", ""] + [
        f"- {row.id} ({row.status}): {row.title}" for row in still
    ]


def summary(found: list[Row], before: dict[str, str], since: str, activity: Activity) -> str:
    done = _count(found, "Implemented")
    partly = _count(found, "Partial", "Consistent")
    head = (
        f"**{score(found) * 100:.0f} % of the way to the alpha** (every design gap row "
        f"Implemented): {done} of {len(found)} rows done, {partly} partly, "
        f"{len(found) - done - partly} not started or contradicting the design."
    )
    return " ".join((head, _moved(found, before, since), _extremes(found), _line(activity)))


def render(
    found: list[Row],
    before: dict[str, str],
    since: str,
    activity: Activity,
    base: str,
    course: str = "",
) -> str:
    """The issue body: the overall bar, one bar per section, the summary."""
    lines = [
        f"**Overall** `{bar(score(found))}`",
        "",
        *_table(found),
        "",
        "## Summary",
        "",
        summary(found, before, since, activity),
        "",
        *([course, ""] if course else []),
        _waiting(activity),
        *_open_rows(found),
        "",
        f"Measured on `{base[:9]}` from `{GAP_DOC}`: a row counts 1 when Implemented, "
        "a half when Partial, nothing when Absent or Contradicts. Written by the "
        "development line every 12 hours; the newest report is the open one.",
        "",
        record(found),
    ]
    return "\n".join(lines) + "\n"


def lanes(issues: list[dict[str, Any]] | None, names: dict[str, str]) -> dict[str, int]:
    """How many open tasks are in each lane, by the lane's short name."""
    counts = dict.fromkeys(names.values(), 0)
    for issue in issues or []:
        labels = {str(label.get("name")) for label in issue.get("labels") or []}
        for label, short in names.items():
            counts[short] += label in labels
    return counts
