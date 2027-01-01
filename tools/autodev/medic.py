"""The line's medic (ADR-133): checks, diagnoses and repairs the line from outside.

The health check of ADR-132 runs inside the line's process: when the line is
down, hung or paused, nothing checks it, and its remedies are only reported.
On 2026-12-21/22 the breaker paused the line twice, the endpoint refused
requests over its parallel limit, worker turns looped until their time ran
out, the checkout refused to move for hours, and the line drained for a long
time; each was found by a person.

The medic is one pass of a separate command, run by a systemd user timer:
facts read without a model, symptoms by fixed rules, one read-only diagnosing
turn of the planning seat when a symptom is there, and a few bounded actions
its own code runs (never the model): end a breaker pause, restart the service,
move the line's checkout to its base, file repair tasks. Every pass that finds
something says so on one standing issue labelled ``autodev:medic``.
"""

from __future__ import annotations

import fcntl
import json
import logging
import re
import shutil
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import agents, cleanup, health, pipeline, planner, policy, retro, tasks
from .config import Config, RepoConfig
from .github import GitHub
from .gitops import Git
from .shell import Runner
from .turns import Attempt
from .turns import read as _attempt

LOG = logging.getLogger("autodev")
LABEL = "autodev:medic"
TITLE = "autodev: the line's medic"
STATE_NAME = "medic.json"
PREFIX = "ad-medic-"
KINDS = ("resume", "restart", "refresh", "task", "report")
BREAKER = "breaker:"

#: Starts in the last hour that make a running service count as down.
RESTARTS = 3
#: Journal quiet this long while work could start: the process may hang ...
SILENT_SEC = 20 * 60
#: ... and this long while attempts run.
SILENT_BUSY_SEC = 60 * 60
#: No attempt started this long while tasks are ready.
IDLE_SEC = 60 * 60
#: A drain (own code changed on the base) older than this is a symptom.
DRAIN_SEC = 2 * 3600
#: This many of the last attempts ended infra, error or timeout.
FAILING, OF_LAST = 5, 8
#: No pull request this long while at least ``WORKED`` attempts ended.
NO_OUTPUT_SEC, WORKED = 6 * 3600, 3
DISK_FREE_MIN, INODES_MAX, SWAP_MAX = 10, 90, 90
#: Worker records read for the loop statistic: the newest, of the last hours.
ATTEMPTS, ATTEMPT_HOURS = 8, 12

_DRAIN = "own code changed on the base branch: starting nothing new"
#: ``gitops.Git.fast_forward``'s refusal (a task's label move reads "task N: not moved to").
_REFUSED = re.compile(r"\S+ not moved to \S+/\S+: it (?:is not on|has local changes).*")
_STARTED = re.compile(r"task \d+: attempt \d+ started")
_WORKER = re.compile(r"^ad-\d+-\d+$")
_BAD_CODES = ("error", "timeout", "exhausted")

# ── facts ────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Facts:
    """What the rules read. Times are seconds since the epoch; 0 is unknown."""

    now: float
    state: str = ""
    restarts: int = 0
    active_since: float = 0.0
    journal_at: float = 0.0
    pause: dict[str, Any] | None = None
    drain_since: float = 0.0
    refused: str = ""
    last_start: float = 0.0
    ready: int = 0
    running: int = 0
    slots: int = 1
    outcomes: tuple[dict[str, Any], ...] = ()
    changes: str = ""
    behind: int = 0
    attempts: tuple[Attempt, ...] = ()
    disk_free: int = 100
    inodes: int = 0
    swap: int = 0
    tail: str = ""

    @property
    def reason(self) -> str:
        return str((self.pause or {}).get("reason") or "")

    @property
    def breaker(self) -> bool:
        return self.reason.startswith(BREAKER)


def _records(cfg: Config, now: float) -> list[Path]:
    """The newest worker records of attempts (not planning turns)."""
    since, found = now - ATTEMPT_HOURS * 3600, []
    for repo in cfg.repos.values():
        for report in (cfg.repo_dir(repo) / ".r4" / "workers").glob("ad-*/report.json"):
            stamp = report.stat().st_mtime
            if _WORKER.match(report.parent.name) and stamp >= since:
                found.append((stamp, report.parent))
    return [path for _, path in sorted(found)[-ATTEMPTS:]]


