"""The line watching itself between its daily reviews (ADR-132, stage 1).

On 2026-12-20 a person found by hand, reading GitHub and the journal, that
merge trains kept ending red, that pull requests were opened faster than they
landed, that the breaker paused the line for tasks it had retried by itself,
and that a host service failed at every run. Each showed in numbers the line
could have read. This module keeps the few events the review does not (train
endings, merges, breaker trips, starts) and states symptoms by fixed rules,
without a model call. A symptom seen at two checks in a row is reported on one
standing issue, which the line closes when no symptom is left.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import Config

LOG_NAME = "events.jsonl"
STATE_NAME = "health.json"
LABEL = "autodev:health"
#: Hours over which publishing and merging are compared.
WINDOW_H = 2.0
#: Trains in a row that ended red.
RED_STREAK = 3
#: Breaker pauses in a day.
BREAKER_TRIPS = 2
#: Starts of the line in a day: each waits for running attempts to end.
STARTS = 12
#: A task blocked this long: its rewrite by the planning agent, or its person,
#: did not come (2026-12-20: two waited since the day before).
BLOCKED_SEC = 24 * 3600
#: The event log is cut to its last week when it grows past this.
_KEEP_BYTES = 2_000_000
_KEEP_SEC = 7 * 24 * 3600


def note(cfg: Config, kind: str, **data: Any) -> None:
    """Append one event. A log that cannot be written does not stop the line."""
    try:
        cfg.state_dir.mkdir(parents=True, exist_ok=True)
        path = cfg.state_dir / LOG_NAME
        with path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"at": time.time(), "kind": kind, **data}) + "\n")
        if path.stat().st_size > _KEEP_BYTES:
            _trim(path)
    except OSError:
        return


def _parsed(line: str) -> dict[str, Any] | None:
    try:
        row = json.loads(line)
    except ValueError:
        return None
    return row if isinstance(row, dict) else None


def _rows(path: Path) -> list[dict[str, Any]]:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    return [row for row in map(_parsed, text.splitlines()) if row]


def _trim(path: Path) -> None:
    since = time.time() - _KEEP_SEC
    kept = [row for row in _rows(path) if float(row.get("at") or 0) >= since]
    path.write_text("".join(json.dumps(row) + "\n" for row in kept), encoding="utf-8")


def events(cfg: Config, hours: float, now: float | None = None) -> list[dict[str, Any]]:
    """The events of the last ``hours``, oldest first."""
    since = (now or time.time()) - hours * 3600
    return [row for row in _rows(cfg.state_dir / LOG_NAME) if float(row.get("at") or 0) >= since]


@dataclass(frozen=True)
class Facts:
    """What the rules read: the day's events and the line as it stands."""

    day: list[dict[str, Any]]
    published: int
    open_prs: int
    max_open_prs: int
    ready: int
    running: int
    max_parallel: int
    failed_units: tuple[str, ...] = ()
    host: tuple[str, ...] = ()
    #: Each blocked task: its number, when the line first saw it blocked, and
    #: whether it waits to be written again (`blocked_since`).
    blocked: tuple[tuple[int, float, bool], ...] = ()
    now: float = 0.0

    def of(self, kind: str, hours: float = 24.0) -> list[dict[str, Any]]:
        since = (self.now or time.time()) - hours * 3600
        return [e for e in self.day if e.get("kind") == kind and float(e.get("at") or 0) >= since]


Symptom = tuple[str, str]


def _red_trains(f: Facts) -> Symptom | None:
    ends = f.of("train_end")[-RED_STREAK:]
    if len(ends) < RED_STREAK or not all(str(e.get("why")).startswith("red") for e in ends):
        return None
    named = ", ".join(f"#{e.get('train')}" for e in ends)
    return (
        "red-trains",
        f"The last {RED_STREAK} merge trains ended red ({named}): look at the members they "
        "share and at the base (ADR-130).",
    )


def _behind(f: Facts) -> Symptom | None:
    merged = len(f.of("merged", WINDOW_H))
    if f.published <= merged or f.open_prs * 5 < f.max_open_prs * 4:
        return None
    return (
        "landing-behind",
        f"{f.published} pull requests were published and {merged} merged in the last "
        f"{WINDOW_H:g} h, with {f.open_prs} open (`max_open_prs = {f.max_open_prs}`): "
        "landing does not keep up.",
    )


def _at_cap(f: Facts) -> Symptom | None:
    full = f.max_open_prs and f.open_prs >= f.max_open_prs
    if not full or not f.ready or f.running >= f.max_parallel:
        return None
    return (
        "open-pr-cap",
        f"{f.open_prs} pull requests are open (`max_open_prs = {f.max_open_prs}`): {f.ready} "
        f"ready tasks wait while {f.running} of {f.max_parallel} workers run.",
    )


