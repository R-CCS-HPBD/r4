"""The line's review of itself, at least once a day (ADR-126 D-12).

On 2026-12-15 every improvement to the line came from a person reading its
journal and its worker records by hand: which outcome dominates, which task
is stuck on what, how long a model call takes, how many turns hit the time
limit. This module makes that reading a part of the line. It keeps one line
per finished attempt (a log: nothing decides from it), sums the last day,
and states findings by fixed rules: no model call.

The review is posted where a person looks (one standing issue) and a short
form of it is given to the planning seat, which may propose a task that
removes a recurring cause.
"""

from __future__ import annotations

import json
import statistics
import time
from collections import Counter
from typing import Any

from . import cleanup, health
from .config import Config
from .tasks import CONTRADICTION, PREMISE

LOG_NAME = "outcomes.jsonl"
#: The same outcome this often on one task: the task is stuck, not unlucky.
STUCK_AT = 3
#: A published change of at most this many added and removed lines is a
#: sliver: it still costs a work turn, a review, a pull-request CI run and a
#: merge (2026-12-21, maintainer: PR #3269 changed one line).
SLIVER_LINES = 10
#: A whole change larger than this multiple of its estimate is worth naming
#: to the planner, including when the attempt did not publish.
ESTIMATE_OVERRUN = 3
#: The share of the worker-hours below which the review says the workers wait.
IDLE_BELOW = 0.5
#: Refused proposals for one task's files that the review names.
HOLD_REFUSALS = 5
#: Million tokens a task may use without publishing before the review names it.
SINK_M_TOKENS = 50

#: Who has to change something for a failure not to come back.
PLANNING, WORK, LINE = "planning", "work", "line"
LAYERS = {
    PLANNING: "the task was already done, or its text was wrong",
    WORK: "the change did not pass its check, the gate or the review, or the turn did not finish",
    LINE: "the host, the model endpoint, git or GitHub",
}
_LINE_CODES = {
    *("head_moved", "push_refused", "pr_failed"),
    *("refs_changed", "measure_failed", "sandbox_off"),
}


def layer(kind: str, code: str, detail: str = "", *, fix: bool = False) -> str:
    """The layer a failed attempt belongs to; "" for one that published. A
    ``fix`` attempt works on a pull request that exists, so a turn that
    changed nothing there says nothing about the task's text."""
    if kind == "pr":
        return ""
    if kind == "infra" or code in _LINE_CODES:
        return LINE
    said_so = code == "review_rejected" and (CONTRADICTION in detail or PREMISE in detail)
    return PLANNING if said_so or (code == "no_change" and not fix) else WORK


def _number(value: Any) -> float:
    return float(value) if isinstance(value, (int, float)) else 0.0


def turn_facts(report: dict[str, Any]) -> dict[str, Any]:
    """What a worker report says about its turn, for the log."""
    usage = report.get("usage") or {}
    # A turn closed just before its limit, with a handoff, still used its time
    # up (ADR-134): counted with the ones that were cut off.
    out_of_time = "time_exhausted" in (report.get("issues") or [])
    return {
        "status": "timeout" if out_of_time else str(report.get("status") or ""),
        "seconds": _number(report.get("seconds")),
        "calls": _number(usage.get("llm_calls")),
        "tokens": _number(usage.get("total_tokens")),
        "lines": _number((report.get("diff_stat") or {}).get("insertions")),
        "removed": _number((report.get("diff_stat") or {}).get("deletions")),
        "continues": str(report.get("continues") or ""),
    }


def record(cfg: Config, entry: dict[str, Any]) -> None:
    """Append one finished attempt. A log that cannot be written is not a
    reason to stop the line."""
    try:
        cfg.state_dir.mkdir(parents=True, exist_ok=True)
        with (cfg.state_dir / LOG_NAME).open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"at": time.time(), **entry}) + "\n")
    except OSError:
        return