def attempts(cfg: Config, now: float) -> tuple[Attempt, ...]:
    return tuple(_attempt(path) for path in _records(cfg, now))


def stamp(text: str) -> float:
    """``Mon 2026-12-22 01:02:03 JST`` (systemd, local time) as epoch seconds."""
    words = text.split()
    if len(words) < 3:
        return 0.0
    try:
        return time.mktime(time.strptime(f"{words[1]} {words[2]}", "%Y-%m-%d %H:%M:%S"))
    except ValueError:
        return 0.0


def _line(raw: str) -> tuple[float, str] | None:
    """A ``short-unix`` journal line as (time, text)."""
    first, _, rest = raw.partition(" ")
    try:
        return float(first), rest
    except ValueError:
        return None


def last_at(lines: list[tuple[float, str]], pattern: re.Pattern[str], after: float = 0.0) -> float:
    """When the newest line matching ``pattern`` was written after ``after``; 0 if none."""
    found = [at for at, text in lines if at > after and pattern.search(text)]
    return found[-1] if found else 0.0


def refusal(lines: list[tuple[float, str]], after: float) -> str:
    """The newest fast-forward refusal the line logged since it started."""
    found = [m.group(0) for at, text in lines if at > after and (m := _REFUSED.search(text))]
    return found[-1][:300] if found else ""


def host_use(cfg: Config) -> tuple[int, int, int]:
    """Percent of disk free where the line works, /tmp inodes and swap used."""
    where = cfg.checkout if cfg.checkout.exists() else Path.home()
    usage = shutil.disk_usage(where)
    free = round(100 * usage.free / usage.total) if usage.total else 100
    return free, cleanup.inodes_used(cfg.cleanup.watch), cleanup.swap_used()


# ── symptoms ─────────────────────────────────────────────────────────────────

Symptom = tuple[str, str]


def _down(f: Facts) -> Symptom | None:
    if f.state in ("inactive", "failed"):
        return "down", f"The service is {f.state}."
    if f.restarts >= RESTARTS:
        return "down", f"The service started {f.restarts} times in the last hour."
    return None


def _quiet_too_long(f: Facts, quiet: float) -> bool:
    room = f.ready > 0 and f.running < f.slots
    return (room and quiet >= SILENT_SEC) or (f.running > 0 and quiet >= SILENT_BUSY_SEC)


def _silent(f: Facts) -> Symptom | None:
    if f.state != "active" or not f.journal_at or f.pause or f.drain_since:
        return None
    quiet = f.now - max(f.journal_at, f.active_since)
    if not _quiet_too_long(f, quiet):
        return None
    return (
        "silent",
        f"The service is active but wrote no journal line for {quiet / 60:.0f} min while "
        f"{f.ready} task(s) are ready and {f.running} run: it may hang.",
    )


def _breaker(f: Facts) -> Symptom | None:
    if not f.breaker:
        return None
    return "breaker", f"The line is paused by its breaker: {f.reason[len(BREAKER) :].strip()}"


def _young_drain(f: Facts) -> bool:
    return bool(f.drain_since) and f.now - f.drain_since < DRAIN_SEC


def _idle(f: Facts) -> Symptom | None:
    if f.state != "active" or not f.ready or f.running or f.pause or _young_drain(f):
        return None
    since = f.now - max(f.last_start, f.active_since)
    if since < IDLE_SEC:
        return None
    return "idle", f"No attempt started for {since / 60:.0f} min while {f.ready} task(s) are ready."


def _draining(f: Facts) -> Symptom | None:
    if not f.drain_since or _young_drain(f):
        return None
    hours = (f.now - f.drain_since) / 3600
    return (
        "draining",
        f"The line has drained for {hours:.1f} h (its own code changed on the base): it starts "
        "nothing new until no attempt runs, then restarts.",
    )


def _bad(row: dict[str, Any]) -> bool:
    return row.get("kind") == "infra" or bool({row.get("code"), row.get("status")} & {*_BAD_CODES})


def _failing(f: Facts) -> Symptom | None:
    last = list(f.outcomes[-OF_LAST:])
    bad = [row for row in last if _bad(row)]
    if len(bad) < FAILING:
        return None
    codes = Counter(str(row.get("code") or row.get("kind")) for row in bad)
    named = ", ".join(f"{code} {n}" for code, n in codes.most_common())
    text = f"{len(bad)} of the last {len(last)} attempts ended infra, error or timeout ({named})."
    return "failing", text + _looped(f)


