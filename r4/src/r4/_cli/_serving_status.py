"""The serving part of ``r4 workflow status`` / ``watch`` / ``logs`` / ``show``
(slice 5c).

Pure text over a parsed :class:`r4.workflow_serving.ServingView`: the serve
badge of each DAG step, the serving table (its columns follow the terminal
width), the hint lines, the step list of a run whose describe is gone, the
``logs`` endpoint notes and the ``show --graph`` policy line. Every fact
(remaining times included) comes from the server; nothing here reads a clock.
"""

from __future__ import annotations

import math
import shutil
from typing import Any, Mapping, Sequence

from ..workflow_serving import (
    SEP,
    EndpointRow,
    ServingView,
    clean,
    endpoint_line,
    endpoint_state,
    error_line,
    extend_hint,
    fit,
    format_duration,
    glyph,
    keep_text,
    model_label,
    notice,
    release_text,
    step_badge,
    step_state,
    step_target,
    summary,
    time_text,
)

#: Terminal widths where the serving table changes shape.
WIDE = 100
MEDIUM = 70

_WIDE_COLUMNS = ("STATE", "MODEL", "REMAINING", "KEEP", "ORIGIN", "ENDPOINT", "STEPS")
_MEDIUM_COLUMNS = ("STATE", "MODEL", "REMAINING", "KEEP", "STEPS")

#: ``     └ serve: `` (the badge row under a DAG step) takes this many columns.
_BADGE_INDENT = 14

_FAILED_PHASES = frozenset({"routing_error", "gave_up"})


def terminal_width() -> int:
    """The terminal's columns (``COLUMNS``, else the tty, else 80)."""
    return shutil.get_terminal_size().columns


# ── the DAG badges ───────────────────────────────────────────────────────


def _step_key(step: Mapping[str, Any], index: int) -> str:
    """The key ``workflow_graph`` gives a step (its id, else name)."""
    return str(step.get("id") or step.get("name") or f"step-{index}")


def _badge_for(view: ServingView, step: Mapping[str, Any], width: int) -> str:
    """The serve badge of a definition step: by its name, else its id."""
    names = [str(step.get(attr) or "") for attr in ("name", "id")]
    badge_width = max(width - _BADGE_INDENT, 20)
    return next((step_badge(view, n, width=badge_width) for n in names if n in view.steps), "")


def step_badges(
    graph: Sequence[Mapping[str, Any]], view: ServingView | None, width: int
) -> dict[str, str] | None:
    """``{graph step key: serve badge}`` for the steps the view names; None
    when there is none (the DAG then prints today's bytes)."""
    if view is None or view.unavailable:
        return None
    badges = {
        _step_key(step, index): _badge_for(view, step, width) for index, step in enumerate(graph)
    }
    return {key: badge for key, badge in badges.items() if badge} or None


# ── the serving table ────────────────────────────────────────────────────


def _origin_cell(row: EndpointRow) -> str:
    """``shared`` for a shared row (its identifiers are not the run's)."""
    if row.visibility == "shared":
        return "shared"
    return row.origin or "-"


def _keep_cell(row: EndpointRow, with_origin: bool) -> str:
    """The keep word, then (when no ORIGIN column shows it) ``shared`` /
    ``reused``, then the release word: what the endpoint line suffixes say."""
    parts = [keep_text(row).removeprefix("keep:")]
    if not with_origin:
        parts += [
            "shared" if row.visibility == "shared" else "",
            "reused" if row.origin == "reused" else "",
        ]
    parts.append(release_text(row))
    return SEP.join(part for part in parts if part) or "-"


def _cells(row: EndpointRow, columns: Sequence[str]) -> dict[str, str]:
    state, word = endpoint_state(row)
    return {
        "STATE": f"{glyph(state)} {word}",
        "MODEL": model_label(row) or "-",
        "REMAINING": time_text(row) or "-",
        "KEEP": _keep_cell(row, "ORIGIN" in columns),
        "ORIGIN": _origin_cell(row),
        "ENDPOINT": row.job_id or "-",
        "STEPS": ", ".join(row.steps) or "-",
    }


def _columns_line(
    cells: Mapping[str, str], columns: Sequence[str], widths: Mapping[str, int]
) -> str:
    text = "  ".join(cells[col].ljust(widths[col]) for col in columns)
    return f"  {text}".rstrip()