def _parsed(line: str) -> dict[str, Any] | None:
    try:
        found = json.loads(line)
    except ValueError:
        return None
    return found if isinstance(found, dict) else None


def rows(cfg: Config, hours: float, now: float | None = None) -> list[dict[str, Any]]:
    path, since = cfg.state_dir / LOG_NAME, (now or time.time()) - hours * 3600
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    found = (_parsed(line) for line in lines)
    return [row for row in found if row and _number(row.get("at")) >= since]


def others_on(cfg: Config, task: int, tests: tuple[str, ...]) -> list[int]:
    """The other tasks whose attempts of the last day failed on any of ``tests``."""
    found = [row for row in rows(cfg, 24) if set(tests) & set(row.get("tests") or ())]
    return sorted({int(row["task"]) for row in found if row.get("task") != task})


def _shared_tests(found: list[dict[str, Any]]) -> list[tuple[str, int]]:
    """The tests several tasks failed on, most tasks first."""
    pairs = {(name, row.get("task")) for row in found for name in row.get("tests") or ()}
    counted = Counter(name for name, _ in pairs)
    return [(name, n) for name, n in counted.most_common(5) if n >= 2]


def _pace(found: list[dict[str, Any]]) -> float:
    """Median seconds per model call over the turns that made any."""
    paces = [row["seconds"] / row["calls"] for row in found if row.get("calls")]
    return round(statistics.median(paces), 1) if paces else 0.0


def _count(found: list[dict[str, Any]], key: str, value: str) -> int:
    return len([row for row in found if row.get(key) == value])


def _model_row(mine: list[dict[str, Any]]) -> dict[str, Any]:
    tokens = sum(_number(row.get("tokens")) for row in mine)
    return {
        "attempts": len(mine),
        "published": _count(mine, "kind", "pr"),
        "timeouts": _count(mine, "status", "timeout"),
        "pace": _pace(mine),
        "tokens": round(tokens / 1e6, 1),
    }