def _looped(f: Facts) -> str:
    loops = [a.id for a in f.attempts if a.looping]
    if not loops:
        return ""
    return " Turns that looped (many tool calls, few distinct results, no edit): " + (
        ", ".join(loops) + "."
    )


def _no_output(f: Facts) -> Symptom | None:
    window = [row for row in f.outcomes if f.now - float(row.get("at") or 0) <= NO_OUTPUT_SEC]
    if len(window) < WORKED or any(row.get("kind") == "pr" for row in window):
        return None
    hours = NO_OUTPUT_SEC // 3600
    return "no_output", f"No pull request in {hours} h while {len(window)} attempts ended."


def _checkout(f: Facts) -> Symptom | None:
    if f.changes:
        return "checkout", f"The line's checkout has local changes: {f.changes[:200]}"
    if f.refused and f.behind:
        return "checkout", f"The line's checkout is {f.behind} commit(s) behind: {f.refused}"
    return None


def _host(f: Facts) -> Symptom | None:
    said = [
        *([f"{f.disk_free}% of the disk is free."] if f.disk_free < DISK_FREE_MIN else []),
        *([f"/tmp has {f.inodes}% of its inodes in use."] if f.inodes > INODES_MAX else []),
        *([f"Swap is {f.swap}% full."] if f.swap > SWAP_MAX else []),
    ]
    return ("host", " ".join(said)) if said else None


RULES: tuple[Callable[[Facts], Symptom | None], ...] = (
    _down, _silent, _breaker, _idle, _draining, _failing, _no_output, _checkout, _host,
)  # fmt: skip


def symptoms(f: Facts) -> dict[str, str]:
    """Each symptom the rules find, by key."""
    return dict(found for rule in RULES if (found := rule(f)))


# ── state ────────────────────────────────────────────────────────────────────


def load_state(cfg: Config) -> dict[str, Any]:
    found = agents.read_json(cfg.state_dir / STATE_NAME)
    return found if isinstance(found, dict) else {}


def save_state(cfg: Config, state: dict[str, Any]) -> None:
    try:
        cfg.state_dir.mkdir(parents=True, exist_ok=True)
        (cfg.state_dir / STATE_NAME).write_text(json.dumps(state), encoding="utf-8")
    except OSError:
        return


def _today(now: float) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(now))


def counted(state: dict[str, Any], kind: str, now: float) -> int:
    """How often ``kind`` was done today (UTC)."""
    day = state.get("count") or {}
    return int((day.get(_today(now)) or {}).get(kind) or 0)


def count(state: dict[str, Any], kind: str, now: float, n: int = 1) -> None:
    today = _today(now)
    done = (state.get("count") or {}).get(today) or {}
    state["count"] = {today: {**done, kind: int(done.get(kind) or 0) + n}}


def restarts(state: dict[str, Any], nrestarts: int, starts: int, now: float) -> int:
    """Starts of the service in the last hour: systemd's restart counter
    sampled at each pass, or the line's own start events, the larger."""
    kept = [s for s in state.get("samples") or [] if now - float(s[0]) <= 7200]
    state["samples"] = [*kept, [now, nrestarts]]
    hour = [int(n) for at, n in state["samples"] if now - float(at) <= 3600]
    return max(nrestarts - hour[0], starts, 0)


def _recent(cfg: Config, times: Any, now: float) -> list[float]:
    window = cfg.medic.escalate_within_hours * 3600
    return [float(at) for at in times or [] if now - float(at) <= window]


def _due(cfg: Config, key: str, acted: dict[str, list[float]], holding: set[str]) -> bool:
    after = cfg.medic.escalate_after
    return key not in holding and bool(after) and len(acted[key]) >= after


def escalate(cfg: Config, state: dict[str, Any], found: dict[str, str], now: float) -> list[str]:
    """The symptoms the medic now leaves to the maintainer: still there after
    it acted on them ``escalate_after`` times within ``escalate_within_hours``.
    Each is held (no action) for ``hold_hours``; a symptom that is gone starts
    its count again."""
    before = state.get("acted") or {}
    acted = {key: _recent(cfg, before.get(key), now) for key in found}
    holding = _holding(state, now)
    new = [key for key in found if _due(cfg, key, acted, set(holding))]
    for key in new:
        holding[key], acted[key] = now + cfg.medic.hold_hours * 3600, []
    state["acted"], state["held"] = acted, holding
    return new