def _breaker(f: Facts) -> Symptom | None:
    trips = f.of("breaker")
    if len(trips) < BREAKER_TRIPS:
        return None
    return (
        "breaker",
        f"The breaker paused the line {len(trips)} times in 24 h (last: {trips[-1].get('why')}).",
    )


def _starts(f: Facts) -> Symptom | None:
    starts = len(f.of("start"))
    if starts < STARTS:
        return None
    return (
        "restarts",
        f"The line started {starts} times in 24 h: before each start it waits until no "
        "attempt runs, and it starts none meanwhile.",
    )


def _units(f: Facts) -> Symptom | None:
    if not f.failed_units:
        return None
    named = ", ".join(f"`{unit}`" for unit in f.failed_units)
    return (
        "host-units",
        f"Failed services of this account on the host: {named} (`systemctl --user status "
        "<unit>`; repairing them is the maintainer's).",
    )


def _host(f: Facts) -> Symptom | None:
    return ("host", " ".join(f.host)) if f.host else None


def _blocked(f: Facts) -> Symptom | None:
    now = f.now or time.time()
    old = [(number, again) for number, since, again in f.blocked if now - since >= BLOCKED_SEC]
    if not old:
        return None
    named = ", ".join(f"#{n}" + (" (to be written again)" if again else "") for n, again in old)
    return (
        "blocked",
        f"{len(old)} task(s) blocked for more than a day: {named}. A task to be written "
        "again waits for the planning agent; any other waits for a person.",
    )


RULES: tuple[Callable[[Facts], Symptom | None], ...] = (
    _red_trains, _behind, _at_cap, _breaker, _starts, _units, _host, _blocked,
)  # fmt: skip


def symptoms(f: Facts) -> dict[str, str]:
    """Each symptom the rules find now, by key."""
    return dict(found for rule in RULES if (found := rule(f)))