def _by_model(found: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in found:
        groups.setdefault(str(row.get("model")), []).append(row)
    return {model: _model_row(groups[model]) for model in sorted(groups)}


def _layer_of(row: dict[str, Any]) -> str:
    """As logged; rows from before 2026-12-18 have only a kind and a code."""
    return str(row.get("layer") or layer(str(row.get("kind")), str(row.get("code"))))


def _overruns(found: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        row
        for row in found
        if _number(row.get("estimate")) > 0
        and _number(row.get("whole")) > ESTIMATE_OVERRUN * _number(row.get("estimate"))
    ]


def _held_counts(turns: list[dict[str, Any]]) -> Counter[int]:
    pairs = [pair for row in turns for pair in (row.get("held") or {}).items()]
    held: Counter[int] = Counter()
    for number, count in pairs:
        held[int(number)] += int(_number(count))
    return held


def _plan_sum(turns: list[dict[str, Any]], key: str) -> int:
    return sum(int(_number(row.get(key))) for row in turns)


def plan_facts(cfg: Config, hours: float, now: float | None = None) -> dict[str, Any]:
    """What the planning turns of the last ``hours`` yielded, and which open
    tasks' holds refused their proposals (``idle``: those in no lane)."""
    turns = [row for row in health.events(cfg, hours, now) if row.get("kind") == "plan"]
    return {
        "turns": len(turns),
        "filed": _plan_sum(turns, "filed"),
        "refused": _plan_sum(turns, "refused"),
        "held": _held_counts(turns),
        "idle": {int(number) for row in turns for number in row.get("idle") or ()},
    }


def spent(cfg: Config, task: int, hours: float = 30 * 24) -> tuple[int, float]:
    """The attempts a task has logged since its last pull request, and the
    million tokens they used."""
    mine = [row for row in rows(cfg, hours) if row.get("task") == task]
    last = max((n for n, row in enumerate(mine) if row.get("kind") == "pr"), default=-1)
    since = mine[last + 1 :]
    return len(since), sum(_number(row.get("tokens")) for row in since) / 1e6


def _sinks(found: list[dict[str, Any]]) -> list[tuple[Any, int, float]]:
    """Tasks that used many tokens and published nothing: (task, attempts, M tokens)."""
    done = {row.get("task") for row in found if row.get("kind") == "pr"}
    spent: dict[Any, list[float]] = {}
    for row in found:
        if row.get("task") not in done:
            spent.setdefault(row.get("task"), []).append(_number(row.get("tokens")))
    sinks = [(task, len(used), round(sum(used) / 1e6)) for task, used in spent.items()]
    return sorted((sink for sink in sinks if sink[2] >= SINK_M_TOKENS), key=lambda s: -s[2])


def summarize(cfg: Config, hours: float = 24, now: float | None = None) -> dict[str, Any]:
    found = rows(cfg, hours, now)
    failed = [row for row in found if row.get("kind") != "pr"]
    repeats = Counter((row.get("task"), str(row.get("code"))) for row in failed)
    return {
        "hours": hours,
        "attempts": len(found),
        "published": len(found) - len(failed),
        "codes": Counter(str(row.get("code")) for row in failed).most_common(),
        "layers": Counter(_layer_of(row) for row in failed),
        "stuck": [(task, code, n) for (task, code), n in repeats.most_common() if n >= STUCK_AT],
        "shared": _shared_tests(failed),
        "timeouts": _count(found, "status", "timeout"),
        "models": _by_model(found),
        "slivers": sum(map(_sliver, found)),
        "estimates": _estimates(found),
        "overruns": _overruns(found),
        "busy": sum(_number(row.get("seconds")) for row in found) / 3600,
        "capacity": cfg.limits.max_parallel * hours,
        "planning": plan_facts(cfg, hours, now),
        "sinks": _sinks(found),
    }


def _estimates(found: list[dict[str, Any]]) -> list[float]:
    """Changed lines of each published change over the planner's estimate."""
    sizes = [(_number(row.get("whole")), _number(row.get("estimate"))) for row in found]
    mine = [row.get("kind") == "pr" for row in found]
    return sorted(
        round(size / said, 1)
        for (size, said), ok in zip(sizes, mine, strict=True)
        if ok and size and said
    )


def _estimated(summary: dict[str, Any]) -> list[str]:
    """Estimates that are often far too low, said to the planner."""
    ratios = summary.get("estimates") or []
    low = sum(ratio > 2 for ratio in ratios)
    if low < 3 or low * 4 < len(ratios):
        return []
    return [
        f"{low} of {len(ratios)} published changes were more than twice their estimated `lines`: "
        "count the callers, the tests and the other components before you estimate."
    ]


def _overrun_finding(summary: dict[str, Any]) -> list[str]:
    found = summary.get("overruns", [])
    if not found:
        return []
    listed = []
    for row in found:
        estimate = _number(row.get("estimate"))
        whole = _number(row.get("whole"))
        listed.append(
            f"#{row.get('task')}: whole {whole:g} lines vs estimate {estimate:g} "
            f"({whole / estimate:.1f}x, `{row.get('code') or 'unknown'}`)"
        )
    return [
        "Tasks whose whole change exceeded 3x the planner estimate: "
        + "; ".join(listed)
        + ". Size similar tasks from these measured whole changes."
    ]


def _estimate_line(summary: dict[str, Any]) -> str:
    ratios = summary.get("estimates") or []
    if not ratios:
        return "Size against the planner's estimate: no published change had one."
    return (
        f"Size against the planner's estimate: median {statistics.median(ratios):g} times, "
        f"largest {ratios[-1]:g} times ({len(ratios)} published changes)."
    )


def _sliver(row: dict[str, Any]) -> bool:
    changed = _number(row.get("lines")) + _number(row.get("removed"))
    return row.get("kind") == "pr" and changed <= SLIVER_LINES


def _slivers(summary: dict[str, Any]) -> list[str]:
    """Too many published changes too small to be worth their CI runs, said
    to the planner (2026-12-21: 24 of 200 merged changes were at most ten
    lines, mostly one renamed phrase in one document each)."""
    small, published = summary.get("slivers", 0), summary["published"]
    if small < 3 or small * 5 < published:
        return []
    return [
        f"{small} of {published} published changes were at most {SLIVER_LINES} lines: each still "
        "cost a work turn, a review and CI runs. Put edits of one kind (names, wording, links, the "
        "same fix in several files) into one task that covers every file of that kind in its area."
    ]


def _dominant(summary: dict[str, Any]) -> list[str]:
    codes, failed = summary["codes"], summary["attempts"] - summary["published"]
    if not codes or codes[0][1] < 3 or codes[0][1] * 5 < failed * 2:
        return []
    code, count = codes[0]
    return [f"`{code}` is {count} of {failed} failed attempts: one cause, look there first."]


def _planning(summary: dict[str, Any]) -> list[str]:
    """The planner's own share, said to the planner. 2026-12-17: 31 of 63
    failed attempts changed nothing, nearly all for a premise that was false."""
    wrong, failed = summary["layers"][PLANNING], summary["attempts"] - summary["published"]
    if wrong < 3 or wrong * 10 < failed * 3:
        return []
    return [
        f"{wrong} of {failed} failed attempts were planning faults ({LAYERS[PLANNING]}): read the "
        "code as it is now, and what was merged since, before proposing a change to it."
    ]


def _limits(summary: dict[str, Any], cfg: Config) -> list[str]:
    said, attempts, late = [], summary["attempts"], summary["timeouts"]
    if late >= 2 and late * 10 >= attempts:
        limit = cfg.limits.worker_timeout_sec
        said.append(
            f"{late} of {attempts} work turns hit the time limit (`worker_timeout_sec = {limit}`): "
            "raise it, or the tasks are too large."
        )
    if attempts >= 8 and summary["published"] * 4 < attempts:
        said.append(
            f"Only {summary['published']} of {attempts} attempts were published: "
            "the failures below cost more than the work."
        )
    return said


def _models(summary: dict[str, Any]) -> list[str]:
    said = []
    for model, row in summary["models"].items():
        if row["pace"] >= 30:
            said.append(
                f"`{model}` took {row['pace']} s per model call (median): fewer turns at once, "
                "or share the work with another model (`work_models`)."
            )
    return said


def host_findings(cfg: Config) -> list[str]:
    said = []
    used = cleanup.inodes_used(cfg.cleanup.watch)
    if used >= 85:
        said.append(
            f"`{cfg.cleanup.watch}` has {used}% of its inodes in use: checks fail when it is full "
            "(`[cleanup]` in the configuration names what the line removes)."
        )
    swap = cleanup.swap_finding(cfg.cleanup.swap_watch_percent)
    if swap:
        said.append(
            f"{swap} The line does not touch them: ending a suspended process or restarting an "
            "idle tool is the maintainer's (`[cleanup] swap_watch_percent`, D-16d)."
        )
    return said


def findings(summary: dict[str, Any], cfg: Config) -> list[str]:
    """What the numbers say should be looked at, by fixed rules."""
    stuck = [
        f"Task #{task} ended `{code}` {count} times: its premise or its check may be wrong."
        for task, code, count in summary["stuck"]
    ]
    stuck += [
        f"`{name}` failed in {count} different tasks: look at the base, the host or the test itself."
        for name, count in summary["shared"]
    ]
    return [
        *host_findings(cfg),
        *_dominant(summary),
        *_planning(summary),
        *_slivers(summary),
        *_estimated(summary),
        *_overrun_finding(summary),
        *_limits(summary, cfg),
        *_models(summary),
        *stuck,
    ]


def _supply_line(summary: dict[str, Any]) -> str:
    plans, capacity = summary["planning"], summary["capacity"]
    share = f" ({summary['busy'] / capacity:.0%})" if capacity else ""
    return (
        f"Work turns ran {summary['busy']:.0f} of {capacity:.0f} worker-hours{share}. Planning: "
        f"{plans['turns']} turn(s), {plans['filed']} task(s) filed, {plans['refused']} proposal(s) "
        "refused."
    )


def _idle(summary: dict[str, Any]) -> list[str]:
    """Workers without work. 2026-12-26 to 28: ten workers were about a fifth
    busy, because one planning seat filed 36 to 74 tasks a day."""
    active = summary["attempts"] or summary["planning"]["turns"]
    if not active or summary["busy"] >= IDLE_BELOW * summary["capacity"]:
        return []
    return [
        f"{_supply_line(summary)} The line waits for tasks, not for workers: look at what "
        "planning was refused for, and at how many tasks a planning turn files."
    ]


def _holders(summary: dict[str, Any]) -> list[str]:
    plans = summary["planning"]
    idle = "it is in no lane, so nothing finishes it: name single files in it, or close it"
    busy = "plan around its files until it is merged"
    return [
        f"#{number} held the files of {count} refused proposals: "
        f"{idle if number in plans['idle'] else busy}."
        for number, count in plans["held"].most_common()
        if count >= HOLD_REFUSALS
    ]


def _sink_findings(summary: dict[str, Any]) -> list[str]:
    return [
        f"Task #{task} used {tokens} M tokens in {attempts} attempt(s) and published nothing: "
        "split it, or take it off the line."
        for task, attempts, tokens in summary["sinks"]
    ]


def line_findings(summary: dict[str, Any]) -> list[str]:
    """Findings about the line's supply of work and what it loses, for the
    review; the planning seat is told the holds themselves, before it plans."""
    return [*_idle(summary), *_holders(summary), *_sink_findings(summary)]


def _model_rows(summary: dict[str, Any]) -> list[str]:
    head = [
        "| Model | Attempts | Published | Time limit hit | s per call | M tokens |",
        "|---|---|---|---|---|---|",
    ]
    return head + [
        f"| `{model}` | {row['attempts']} | {row['published']} | {row['timeouts']} "
        f"| {row['pace']} | {row['tokens']} |"
        for model, row in summary["models"].items()
    ]


def _settings(cfg: Config) -> str:
    limits = cfg.limits
    shown = {
        "max_parallel": limits.max_parallel,
        "max_attempts": limits.max_attempts,
        "worker_timeout_sec": limits.worker_timeout_sec,
        "review_timeout_sec": limits.review_timeout_sec,
        "max_diff_lines": limits.max_diff_lines,
        "work_models": list(cfg.work_models) or [cfg.model],
    }
    return ", ".join(f"`{key} = {value}`" for key, value in shown.items())


def render(summary: dict[str, Any], cfg: Config) -> str:
    """The review as Markdown, for the standing issue and for a terminal."""
    said = [*line_findings(summary), *findings(summary, cfg)] or ["Nothing crossed a threshold."]
    codes = [f"- `{code}`: {count}" for code, count in summary["codes"]] or ["- none"]
    layers = [f"- {name} ({LAYERS[name]}): {summary['layers'][name]}" for name in LAYERS]
    return "\n".join(
        [
            f"## The last {summary['hours']:g} hours",
            "",
            f"{summary['attempts']} attempts, {summary['published']} published as pull requests.",
            "",
            "### Findings",
            "",
            *(f"- {line}" for line in said),
            "",
            "### Attempts that did not publish, by outcome",
            "",
            *codes,
            "",
            "### The same attempts, by who has to change something",
            "",
            *layers,
            "",
            "### By model",
            "",
            *_model_rows(summary),
            "",
            _estimate_line(summary),
            "",
            _supply_line(summary),
            "",
            f"Settings now: {_settings(cfg)}",
        ]
    )


def brief(summary: dict[str, Any], cfg: Config) -> str:
    """The findings alone, for the planning seat ("" when there are none)."""
    return "\n".join(f"- {line}" for line in findings(summary, cfg))