def _holding(state: dict[str, Any], now: float) -> dict[str, float]:
    """The symptoms held from action, with when the hold ends."""
    found = {key: float(until) for key, until in (state.get("held") or {}).items()}
    return {key: until for key, until in found.items() if until > now}


def held(state: dict[str, Any], now: float) -> set[str]:
    return set(_holding(state, now))


# ── the hands of one pass ────────────────────────────────────────────────────


@dataclass
class Hands:
    """Everything a pass touches; tests replace each part."""

    cfg: Config
    runner: Runner
    gh: GitHub
    git: Git
    seats: agents.Seats | None = None
    clock: Callable[[], float] = time.time
    host: Callable[[Config], tuple[int, int, int]] = host_use
    diagnose: Callable[..., tuple[dict[str, Any], list[dict[str, str]], str]] | None = None

    def run(self, *argv: str, timeout: float = 120):
        return self.runner.run(list(argv), timeout=timeout)


def line_repo(cfg: Config) -> RepoConfig:
    """The repository whose clone is the line's checkout."""
    return next((r for r in cfg.repos.values() if r.path == "."), planner.home_repo(cfg))


def _service(h: Hands) -> dict[str, str]:
    props = ("-p", "ActiveState", "-p", "NRestarts", "-p", "ActiveEnterTimestamp")
    done = h.run("systemctl", "--user", "show", h.cfg.medic.service, *props)
    pairs = (line.partition("=") for line in done.out.splitlines()) if done.ok else ()
    return {key.strip(): value.strip() for key, _, value in pairs}


def _journal(h: Hands) -> list[tuple[float, str]]:
    argv = ("journalctl", "--user", "-u", h.cfg.medic.service, "--since", "-24h")
    done = h.run(*argv, "--no-pager", "-o", "short-unix", timeout=180)
    lines = [found for found in map(_line, done.out.splitlines()) if found] if done.ok else []
    return lines[-20000:]


def _labelled(h: Hands, label: str) -> int:
    found = h.gh.issues(h.cfg.queue, label)
    return len(found) if isinstance(found, list) else 0


def _checkout_state(h: Hands) -> tuple[str, int]:
    repo, where = line_repo(h.cfg), h.cfg.checkout
    status = h.git.run(where, "status", "--porcelain", "-uno", "--ignore-submodules=all")
    behind = h.git.run(where, "rev-list", "--count", f"HEAD..{repo.remote}/{repo.base}")
    number = behind.out.strip()
    return " ".join(status.out.split()), int(number) if number.isdigit() else 0


def _pause(cfg: Config, now: float) -> dict[str, Any] | None:
    """The PAUSE file as the line reads it; a timed one that ended is none."""
    if not cfg.pause_file.exists():
        return None
    data = agents.read_json(cfg.pause_file)
    if not isinstance(data, dict):
        return {"reason": f"unreadable or plain PAUSE file: {str(data)[:100]}"}
    until = data.get("until")
    if isinstance(until, (int, float)) and now >= until:
        return None
    return {"reason": str(data.get("reason") or "paused"), "until": until}


def _service_facts(h: Hands, state: dict[str, Any], now: float) -> dict[str, Any]:
    """The service's state; since when the line's process runs (systemd's
    stamp or the line's own start event, the later); its starts in the hour."""
    service = _service(h)
    events = health.events(h.cfg, 24, now)
    started = [float(e.get("at") or 0) for e in events if e.get("kind") == "start"]
    hour = len([at for at in started if now - at <= 3600])
    nrestarts = service.get("NRestarts", "0")
    return {
        "state": service.get("ActiveState", ""),
        "active_since": max([stamp(service.get("ActiveEnterTimestamp", "")), *started[-1:]]),
        "restarts": restarts(state, int(nrestarts) if nrestarts.isdigit() else 0, hour, now),
    }


def _journal_facts(h: Hands, since: float) -> dict[str, Any]:
    lines = _journal(h)
    return {
        "journal_at": lines[-1][0] if lines else 0.0,
        "drain_since": last_at(lines, re.compile(re.escape(_DRAIN)), since),
        "refused": refusal(lines, since),
        "last_start": last_at(lines, _STARTED),
        "tail": "\n".join(text for _, text in lines[-300:]),
    }