def _table_lines(rows: Sequence[EndpointRow], columns: Sequence[str], width: int) -> list[str]:
    """A header and one line per row, each column as wide as its widest cell;
    a row's error goes on an indented line under it."""
    header = {col: col for col in columns}
    cells = [_cells(row, columns) for row in rows]
    widths = {col: max(len(c[col]) for c in [header, *cells]) for col in columns}
    lines = [fit(_columns_line(header, columns, widths), width)]
    for row, row_cells in zip(rows, cells):
        lines.append(fit(_columns_line(row_cells, columns, widths), width))
        lines.extend(_error_lines(row, width))
    return lines


def _error_lines(row: EndpointRow, width: int) -> list[str]:
    error = error_line(row, width=max(width - 4, 1))
    return [f"    {error}"] if error else []


def _two_line_rows(rows: Sequence[EndpointRow], width: int) -> list[str]:
    """Under 70 columns: the endpoint line, then origin, endpoint and steps."""
    lines: list[str] = []
    for row in rows:
        lines.append("  " + endpoint_line(row, width=max(width - 2, 1)))
        detail = [_origin_cell(row), row.job_id or "", f"steps: {', '.join(row.steps) or '-'}"]
        lines.append(fit("    " + SEP.join(part for part in detail if part), width))
        lines.extend(_error_lines(row, width))
    return lines


def serving_table_lines(view: ServingView, width: int) -> list[str]:
    """The endpoint rows: seven columns at 100+, five at 70-99, two lines
    per row below 70."""
    rows = list(view.endpoints)
    if not rows:
        return []
    if width >= WIDE:
        return _table_lines(rows, _WIDE_COLUMNS, width)
    if width >= MEDIUM:
        return _table_lines(rows, _MEDIUM_COLUMNS, width)
    return _two_line_rows(rows, width)


def as_of_run_end(view: ServingView) -> bool:
    """The run ended while a row it used may still serve (``keep:window`` or
    a pending release): the table is a snapshot from the run's end."""
    if not view.run_terminal:
        return False
    return any(row.keep == "window" or row.release == "pending" for row in view.endpoints)


def _title(view: ServingView, width: int) -> str:
    """``serving (2 endpoints · 1/2 ready · 1 hosted)``: the endpoint count
    and the ready count are over the same rows (hosted rows apart)."""
    served = sum(1 for row in view.endpoints if row.origin != "external")
    hosted = len(view.endpoints) - served
    parts = [
        f"{served} endpoint{'' if served == 1 else 's'}" if served else "",
        summary(view).removeprefix("serving "),
        f"{hosted} hosted" if hosted else "",
    ]
    tail = " (as of run end)" if as_of_run_end(view) else ""
    return fit(f"serving ({SEP.join(part for part in parts if part)}){tail}", width)


def serving_hint_lines(view: ServingView) -> list[str]:
    """``extend: …`` per full, live hard-deadline row; ``r4 endpoint list``
    when the table is a run-end snapshot. These lines are left uncut on
    purpose, wider than the terminal if need be: they are commands to copy,
    and a cut one would not run."""
    hints = [f"  {hint}" for hint in (extend_hint(row) for row in view.endpoints) if hint]
    if as_of_run_end(view):
        hints.append("  now: r4 endpoint list")
    return hints


def serving_step_lines(view: ServingView, width: int) -> list[str]:
    """Each serving step and its badge, for a run with no DAG to hang them
    on (an ad-hoc run, or ``--no-graph``)."""
    if not view.steps:
        return []
    pad = max(len(name) for name in view.steps)
    lines = ["serving steps"]
    for name in view.steps:
        lines.append(fit(f"  {name.ljust(pad)}  {step_badge(view, name)}", width))
    return lines


def serving_section(view: ServingView | None, width: int, *, dag_drawn: bool) -> list[str]:
    """The serving block under the status header and DAG: one notice line
    (an older server, an unavailable block), nothing for an empty block,
    else the table, its hints, and the step badges when no DAG shows them."""
    note = notice(view)
    if note:
        return [note]
    if view is None or view.empty:
        return []
    lines: list[str] = []
    if view.endpoints:
        lines += [_title(view, width), *serving_table_lines(view, width), *serving_hint_lines(view)]
    if not dag_drawn:
        lines += serving_step_lines(view, width)
    return lines


# ── logs and show ────────────────────────────────────────────────────────


def _failure_word(view: ServingView, step: str) -> str:
    """REFUSED (its row was refused), NO ROUTE or GAVE UP; "" otherwise."""
    entry = view.steps.get(step)
    if entry is None:
        return ""
    row = view.row(entry.endpoint)
    if row is not None and endpoint_state(row)[1] == "REFUSED":
        return "REFUSED"
    if entry.phase in _FAILED_PHASES:
        return (step_state(view, step) or ("", ""))[1]
    return ""