def _state(cfg: Config) -> dict[str, Any]:
    try:
        found = json.loads((cfg.state_dir / STATE_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return found if isinstance(found, dict) else {}


def _keep(cfg: Config, state: dict[str, Any]) -> None:
    try:
        cfg.state_dir.mkdir(parents=True, exist_ok=True)
        (cfg.state_dir / STATE_NAME).write_text(json.dumps(state), encoding="utf-8")
    except OSError:
        return


def confirmed(cfg: Config, now: dict[str, str]) -> tuple[dict[str, str], list[str]]:
    """The symptoms to report (seen at this check and the one before, or
    already reported) and the reported ones that are gone. Kept in a file,
    so a restart neither reports again nor forgets."""
    state = _state(cfg)
    reported = set(state.get("reported") or [])
    before = set(state.get("seen") or []) | reported
    active = {key: text for key, text in now.items() if key in before}
    since = _since(state.get("since") or {}, active)
    _keep(cfg, {**state, "seen": sorted(now), "reported": sorted(active), "since": since})
    return active, sorted(reported - set(now))


def blocked_since(
    cfg: Config, blocked: dict[int, bool], now: float | None = None
) -> tuple[tuple[int, float, bool], ...]:
    """When the line first saw each task that is blocked now, by number, with
    whether it waits to be written again. Kept in the state file, so a restart
    does not start the clock again; a task no longer blocked is forgotten."""
    at = now or time.time()
    state = _state(cfg)
    before = state.get("blocked")
    before = before if isinstance(before, dict) else {}
    since = {str(n): float(before.get(str(n)) or at) for n in blocked}
    _keep(cfg, {**state, "blocked": since})
    return tuple((n, since[str(n)], blocked[n]) for n in sorted(blocked))


def _since(before: dict[str, float], active: dict[str, str]) -> dict[str, float]:
    """When each reported symptom was first reported."""
    return {key: float(before.get(key) or time.time()) for key in active}


def said(cfg: Config) -> str:
    """The text last posted, so a restart does not post it again."""
    return str(_state(cfg).get("said") or "")


def remember(cfg: Config, text: str) -> None:
    _keep(cfg, {**_state(cfg), "said": text})


def render(active: dict[str, str], cleared: list[str]) -> str:
    """The health issue's text."""
    lines = ["The development line checks its own symptoms by fixed rules (ADR-132)."]
    if active:
        lines += ["", "**Now:**", *(f"- `{key}`: {text}" for key, text in active.items())]
    if cleared:
        lines += ["", "**Gone since the last report:** " + ", ".join(f"`{k}`" for k in cleared)]
    if not active:
        lines += ["", "No symptom is left; the line closes this issue."]
    return "\n".join(lines)


def failed_units(run: Callable[[list[str]], Any]) -> tuple[str, ...]:
    """The account's failed systemd user units; none where systemd does not answer."""
    done = run(["systemctl", "--user", "--failed", "--plain", "--no-legend"])
    if not getattr(done, "ok", False):
        return ()
    return tuple(line.split()[0] for line in str(done.out).splitlines() if line.strip())


# ── diagnosis (ADR-132 D-3 to D-5) ──────────────────────────────────────────

#: A reported symptom is diagnosed once it has lasted this long.
DIAGNOSE_AFTER_SEC = 30 * 60
#: One diagnosis per symptom in this long (D-3); after it, the symptom is
#: diagnosed again with the earlier cause named (D-5).
DIAGNOSE_EVERY_SEC = 24 * 3600
REMEDIES = ("code", "config", "host", "none")


def due(cfg: Config, active: dict[str, str], now: float | None = None) -> str:
    """The first reported symptom that has lasted and was not diagnosed in
    the last day; "" when none is."""
    state, at = _state(cfg), now or time.time()
    since, done = state.get("since") or {}, state.get("diagnosed") or {}
    for key in active:
        lasted = at - float(since.get(key, at)) >= DIAGNOSE_AFTER_SEC
        last = float((done.get(key) or {}).get("at") or 0)
        if lasted and at - last >= DIAGNOSE_EVERY_SEC:
            return key
    return ""


def diagnosed(cfg: Config, key: str, cause: str, at: float | None = None) -> None:
    """Remember when a symptom was diagnosed, and as what (``at`` 0: not yet)."""
    state = _state(cfg)
    when = time.time() if at is None else at
    done = {**(state.get("diagnosed") or {}), key: {"at": when, "cause": cause}}
    _keep(cfg, {**state, "diagnosed": done})


def earlier(cfg: Config, key: str) -> str:
    """The cause an earlier diagnosis of this symptom named, if any."""
    return str(((_state(cfg).get("diagnosed") or {}).get(key) or {}).get("cause") or "")


def evidence(cfg: Config, key: str, journal: str) -> str:
    """What the diagnosing turn is given: the day's events, the journal's end,
    and an earlier diagnosis that did not clear the symptom (D-5)."""
    rows = "\n".join(json.dumps(row) for row in events(cfg, 24)[-60:])
    parts = [f"Events of the last day (newest last):\n```\n{rows or '(none)'}\n```"]
    if journal.strip():
        parts.append(f"The line's journal, last lines:\n```\n{journal[-12000:]}\n```")
    cause = earlier(cfg, key)
    if cause:
        parts.append(
            f"A diagnosis a day ago named this cause and the symptom stayed: {cause} "
            "Its remedy did not work, or was not applied: say which."
        )
    return "\n\n".join(parts)


def journal_tail(run: Callable[[list[str]], Any], lines: int = 300) -> str:
    """The end of the line's own journal; "" where systemd does not answer."""
    done = run(
        ["journalctl", "--user", "-u", "autodev", "-n", str(lines), "--no-pager", "-o", "cat"]
    )
    return str(done.out) if getattr(done, "ok", False) else ""


def _field(diagnosis: dict[str, Any], name: str) -> str:
    return str(diagnosis.get(name) or "").strip()


def _remedy_lines(remedy: str, diagnosis: dict[str, Any], filed: list[int]) -> list[str]:
    if remedy == "code" and filed:
        named = ", ".join(f"#{number}" for number in filed)
        return [f"**Remedy:** repair task(s) {named}, filed with `autodev:priority`."]
    if remedy == "code":
        return [
            "**Remedy:** a code change, but no task passed the line's checks: a person decides."
        ]
    if remedy == "config":
        change = _field(diagnosis, "change")
        return [
            "**Remedy:** a change of `ops/autodev/config.toml` for the maintainer:",
            f"```\n{change}\n```",
        ]
    if remedy == "host":
        command = _field(diagnosis, "command")
        return [
            "**Remedy:** on the host, for the maintainer (the line never runs it):",
            f"```\n{command}\n```",
        ]
    return ["**Remedy:** none needed: " + (_field(diagnosis, "note") or "it ends by itself.")]


def report(key: str, diagnosis: dict[str, Any], filed: list[int]) -> str:
    """The diagnosis as a comment on the health issue."""
    remedy = _field(diagnosis, "remedy")
    if remedy not in REMEDIES or not _field(diagnosis, "cause"):
        return f"Diagnosis of `{key}`: the turn gave no usable cause; it is tried again in a day."
    shown = [str(item) for item in (diagnosis.get("evidence") or [])][:8]
    lines = [f"**Diagnosis of `{key}`** (ADR-132 D-3): {_field(diagnosis, 'cause')}"]
    lines += ["", "**Evidence:**", *(f"- {item}" for item in shown)] if shown else []
    lines += ["", *_remedy_lines(remedy, diagnosis, filed)]
    note = _field(diagnosis, "note")
    return "\n".join(
        [
            *lines,
            *(["", f"*To tell another cause apart:* {note}"] if note and remedy != "none" else []),
        ]
    )