def look(h: Hands, state: dict[str, Any]) -> Facts:
    """The facts of this pass, without a model."""
    cfg, now = h.cfg, h.clock()
    service = _service_facts(h, state, now)
    changes, behind = _checkout_state(h)
    free, inodes, swap = h.host(cfg)
    return Facts(
        now=now,
        **service,
        **_journal_facts(h, service["active_since"]),
        pause=_pause(cfg, now),
        ready=_labelled(h, tasks.READY),
        running=_labelled(h, tasks.RUNNING),
        slots=cfg.limits.max_parallel,
        outcomes=tuple(retro.rows(cfg, 24, now)),
        changes=changes,
        behind=behind,
        attempts=attempts(cfg, now),
        disk_free=free,
        inodes=inodes,
        swap=swap,
    )


# ── diagnosis ────────────────────────────────────────────────────────────────


def _numbers(f: Facts) -> str:
    shown = {
        "service": f.state or "unknown",
        "restarts_last_hour": f.restarts,
        "journal_quiet_min": round((f.now - f.journal_at) / 60) if f.journal_at else None,
        "pause": f.pause,
        "draining_min": round((f.now - f.drain_since) / 60) if f.drain_since else None,
        "ready": f.ready,
        "running": f.running,
        "max_parallel": f.slots,
        "checkout_changes": f.changes,
        "checkout_behind": f.behind,
        "fast_forward_refusal": f.refused,
    }
    return json.dumps(shown, indent=1)


def _attempt_rows(f: Facts) -> str:
    rows = [
        f"- {a.id}: {a.status or '?'}, {a.calls} tool calls, {a.distinct} distinct results, "
        f"{a.edits} files changed" + (" (looped)" if a.looping else "")
        for a in f.attempts
    ]
    return "\n".join(rows) or "(none)"


def evidence(cfg: Config, f: Facts) -> str:
    """What the diagnosing turn is given, redacted."""
    outcomes = "\n".join(json.dumps(row) for row in f.outcomes[-12:]) or "(none)"
    events = "\n".join(json.dumps(row) for row in health.events(cfg, 24, f.now)[-40:])
    parts = [
        f"Facts:\n```json\n{_numbers(f)}\n```",
        f"Last attempts (outcomes.jsonl, newest last):\n```\n{outcomes}\n```",
        f"Worker records (`<repo>/.r4/workers/<id>/`):\n{_attempt_rows(f)}",
        f"Events of the last day (newest last):\n```\n{events or '(none)'}\n```",
        f"The line's journal, last lines:\n```\n{f.tail[-12000:] or '(none)'}\n```",
    ]
    return policy.redact("\n\n".join(parts))


def medic_text(cfg: Config, found: dict[str, str], said: str) -> str:
    names = ", ".join(f"`{name}` ({repo.slug})" for name, repo in sorted(cfg.repos.items()))
    allowed = ", ".join(f"`{kind}`" for kind in (*cfg.medic.actions, "report"))
    listed = "\n".join(f"- `{key}`: {text}" for key, text in found.items())
    return (
        f"{agents.prompt('medic')}\n\nRepository names: {names}\n"
        f"Actions the medic may take on this host now: {allowed}."
        f"\n\n## Symptoms\n\n{listed}\n\n## Evidence the medic gathered\n\n{said}"
    )


def actions_of(diagnosis: dict[str, Any]) -> list[str]:
    """The known action kinds the diagnosis asks for, in order, once each;
    an unknown kind is ignored."""
    asked = diagnosis.get("actions")
    items = asked if isinstance(asked, list) else []
    kinds = [str(item.get("kind")) for item in items if isinstance(item, dict)]
    return list(dict.fromkeys(kind for kind in kinds if kind in KINDS))


def _queued(h: Hands) -> tuple[list[str], list[tuple[int, tuple[str, ...]]]]:
    listed = h.gh.issues(h.cfg.queue, tasks.LABEL) or []
    titles = [str(item.get("title") or "") for item in listed]
    held_ = [(int(i["number"]), tasks.scope_of(str(i.get("body") or ""))) for i in listed]
    return titles, held_