def endpoint_failure_note(view: ServingView | None, step: str) -> str:
    """``endpoint for <model>: NO ROUTE|GAVE UP|REFUSED[ · error: <error>]``
    for a step whose endpoint failed it; "" otherwise."""
    word = _failure_word(view, step) if view is not None else ""
    if view is None or not word:
        return ""
    entry = view.steps[step]
    row = view.row(entry.endpoint)
    note = f"endpoint for {step_target(view, step)}: {word}"
    error = error_line(row) if row is not None else ""
    return SEP.join(part for part in (note, error) if part)


def _seconds(value: Any) -> float | None:
    """A finite number from the payload; None for anything else (``NaN``
    and ``Infinity`` parse from JSON and would break ``int``)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def _endpoint_wait(step: Mapping[str, Any]) -> Mapping[str, Any]:
    """The step's wait facts. UMRS records them per model in
    ``extra["endpoint_wait"][<model>]`` (StepProgress.to_dict); a top-level
    ``endpoint_wait`` is read too, as a tolerance."""
    extra = step.get("extra")
    wait = extra.get("endpoint_wait") if isinstance(extra, Mapping) else None
    if not isinstance(wait, Mapping):
        wait = step.get("endpoint_wait")
    if not isinstance(wait, Mapping):
        return {}
    if "since" in wait:
        return wait
    return next((value for value in wait.values() if isinstance(value, Mapping)), {})


_WAITED = "waited for an endpoint (the step time includes the wait)"


def _gave_up_note(since: float, finished: Any) -> str:
    """A give-up ends the step, so its wait is ``finished_at - since``."""
    end = _seconds(finished)
    if end is None or end < since:
        return _WAITED
    return f"waited {format_duration(int(end - since))} for an endpoint"


def waited_note(step: Mapping[str, Any]) -> str:
    """How long a step waited for its endpoint, once the wait is over: a
    give-up's length, or (a resolved wait has no end time on the record)
    that the step time includes it. A wait still open reads ``waiting for an
    endpoint`` while the step runs; "" for anything else."""
    wait = _endpoint_wait(step)
    since = _seconds(wait.get("since"))
    if since is None:
        return ""
    if wait.get("gave_up") is True:
        return _gave_up_note(since, step.get("finished_at"))
    if wait.get("resolved") is True:
        return _WAITED
    running = str(step.get("status") or "").lower() == "running"
    return "waiting for an endpoint" if running else ""


def _text(value: Any) -> str:
    """A payload string, cleaned; "" for anything else."""
    return clean(value) if isinstance(value, str) else ""


def _policy_duration(value: Any) -> str:
    """A policy ``serve`` / ``lead``: seconds as ``2h00m``, a string as
    given; "" for a number that is not finite."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        seconds = _seconds(value)
        return "" if seconds is None else format_duration(int(seconds))
    return _text(value)


def _policy_target(step: Mapping[str, Any], block: Mapping[str, Any]) -> str:
    model, variant = _text(step.get("model")), _text(block.get("variant"))
    requires = [_text(r) for r in step.get("requires") or [] if _text(r)]
    if not model and requires:
        return f"any {'+'.join(requires)} model"
    return f"{model}/{variant}" if model and variant else model


def _start_text(block: Mapping[str, Any]) -> str:
    start = _text(block.get("start"))
    lead = _policy_duration(block.get("lead"))
    parts = [f"start:{start}" if start else "", f"lead:{lead}" if lead else ""]
    return " ".join(part for part in parts if part)


def endpoint_policy_text(step: Mapping[str, Any]) -> str:
    """``sam3.1 · serve:2h · start:after_gate lead:10m · keep:run`` for a
    describe step with an ``endpoint`` block; "" without one."""
    block = step.get("endpoint")
    if not isinstance(block, Mapping):
        return ""
    serve = _policy_duration(block.get("serve"))
    keep = _text(block.get("keep"))
    parts = [
        _policy_target(step, block),
        f"serve:{serve}" if serve else "",
        _start_text(block),
        f"keep:{keep}" if keep else "",
    ]
    return SEP.join(part for part in parts if part)


def policy_badges(graph: Sequence[Mapping[str, Any]]) -> dict[str, str] | None:
    """``{graph step key: policy line}`` for ``show --graph``; None when no
    step declares an ``endpoint`` block (today's bytes)."""
    badges = {_step_key(step, i): endpoint_policy_text(step) for i, step in enumerate(graph)}
    return {key: text for key, text in badges.items() if text} or None