def model_turn(
    h: Hands, f: Facts, found: dict[str, str]
) -> tuple[dict[str, Any], list[dict[str, str]], str]:
    """One read-only turn of the planning seat (ADR-133 D-3): its diagnosis,
    the repair tasks to file (only when it asks for ``task``, tried on the
    unchanged base like a plan's), and why it did not run ("" when it did)."""
    cfg = h.cfg
    queued, held_ = _queued(h)
    text = medic_text(cfg, found, evidence(cfg, f))

    def read(plan: Any, repo: RepoConfig, tree: Path) -> tuple[dict[str, Any], list]:
        got = plan.get("diagnosis") if isinstance(plan, dict) else None
        diagnosis = got if isinstance(got, dict) else {}
        if "task" not in actions_of(diagnosis):
            return diagnosis, []
        items = planner.proposals(plan, cfg, queued, planner.DOCTOR_TASKS, held_)
        return diagnosis, planner.tried(h.runner, repo, tree, items)[0]

    done, why = planner._turn(cfg, h.git, h.seats, PREFIX, text, read)
    diagnosis, items = done or ({}, [])
    return diagnosis, items, why


def _turn_due(cfg: Config, state: dict[str, Any], keys: list[str], now: float) -> str:
    """Why no turn runs now; "" when one may."""
    m = cfg.medic
    if counted(state, "turn", now) >= m.turns_per_day:
        return f"{m.turns_per_day} diagnosing turns today: the medic works without the model"
    last = state.get("diagnosed") or {}
    again = now - float(last.get("at") or 0) >= m.diagnose_every_min * 60
    if sorted(keys) == last.get("keys") and not again:
        return f"these symptoms were diagnosed less than {m.diagnose_every_min} min ago"
    return ""


# ── actions ──────────────────────────────────────────────────────────────────


@dataclass
class Pass:
    """What one pass found, was told and did."""

    found: dict[str, str]
    open: list[str] = field(default_factory=list)
    diagnosis: dict[str, Any] = field(default_factory=dict)
    items: list[dict[str, str]] = field(default_factory=list)
    why: str = ""
    done: list[tuple[str, str]] = field(default_factory=list)
    escalated: list[str] = field(default_factory=list)
    acted: bool = False

    @property
    def usable(self) -> bool:
        return bool(str(self.diagnosis.get("cause") or "").strip())


def _caps(cfg: Config) -> dict[str, int]:
    m = cfg.medic
    return {
        "resume": m.resume_per_day,
        "restart": m.restart_per_day,
        "refresh": m.refresh_per_day,
        "task": m.task_per_day,
    }


def _restart_refusal(h: Hands, f: Facts, p: Pass, state: dict[str, Any]) -> str:
    every = h.cfg.medic.restart_every_min
    if f.now - float(state.get("last_restart") or 0) < every * 60:
        return f"restarted less than {every} min ago"
    if f.running and not {"down", "silent"} & set(p.found):
        return "attempts run and the service answers: it drains by itself"
    return ""


def _guard(h: Hands, kind: str, f: Facts, p: Pass, state: dict[str, Any]) -> str:
    """Why ``kind`` is not done now; "" when it may be."""
    if kind == "restart":
        return _restart_refusal(h, f, p, state)
    return {
        "resume": "" if f.breaker else "no breaker pause stands",
        "refresh": "the checkout has local changes: a person's to look at" if f.changes else "",
        "task": "" if p.items else "no repair task passed the line's checks",
    }.get(kind, "")


def _resume(h: Hands, f: Facts, p: Pass, left: int) -> tuple[int, str]:
    if not (_pause(h.cfg, h.clock()) or {}).get("reason", "").startswith(BREAKER):
        return 0, "not done: the PAUSE file changed and is not the breaker's"
    h.cfg.pause_file.unlink(missing_ok=True)
    return 1, "the breaker's PAUSE file removed: the line starts work again"


def _restart(h: Hands, f: Facts, p: Pass, left: int) -> tuple[int, str]:
    done = h.run("systemctl", "--user", "restart", h.cfg.medic.service, timeout=300)
    if not done.ok:
        return 0, "failed: " + done.tail(300)
    return 1, f"`systemctl --user restart {h.cfg.medic.service}` done"


def _refresh(h: Hands, f: Facts, p: Pass, left: int) -> tuple[int, str]:
    cfg, repo = h.cfg, line_repo(h.cfg)
    h.git.fetch(cfg.checkout, repo.remote)
    h.git.fast_forward(cfg.checkout, repo.remote, repo.base)
    if _checkout_state(h)[1]:
        return 0, f"not moved: the checkout is not on {repo.base} or it changed"
    h.git.run(cfg.checkout, "submodule", "update", timeout=600)
    return 1, f"at {h.git.rev(cfg.checkout, 'HEAD')[:9]}, submodules at their recorded commits"


def _task(h: Hands, f: Facts, p: Pass, left: int) -> tuple[int, str]:
    model, numbers = h.cfg.seat_model("plan"), []
    for item in p.items[:left]:
        body = planner.issue_body(item, model)
        made = h.gh.create_issue(h.cfg.queue, item["title"], body, planner.issue_labels(True))
        numbers += [pipeline.pr_number(made.out.strip())] if made.ok else []
    named = ", ".join(f"#{n}" for n in numbers)
    return len(numbers), f"filed {named} with `autodev:priority`" if numbers else "none filed"


DO: dict[str, Callable[[Hands, Facts, Pass, int], tuple[int, str]]] = {
    "resume": _resume,
    "restart": _restart,
    "refresh": _refresh,
    "task": _task,
}


def act(
    h: Hands, kind: str, f: Facts, p: Pass, state: dict[str, Any], dry_run: bool = False
) -> str:
    """Do one action within its bounds; what came of it."""
    if kind not in h.cfg.medic.actions:
        return "not allowed here (`[medic] actions`)"
    left = _caps(h.cfg)[kind] - counted(state, kind, f.now)
    refused = "daily cap reached" if left <= 0 else _guard(h, kind, f, p, state)
    if refused or dry_run:
        return refused or "would be done (dry run)"
    n, said = DO[kind](h, f, p, left)
    if n:
        count(state, kind, f.now, n)
        p.acted = True
        if kind == "restart":
            state["last_restart"] = f.now
        health.note(h.cfg, "medic", action=kind, result=said)
    return said


def wanted(p: Pass) -> list[str]:
    """The actions of this pass: the diagnosis', or without one, a restart of
    a service that is down (D-5)."""
    if p.usable:
        return [kind for kind in actions_of(p.diagnosis) if kind != "report"]
    return ["restart"] if "down" in p.open else []


# ── report ───────────────────────────────────────────────────────────────────


def _field(p: Pass, name: str) -> str:
    return str(p.diagnosis.get(name) or "").strip()


def _fenced(title: str, text: str) -> list[str]:
    return ["", f"**{title}:**", f"```\n{text}\n```"] if text else []


def _maintainer(p: Pass, hold_hours: int) -> list[str]:
    lines = _fenced("Configuration change for the maintainer", _field(p, "change"))
    lines += _fenced(
        "On the host, for the maintainer (the medic never runs it)", _field(p, "command")
    )
    if p.escalated:
        named = ", ".join(f"`{key}`" for key in p.escalated)
        lines += [
            "",
            f"**Needs the maintainer:** {named} stayed after the medic acted on it twice; "
            f"no further action on it for {hold_hours} h.",
        ]
    return lines


def render(p: Pass, hold_hours: int) -> str:
    """The comment of one pass, short."""
    lines = ["**Symptoms:**", *(f"- `{key}`: {text}" for key, text in p.found.items())]
    if p.usable:
        lines += ["", f"**Cause:** {_field(p, 'cause')}"]
        shown = [str(item) for item in (p.diagnosis.get("evidence") or [])][:6]
        lines += [f"- {item}" for item in shown]
    elif p.why:
        lines += ["", f"**No diagnosis:** {p.why}"]
    if p.done:
        lines += ["", "**Actions:**", *(f"- `{kind}`: {said}" for kind, said in p.done)]
    return policy.redact("\n".join([*lines, *_maintainer(p, hold_hours)]))


def _issue(h: Hands, text: str) -> int:
    """Comment on the standing issue, or open it; its number (0: none)."""
    found = h.gh.issues(h.cfg.queue, LABEL)
    if found is None:
        return 0
    if found:
        number = int(found[0]["number"])
        h.gh.comment(h.cfg.queue, number, text)
        return number
    h.gh.ensure_label(h.cfg.queue, LABEL, "autodev: the line's medic (ADR-133)")
    made = h.gh.create_issue(h.cfg.queue, TITLE, text, [LABEL])
    return pipeline.pr_number(made.out.strip()) if made.ok else 0


def post(h: Hands, p: Pass, state: dict[str, Any]) -> None:
    """One comment for a pass that found something, unless it says what the
    last one said and did nothing."""
    text = render(p, h.cfg.medic.hold_hours)
    said = json.dumps([sorted(p.found), p.done, _field(p, "cause"), p.escalated, p.why])
    if said == state.get("said") and not p.acted:
        return
    state["said"] = said
    number = _issue(h, text)
    if number and p.escalated:
        h.gh.relabel(h.cfg.queue, number, [tasks.HOLD], [])


def _close(h: Hands) -> None:
    for found in h.gh.issues(h.cfg.queue, LABEL) or []:
        h.gh.close_issue(h.cfg.queue, int(found["number"]), "The medic found no symptom.")


# ── one pass ─────────────────────────────────────────────────────────────────


def _diagnosis(h: Hands, f: Facts, p: Pass, state: dict[str, Any], turn: bool) -> None:
    """Ask the model when a turn is due, else say why not."""
    p.why = _turn_due(h.cfg, state, p.open, f.now) if turn else "dry run: no turn"
    if p.why:
        return
    count(state, "turn", f.now)
    state["diagnosed"] = {"at": f.now, "keys": sorted(p.open)}
    ask = h.diagnose or model_turn
    p.diagnosis, p.items, p.why = ask(h, f, p.found)
    if not p.why and not p.usable:
        p.why = "the turn gave no usable cause"


def treat(h: Hands, f: Facts, state: dict[str, Any], dry_run: bool, turn: bool) -> Pass:
    """Escalate, diagnose and act on the symptoms of ``f``."""
    p = Pass(symptoms(f))
    p.escalated = escalate(h.cfg, state, p.found, f.now)
    p.open = [key for key in p.found if key not in held(state, f.now)]
    if p.open:
        _diagnosis(h, f, p, state, turn)
    p.done = [(kind, act(h, kind, f, p, state, dry_run)) for kind in wanted(p)]
    if p.acted:
        for key in p.open:
            state["acted"][key] = [*state["acted"].get(key, []), f.now]
    return p


def check(h: Hands, *, dry_run: bool = False, diagnose: bool = False) -> Pass | None:
    """One pass. None when nothing was to be treated (healthy, or a person's pause)."""
    state = load_state(h.cfg)
    f = look(h, state)
    if f.pause and not f.breaker:
        LOG.info("medic: paused by a person (%s): nothing done", f.reason)
        _keep(h, state, dry_run)
        return None
    if not symptoms(f):
        LOG.info("medic: healthy")
        if not dry_run:
            state.update(acted={}, said="", healthy_at=f.now)
            _close(h)
        _keep(h, state, dry_run)
        return None
    p = treat(h, f, state, dry_run, turn=diagnose or not dry_run)
    if not dry_run:
        post(h, p, state)
    _keep(h, state, dry_run)
    LOG.info("medic: %s; %s", ", ".join(p.found), "; ".join(f"{k}: {s}" for k, s in p.done))
    return p


def _keep(h: Hands, state: dict[str, Any], dry_run: bool) -> None:
    if not dry_run:
        save_state(h.cfg, state)


def hands(cfg: Config, runner: Runner) -> Hands:
    return Hands(cfg, runner, GitHub(runner), Git(runner), agents.Seats(cfg, runner))


def lock(cfg: Config):
    """One pass at a time; the handle keeps the lock, None when another holds it."""
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    handle = open(cfg.state_dir / "medic.lock", "w")  # noqa: SIM115 - held for the pass
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def main(cfg: Config, runner: Runner, *, dry_run: bool = False, diagnose: bool = False) -> int:
    """``medic [--dry-run [--diagnose]]``: one pass, printed; 1 when another runs."""
    if not cfg.medic.enabled:
        print("medic: switched off ([medic] enabled = false)")
        return 0
    held_lock = lock(cfg)
    if held_lock is None:
        print("medic: another pass holds the lock")
        return 1
    p = check(hands(cfg, runner), dry_run=dry_run, diagnose=diagnose)
    print(render(p, cfg.medic.hold_hours) if p else "medic: nothing to treat")
    return 0
