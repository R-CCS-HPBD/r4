"""The loop: read GitHub, tend pull requests, start attempts, refill the queue.

State lives in GitHub (issue labels and marker comments, pull requests) and
in git. What this process keeps in memory is only what it can lose: which
attempts are running now, a failure counter, and two timers.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import Counter
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import (
    agents,
    carry,
    cleanup,
    course,
    github,
    health,
    pipeline,
    planner,
    policy,
    progress,
    repair,
    retro,
    tasks,
    train,
)
from .config import CleanupConfig, Config, RepoConfig, may_merge_into
from .github import GitHub
from .gitops import Git
from .pipeline import Job, Outcome
from .shell import Runner

LOG = logging.getLogger("autodev")
EXIT_RESTART = 75
SELF_PATH = "tools/autodev"
_UPDATE_EVERY_SEC = 600
#: Characters of a kept change shown on its issue; GitHub takes 65,536 in a comment.
SHOWN_WORK = 50_000
#: Tasks one planning turn is asked to write again (it is shown the record
#: of each), and how much of each one's own text.
PLAN_RECORDS, RECORD_BODY = 6, 8_000
_LAND_EVERY_SEC = 120


@dataclass
class Snapshot:
    """What one tick read from GitHub. Built whole or not at all."""

    tasks: dict[int, tasks.Task]
    prs: dict[str, list[dict[str, Any]]]
    prs_today: int = 0
    merged_today: int = 0
    issues_today: int = 0
    tokens_today: int = 0
    plan_tokens_today: int = 0
    #: Pull requests ready to merge this tick, by repository, when that
    #: repository merges through a train (ADR-130).
    ready_prs: dict[str, list[dict[str, Any]]] = field(default_factory=dict)

    def ready(self) -> list[tasks.Task]:
        return tasks.by_priority([t for t in self.tasks.values() if tasks.READY in t.labels])

    def open_prs(self) -> int:
        return sum(len(found) for found in self.prs.values())


#: A pull request without an open task is looked at again after this long.
_LOOK_AGAIN_SEC = 1800
#: How often the line looks at the watched workflows of each base branch.
_BASE_WATCH_SEC = 300
#: Planning turns that may pass over a task they were asked to write again.
_PASSED_OVER = 2
_PREMISE_CLOSED = (
    "Closed: its premise does not hold, and the planning agent did not write it again. "
    "It may propose the work anew."
)
_GOES_ON = (
    "The planning agent did not write it again: attempts start again, from the change so far."
)
#: Times a pull request's checks are run again while they are only cancelled.
_RERUNS = 3


@dataclass
class Running:
    future: Future[Outcome]
    job: Job


@dataclass
class Memory:
    active: dict[int, Running] = field(default_factory=dict)
    plan: Future[tuple[list[dict[str, str]], str]] | None = None
    #: The tasks the running planning turn was asked to write again.
    plan_rewrites: tuple[int, ...] = ()
    #: Planning turns that were shown a task to write again and did not.
    passed_over: Counter[int] = field(default_factory=Counter)
    #: The running planning turn follows one whose proposals were all refused.
    plan_again: bool = False
    cleaning: Future[int] | None = None
    last_clean: float = 0.0
    #: The tasks of the attempts that ended without a pull request since the
    #: last one that published; 0 stands for a planning turn.
    failed: list[int] = field(default_factory=list)
    #: The same failures as the breaker weighs them (``_weight``).
    failed_weight: float = 0.0
    #: The weight of each attempt in ``failed``, kept when a trip trims it.
    failed_weights: list[float] = field(default_factory=list)
    #: Open tasks in no lane when the running planning turn began: nothing
    #: will finish them, so a hold of theirs lasts until someone lifts it.
    plan_idle: frozenset[int] = frozenset()
    #: The running planning turns of the further seats, by their repository,
    #: and when each last began (D-31c).
    extra_plans: dict[str, Future[Any]] = field(default_factory=dict)
    extra_last: dict[str, float] = field(default_factory=dict)
    #: Blocked tasks this run of the line retried by itself: their failures
    #: are the task's, not the line's, and do not count for the breaker
    #: (2026-12-20: five of them in a row paused the line after a restart).
    retried: set[int] = field(default_factory=set)
    trips: int = 0
    stuck_on: str = ""
    said_paused: str = ""
    last_plan: float = 0.0
    last_update: float = 0.0
    #: The tree of this tool's code the process started from.
    own_tree: str = ""
    #: The base branch has other code for this tool: start nothing, then restart.
    stale: bool = False
    #: When the base first had other code for this tool than this process runs.
    stale_since: float = 0.0
    #: How often the failed checks of a pull request's head were run again.
    reran: Counter[str] = field(default_factory=Counter)
    #: ``url@head`` of pull requests GitHub refused to merge, said once.
    land_failed: set[str] = field(default_factory=set)
    #: Red pull requests: "waits" for the base, or "done": brought up to date.
    refreshed: dict[str, str] = field(default_factory=dict)
    #: When each pull request without an open task was last looked at.
    looked: dict[str, float] = field(default_factory=dict)
    #: Failed runs of the base: run "again", or their repair "filed".
    base_runs: dict[int, str] = field(default_factory=dict)
    last_base_watch: float = 0.0
    #: Repositories whose base a watched workflow fails now (D-21e): no train
    #: is built on a red base.
    base_red: dict[str, bool] = field(default_factory=dict)
    #: Members of the last red train not yet cleared, per repository: the
    #: next train is the first half of them, and full trains wait until none
    #: is left (ADR-130 D-2, amended 2026-12-20: a bisection, no longer trains
    #: of one until a green train, which let the culprit ride on).
    train_suspects: dict[str, list[int]] = field(default_factory=dict)
    #: ``slug#number@head`` of pull requests a train found red that could not
    #: be brought up to date: left out until their head changes.
    train_skip: set[str] = field(default_factory=set)
    last_land: float = 0.0
    last_health: float = 0.0
    #: The running diagnosing turn and its symptom (ADR-132 D-3).
    doctor: Future[Any] | None = None
    doctor_key: str = ""
    last_ops: float = 0.0
    #: The operations repository has a newer installer or configuration.
    ops_stale: bool = False
    #: A tree of it this checkout could not move to: not tried again.
    ops_skip: str = ""


def today() -> str:
    return time.strftime("%Y-%m-%d", time.gmtime())


def tokens_today(cfg: Config, day: str, prefix: str = "ad-") -> int:
    """Tokens the line's workers reported today, from their measured records;
    ``prefix`` narrows it to one kind of turn (``ad-plan-``)."""
    total = 0
    for repo in cfg.repos.values():
        for path in (cfg.repo_dir(repo) / ".r4" / "workers").glob(f"{prefix}*/report.json"):
            report = agents.read_json(path)
            if isinstance(report, dict) and str(report.get("ended_at") or "").startswith(day):
                total += int((report.get("usage") or {}).get("total_tokens") or 0)
    return total


def _dated(items: list[dict[str, Any]], key: str, day: str) -> int:
    return sum(1 for item in items if str(item.get(key) or "").startswith(day))


#: What a failure of the work counts for the breaker, against one of the line.
WORK_WEIGHT = 1 / 3
#: Refused proposals in a day after which the line says so on the holding issue.
STARVED_AT = 10
_LANES = frozenset({tasks.READY, tasks.RUNNING, tasks.IN_PR, tasks.BLOCKED})


def _weight(outcome: Outcome) -> float:
    """A fault of the line (the host, the endpoint, git, GitHub) counts whole;
    a change that did not pass, or a task whose text was wrong, a third. The
    breaker asks whether the line is broken, and half of all attempts fail for
    their own reasons: replayed over the 2,804 attempts of 2026-12-15 to 28,
    equal weights tripped 183 times, 106 of them on such a failure, and each
    trip stops every start for 30 minutes or more; these weights trip 30
    times, 29 on a fault of the line. A fault that shows as failed checks
    everywhere still trips, after three times as many attempts."""
    line = retro.layer(outcome.kind, outcome.code, outcome.detail) == retro.LINE
    return 1.0 if line else WORK_WEIGHT


def _blocked(snap: Snapshot) -> dict[int, bool]:
    """The blocked tasks, each with whether it waits to be written again."""
    found = snap.tasks.values()
    return {t.number: tasks.REWRITE in t.labels for t in found if tasks.BLOCKED in t.labels}


def _unwinnable_reason(task: tasks.Task, comments: list[dict[str, Any]]) -> str:
    reason = tasks.unwinnable(comments)
    if task.replaces and reason.endswith("too large for one task"):
        return ""  # a replacement step is never split recursively
    return reason


class Supervisor:
    def __init__(self, cfg: Config, runner: Runner | None = None) -> None:
        self.cfg = cfg
        self.runner = runner or Runner()
        self.git = Git(self.runner)
        self.gh = GitHub(self.runner)
        self.seats = agents.Seats(cfg, self.runner)
        seats = max(1, cfg.limits.max_parallel) + max(1, cfg.limits.plan_seats)
        self.pool = ThreadPoolExecutor(max_workers=seats)
        self.mem = Memory()

    # ── pause and breaker ───────────────────────────────────────────────────

    def pause(self, reason: str, minutes: int = 0) -> None:
        until = time.time() + minutes * 60 if minutes else None
        self.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        self.cfg.pause_file.write_text(json.dumps({"reason": reason, "until": until}) + "\n")
        LOG.warning("paused: %s", reason)

    def paused(self) -> str:
        """Why the line is paused; "" when it runs. A timed pause ends itself."""
        data = agents.read_json(self.cfg.pause_file)
        if data is None:
            return "paused (unreadable PAUSE file)" if self.cfg.pause_file.exists() else ""
        until = data.get("until") if isinstance(data, dict) else None
        if isinstance(until, (int, float)) and time.time() >= until:
            self.cfg.pause_file.unlink(missing_ok=True)
            return ""
        return str(data.get("reason") if isinstance(data, dict) else data) or "paused"

    def _cooldown(self) -> int:
        """Minutes to wait after this trip: doubled each time in a row, capped."""
        limits = self.cfg.limits
        doubled = limits.breaker_cooldown_min * 2 ** min(self.mem.trips - 1, 10)
        return max(
            1, min(doubled, max(limits.breaker_max_cooldown_min, limits.breaker_cooldown_min))
        )

    def _status_issue(self, why: str, detail: str, minutes: int) -> None:
        """One open issue says the line is stuck; a new reason adds a comment."""
        found = self.gh.issues(self.cfg.queue, tasks.STATUS)
        if found is None or self.mem.stuck_on == why:
            return
        self.mem.stuck_on = why
        fenced = f"\n\n```\n{policy.redact(detail)[-2000:]}\n```" if detail.strip() else ""
        text = (
            f"The development line stopped starting work: **{why}**{fenced}\n\n"
            f"It tries again by itself, first after {minutes} minutes and then less often. "
            "This issue is closed by the line when it publishes a pull request again."
        )
        if not found:
            self.gh.ensure_label(self.cfg.queue, tasks.STATUS, "autodev (ADR-126)")
            self.gh.create_issue(
                self.cfg.queue,
                "autodev is stuck and needs a person",
                text,
                [tasks.STATUS, tasks.HOLD],
            )
        elif why not in str(found[0].get("body")):
            self.gh.comment(self.cfg.queue, int(found[0]["number"]), text)

    def stuck(self, why: str, detail: str = "") -> None:
        """Pause with a growing cooldown and say so where a person will see it."""
        self.mem.trips += 1
        health.note(self.cfg, "breaker", why=why)
        minutes = self._cooldown()
        self.pause(f"breaker: {why}", minutes)
        self._status_issue(why, detail, minutes)

    def _recovered(self) -> None:
        """A pull request was published: the line works. A breaker pause ends
        with it, also one written before a restart (the count of trips does
        not outlive the process; the pause file does)."""
        self.mem.failed, self.mem.failed_weights, self.mem.failed_weight = [], [], 0.0
        held = self.paused().startswith("breaker:")
        if held:
            self.cfg.pause_file.unlink(missing_ok=True)
        if not (self.mem.trips or held):
            return
        self.mem.trips, self.mem.stuck_on = 0, ""
        for found in self.gh.issues(self.cfg.queue, tasks.STATUS) or []:
            self.gh.close_issue(
                self.cfg.queue, int(found["number"]), "The line published a pull request again."
            )

    def _count(self, outcome: Outcome, number: int = 0) -> None:
        """The breaker. It asks whether the line is broken, not whether a
        task is: failures of fewer than ``breaker_tasks`` different tasks
        trip it only after three times as many (2026-12-16: two tasks that
        could not pass paused a working line for 19 minutes)."""
        if outcome.kind == pipeline.PR:
            self.mem.retried.discard(number)
            self._recovered()
            return
        if number in self.mem.retried:
            return
        if self.paused().startswith("breaker:"):
            return
        limits, failed = self.cfg.limits, self.mem.failed
        failed.append(number)
        self.mem.failed_weights.append(_weight(outcome))
        self.mem.failed_weight += self.mem.failed_weights[-1]
        spread = len(set(failed)) >= min(limits.breaker_tasks, limits.breaker_failures)
        # A whisker under the limit is the limit: thirds do not add up exactly.
        if self.mem.failed_weight + 1e-9 >= limits.breaker_failures * (1 if spread else 3):
            why = (
                f"{len(failed)} attempts on {len(set(failed))} task(s) in a row ended "
                f"without a pull request (last: {outcome.code})"
            )
            del failed[: len(failed) - limits.breaker_failures + 1]
            del self.mem.failed_weights[: len(self.mem.failed_weights) - len(failed)]
            self.mem.failed_weight = sum(self.mem.failed_weights)
            self.stuck(why, outcome.detail)

    def fit(self) -> bool:
        """False, after pausing, when this host cannot run a worker turn. Asked
        at the start and after any failure, so an environment fault costs no
        attempt and writes nothing on a task."""
        why = self.seats.probe()
        if why:
            self.stuck("this host cannot run a worker turn", why)
        return not why

    # ── reading GitHub ──────────────────────────────────────────────────────

    def _tool_prs(self, repo: RepoConfig, since: str = "") -> list[dict[str, Any]] | None:
        """The line's own: the open ones, or those changed ``since`` a day."""
        found = self.gh.prs_of_day(repo.slug, since) if since else self.gh.prs(repo.slug)
        if found is None:
            return None
        return [
            pr for pr in found if str(pr.get("headRefName") or "").startswith(repo.branch_prefix)
        ]

    def snapshot(self) -> Snapshot | None:
        """None when any read failed: a tick never acts on half a picture."""
        day = today()
        issues = self.gh.issues(self.cfg.queue, tasks.LABEL)
        created = self.gh.issues(
            self.cfg.queue, tasks.LABEL, state="all", search=f"created:>={day}"
        )
        if issues is None or created is None:
            return None
        default = planner.home_repo(self.cfg).name
        snap = Snapshot(
            tasks={int(item["number"]): tasks.from_issue(item, default) for item in issues},
            prs={},
            issues_today=len(created),
            tokens_today=tokens_today(self.cfg, day),
            plan_tokens_today=tokens_today(self.cfg, day, "ad-plan-"),
        )
        for repo in self.cfg.repos.values():
            opened = self._tool_prs(repo)
            recent = self._tool_prs(repo, since=day)
            if opened is None or recent is None:
                return None
            snap.prs[repo.name] = opened
            snap.prs_today += _dated(recent, "createdAt", day)
            snap.merged_today += _dated(recent, "mergedAt", day)
        return snap

    # ── issue bookkeeping ───────────────────────────────────────────────────

    def _mark(self, number: int, mark: str, attrs: str, text: str) -> None:
        self.gh.comment(self.cfg.queue, number, f"{mark} {attrs} -->\n{policy.redact(text)}")

    def _move(self, number: int, to: str) -> None:
        states = [tasks.READY, tasks.RUNNING, tasks.IN_PR, tasks.BLOCKED]
        gone = [name for name in states if name != to]
        if to != tasks.BLOCKED:
            gone.extend([tasks.REWRITE, tasks.GRAPH, tasks.GRAPH_HOLD, tasks.ACTIVATE])
        done = self.gh.relabel(self.cfg.queue, number, [to], gone)
        if not done.ok:
            LOG.warning("task %s: not moved to %s: %s", number, to, done.tail(300))

    def ensure_labels(self) -> None:
        """Create the line's labels the queue does not have yet. GitHub
        refuses to remove a label that does not exist, and the rest of that
        edit with it (2026-12-16: ``autodev:rewrite`` was new and missing, so
        published tasks stayed ready and were started again)."""
        self._ensure_in(self.cfg.queue, tasks.ALL_LABELS)
        # The hold and the land label of a repository that lands ready pull
        # requests (D-26): there, not only in the queue (found 2026-12-18).
        for repo in self.cfg.repos.values():
            if repo.land_ready:
                self._ensure_in(repo.slug, (tasks.HOLD, tasks.LAND))

    def _ensure_in(self, slug: str, names: tuple[str, ...]) -> None:
        have = self.gh.labels(slug)
        for name in names if have is not None else ():
            if name not in have:
                self.gh.ensure_label(slug, name, "autodev (ADR-126)")

    def block(self, number: int, why: str) -> None:
        self._move(number, tasks.BLOCKED)
        self._mark(number, tasks.NOTE_MARK, "blocked", f"Blocked, needs a person: {why}")
        LOG.warning("task %s blocked: %s", number, why)

    def _give_up(self, task: tasks.Task, why: str, *, published: bool, graph: bool = False) -> None:
        """A task that published did what it says: its text is not the fault,
        and it is neither written again nor closed (2026-12-16: tasks 1284
        and 1287 were, for a base branch that was red)."""
        if published and self._merged_and_done(task):
            return
        if published:
            self.block(task.number, f"it published, but its pull request does not pass ({why})")
        else:
            self._show_work(task)
            self.rewrite(task.number, why, graph=graph)

    def _merged_and_done(self, task: tasks.Task) -> bool:
        """The last attempt found nothing to change and a pull request of the
        task is merged: the work is done, and the issue is closed instead of
        blocked (2026-12-28, #4808: UMRS#483 merged; three attempts then said
        "already present")."""
        comments = self.gh.comments(self.cfg.queue, task.number)
        if tasks.outcomes(comments)[-1:] != ["no_change"]:
            return False
        merged = next(
            (u for u in tasks.pr_urls(comments) if (self.gh.pr_view(u) or {}).get("mergedAt")), ""
        )
        if merged:
            self.gh.close_issue(
                self.cfg.queue,
                task.number,
                f"Done: merged with {merged}; nothing is left to change.",
            )
            LOG.info("task %s: closed, merged with %s and nothing left", task.number, merged)
        return bool(merged)

    def _show_work(self, task: tasks.Task) -> None:
        """Put the change kept so far on the issue: the planner cuts it into
        steps, and the workers of the steps start from it (D-29b)."""
        patch = carry.Carry(self.cfg.state_dir, task.repo, task.number).text()
        if not patch or policy.secret_lines(patch):
            return
        shown = patch[:SHOWN_WORK]
        cut = f" (its first {SHOWN_WORK} characters)" if len(patch) > SHOWN_WORK else ""
        self._mark(
            task.number, tasks.NOTE_MARK, "kept-work",
            f"The change so far{cut}. It did not pass: see the results above.\n\n"
            f"~~~~~~diff\n{shown}\n~~~~~~",
        )  # fmt: skip

    def rewrite(self, number: int, why: str, *, graph: bool = False) -> None:
        """Stop a task and ask the planning agent to replace its node or graph.
        The supervisor supplies only measured evidence; slice and edge choices
        belong to the planner (ADR-140)."""
        marked = [tasks.REWRITE] + [tasks.GRAPH] if graph else [tasks.REWRITE]
        if graph:
            self._mark(number, tasks.GRAPH_REPLAN, "requested", f"Rebuild the work graph: {why}")
            self.gh.ensure_label(self.cfg.queue, tasks.GRAPH, "autodev: rebuild its work graph")
        self.gh.ensure_label(self.cfg.queue, tasks.REWRITE, "autodev: to be written again")
        self.block(number, f"it cannot pass as written ({why}). The planning agent writes it again")
        self.gh.relabel(self.cfg.queue, number, marked, [])

    # ── attempts ────────────────────────────────────────────────────────────

    def _stopped_early(
        self, task: tasks.Task, counted: list[dict[str, Any]], published: bool
    ) -> bool:
        """Stop a task more attempts do not help. The repair of a red base is
        never written again: the planner is not asked while the queue is
        full. It stops only when it found nothing it can change, which is how
        it says that a person has to."""
        lost = _unwinnable_reason(task, counted)
        stuck = tasks.stuck_tests(counted)
        escaped = "" if published else tasks.to_split(task, counted, self.cfg.limits)
        escaped = escaped or self._sink(task, published)
        if repair.workflow_of(task.title):
            stuck = ()
            if lost:
                self.block(task.number, lost)
        elif escaped:
            lost = self._split(task, escaped)
        elif lost:
            self._give_up(task, lost, published=published)
        elif stuck:
            self._stuck_on_tests(task, stuck, published=published)
        return bool(lost or stuck)

    def _sink(self, task: tasks.Task, published: bool) -> str:
        """Why a task that only uses tokens goes back to the planner (D-31b).
        Not a step of a task written again, nor the fix of a pull request:
        those get their attempts, then a person decides (D-29b)."""
        limit = self.cfg.limits.task_tokens_m
        if not limit or published or task.replaces:
            return ""
        attempts, used = retro.spent(self.cfg, task.number)
        if used < limit:
            return ""
        return (
            f"{attempts} attempts used {used:.0f} M tokens without a pull request: "
            "it needs smaller steps"
        )

    def _split(self, task: tasks.Task, why: str) -> str:
        if why:
            self._give_up(task, why, published=False, graph=True)
        return why

    def _stuck_on_tests(self, task: tasks.Task, stuck: tuple[str, ...], *, published: bool) -> None:
        """Two attempts failed on the same tests. When other tasks fail on
        them too, the cause is outside this task (the base, the host, the
        line): it waits, and the line tries it again when it restarts."""
        why = "two attempts in a row failed on the same tests: " + ", ".join(stuck[:4])
        others = retro.others_on(self.cfg, task.number, stuck)
        if others:
            shown = ", ".join(f"#{other}" for other in others[:4])
            self.block(
                task.number,
                f"{why}. {shown} failed on them too: the cause may be outside this task",
            )
        else:
            self._give_up(task, why, published=published)

    def _job(self, task: tasks.Task, pr: dict[str, Any] | None) -> Job | None:
        """The next attempt on ``task``, or None after blocking it."""
        why = tasks.refusal(task, self.cfg)
        if why:
            self.block(task.number, why)
            return None
        comments = self.gh.comments(self.cfg.queue, task.number)
        counted = tasks.since_retry(comments, self.cfg.trusted_authors)
        used, limit = tasks.attempts_used(counted), self.cfg.limits.max_attempts
        if self._stopped_early(task, counted, bool(pr) or "published" in tasks.outcomes(comments)):
            return None
        if used >= limit:
            self.block(
                task.number,
                f"{used} of {limit} attempts used; last: {tasks.last_outcome(comments)}",
            )
            return None
        repo, attempt = self.cfg.repos[task.repo], tasks.starts(comments) + 1
        return Job(
            task=task,
            repo=repo,
            attempt=attempt,
            branch=str(pr["headRefName"]) if pr else task.branch(repo.branch_prefix, attempt),
            notes=tasks.maintainer_notes(comments, self.cfg),
            feedback=tasks.last_feedback(comments),
            ci_log=self.gh.failed_log(repo.slug, str(pr["headRefName"])) if pr else "",
            pr_number=int(pr["number"]) if pr else 0,
            before=self._replaced_record(task.replaces) if task.replaces else "",
        )

    def _replaced_record(self, number: int) -> str:
        """The record of the task a step replaces, for its worker. The step's
        text says that the record comes with it: when there is none, say so."""
        found = self._record(number, diff=tasks.RECORD_DIFF_ONE)
        return found or f"Nothing could be read from #{number}: work from this task's own text."

    def _record(self, number: int, text: str = "", diff: int = tasks.RECORD_DIFF) -> str:
        """A stopped task for a turn that cannot read GitHub: ``text`` (its
        body, for the turn that writes it again) and what its issue holds."""
        found = tasks.record(self.gh.comments(self.cfg.queue, number), self.cfg, diff)
        return policy.redact("\n\n".join(part for part in (text.strip(), found) if part))

    def _records(self, again: dict[int, str], snap: Snapshot) -> dict[int, str]:
        """Text and record of the tasks a planning turn writes again."""
        return {
            number: self._record(number, tasks.cut(snap.tasks[number].body, RECORD_BODY))
            for number in again
        }

    @staticmethod
    def _to_write_again(snap: Snapshot) -> dict[int, str]:
        """The tasks one planning turn is asked to write again: the oldest
        ``PLAN_RECORDS``. A turn is asked only for tasks whose record it is
        shown; the others wait for the next turn and are not passed over."""
        waiting = sorted(
            task.number
            for task in snap.tasks.values()
            if tasks.REWRITE in task.labels and tasks.GRAPH_HOLD not in task.labels
        )
        if len(waiting) > PLAN_RECORDS:
            LOG.info("planning: %s of %s tasks to write again", PLAN_RECORDS, len(waiting))
        return {number: snap.tasks[number].title for number in waiting[:PLAN_RECORDS]}

    def _attempt(self, job: Job) -> Outcome:
        return pipeline.Attempt(self.cfg, self.runner, self.git, self.gh, self.seats, job).run()

    def start(self, task: tasks.Task, pr: dict[str, Any] | None = None) -> bool:
        job = self._job(task, pr)
        if job is None:
            return False
        self._move(task.number, tasks.RUNNING)
        model = self.cfg.seat_model("work", job.turn)
        self._mark(
            task.number, tasks.START_MARK, f"n={job.attempt} id={job.task_id}",
            f"Attempt {job.attempt} started: `{job.task_id}` on `{model}`, branch `{job.branch}`.",
        )  # fmt: skip
        self.mem.active[task.number] = Running(self.pool.submit(self._attempt, job), job)
        LOG.info("task %s: attempt %s started (%s)", task.number, job.attempt, job.task_id)
        return True

    def _finish(self, job: Job, outcome: Outcome) -> None:
        number = job.task.number
        code = tasks.INFRA if outcome.kind == pipeline.INFRA else outcome.code
        detail = f"\n\n```\n{outcome.detail[-3000:]}\n```" if outcome.detail else ""
        where = f" {outcome.url}" if outcome.url else ""
        did = "\n\n" + "\n".join(outcome.summary) if outcome.summary else ""
        self._mark(
            number, tasks.RESULT_MARK, f"n={job.attempt} outcome={code}",
            f"Attempt {job.attempt} (`{job.task_id}`): **{outcome.code}**{where}{did}{detail}",
        )  # fmt: skip
        if outcome.kind == pipeline.STOPPED:
            self.block(number, outcome.code)
        elif outcome.kind == pipeline.PR or job.fix:
            self._move(number, tasks.IN_PR)
        else:
            self._move(number, tasks.READY)
        self._count(outcome, number)
        self._log(job, outcome)
        LOG.info("task %s: attempt %s ended %s/%s", number, job.attempt, outcome.kind, outcome.code)

    def _log(self, job: Job, outcome: Outcome) -> None:
        """One line per finished attempt, for the line's review of itself."""
        record = self.cfg.repo_dir(job.repo) / ".r4" / "workers" / job.task_id / "report.json"
        report = agents.read_json(record)
        entry = {
            "task": job.task.number,
            "attempt": job.attempt,
            "kind": outcome.kind,
            "code": outcome.code,
            "tests": list(tasks.failed_tests(outcome.detail)),
            "layer": retro.layer(outcome.kind, outcome.code, outcome.detail, fix=job.fix),
            "model": self.cfg.seat_model("work", job.turn),
            "estimate": job.task.lines,
            "whole": outcome.lines,
            **retro.turn_facts(report if isinstance(report, dict) else {}),
        }
        retro.record(self.cfg, entry)

    def clean(self) -> None:
        """Remove old temporary files of the line's account, in the
        background, at most every ``interval_min``; and say so when the
        watched file system is nearly out of inodes."""
        conf, last = self.cfg.cleanup, self.mem.cleaning
        due = time.time() - self.mem.last_clean >= conf.interval_min * 60
        if not due or (last is not None and not last.done()):
            return
        self.mem.last_clean = time.time()
        self._watch_host(conf)
        if conf.patterns:
            self.mem.cleaning = self.pool.submit(self._sweep)

    def _watch_host(self, conf: CleanupConfig) -> None:
        """Warn about a nearly full ``/tmp`` or swap (D-16c, D-16d), and end
        leftover ``ssh-agent`` processes (D-16e)."""
        ended = cleanup.end_agents(conf.leftover_agents_hours * 3600)
        if ended:
            LOG.info("cleanup: %s leftover ssh-agent processes ended", ended)
        used = cleanup.inodes_used(conf.watch)
        if used >= 85:
            LOG.warning("%s: %s%% of its inodes are in use", conf.watch, used)
        swap = cleanup.swap_finding(conf.swap_watch_percent)
        if swap:
            LOG.warning("%s", swap)

    def _sweep(self) -> int:
        conf = self.cfg.cleanup
        removed = cleanup.sweep(conf.patterns, conf.older_than_hours * 3600)
        LOG.info("cleanup: %s old temporary entries removed", removed)
        return removed

    def review(self) -> None:
        """Post the line's review of itself on its standing issue, when the
        last one is older than the interval. The time is kept in a file: a
        restart does not cause a second review, nor skip one."""
        every = self.cfg.limits.review_interval_min * 60
        stamp = self.cfg.state_dir / "review.stamp"
        last = stamp.stat().st_mtime if stamp.exists() else 0.0
        if not every or time.time() - last < every:
            return
        self.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        stamp.touch()
        text = policy.redact(retro.render(retro.summarize(self.cfg), self.cfg))
        found = self.gh.issues(self.cfg.queue, tasks.REPORT)
        if found:
            self.gh.comment(self.cfg.queue, int(found[0]["number"]), text)
        elif found is not None:
            title = "autodev: the line's review of itself"
            self.gh.ensure_label(self.cfg.queue, tasks.REPORT, "autodev: the line's own review")
            self.gh.create_issue(self.cfg.queue, title, text, [tasks.REPORT])
        LOG.info("review posted")

    def refresh_runtime(self) -> None:
        """Move the line's own checkout to the base branch once per interval,
        without a restart, so that new worker turns run the latest r4; the
        turns already running keep what they loaded. Only when this tool's
        own code on the base is the code this process runs: otherwise the
        line drains and restarts (``updated``), and its own files are never
        moved under it. The time is kept in a file, like the review's."""
        every = self.cfg.limits.runtime_refresh_min * 60
        stamp = self.cfg.state_dir / "runtime.stamp"
        last = stamp.stat().st_mtime if stamp.exists() else 0.0
        if not every or time.time() - last < every:
            return
        self.mem.own_tree = self.mem.own_tree or self.git.tree_id(self.cfg.checkout, SELF_PATH)
        if self._base_tree() != self.mem.own_tree:
            return
        self.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        stamp.touch()
        repo = next(r for r in self.cfg.repos.values() if r.path == ".")
        if self.git.fast_forward(self.cfg.checkout, repo.remote, repo.base):
            head = self.git.rev(self.cfg.checkout, "HEAD")[:9]
            LOG.info("worker runtime refreshed to %s: new worker turns use it", head)

    def health(self) -> None:
        """Check the line's symptoms by fixed rules (ADR-132): one standing
        issue while any is confirmed, a comment when they change, closed when
        none is left."""
        every = self.cfg.limits.health_interval_min * 60
        if not every or time.time() - self.mem.last_health < every:
            return
        self.mem.last_health = time.time()
        self._file_diagnosis()
        snap = self.snapshot()
        if snap is None:
            return
        active, cleared = health.confirmed(self.cfg, health.symptoms(self._health_facts(snap)))
        if active or cleared:
            self._health_issue(active, cleared)
        self._diagnose(active, snap)

    def _diagnose(self, active: dict[str, str], snap: Snapshot) -> None:
        """One read-only diagnosing turn for a symptom that lasted (D-3)."""
        key = "" if self.mem.doctor is not None else health.due(self.cfg, active)
        if not key:
            return
        journal = health.journal_tail(self.runner.run)
        evidence = policy.redact(health.evidence(self.cfg, key, journal))
        health.diagnosed(self.cfg, key, health.earlier(self.cfg, key))
        queued = [task.title for task in snap.tasks.values()]
        held = [(task.number, task.scope) for task in snap.tasks.values()]
        symptom = (key, active[key], evidence)
        self.mem.doctor = self.pool.submit(
            planner.diagnose, self.cfg, self.git, self.seats, symptom, queued, held, self.runner
        )
        self.mem.doctor_key = key
        LOG.info("health: diagnosing %s", key)

    def _file_diagnosis(self) -> None:
        """File a finished diagnosis: its repair tasks first, then the
        report on the health issue (D-4). A turn that did not run is tried
        again at the next check."""
        future, key = self.mem.doctor, self.mem.doctor_key
        if future is None or not future.done():
            return
        self.mem.doctor = None
        error = future.exception()
        diagnosis, items, why = ({}, [], repr(error)) if error else future.result()
        if why:
            LOG.warning("health: the diagnosis of %s did not run: %s", key, why)
            health.diagnosed(self.cfg, key, health.earlier(self.cfg, key), at=0.0)
            return
        filed = [number for _, number in self._create_tasks(items, urgent=True)]
        health.diagnosed(self.cfg, key, str(diagnosis.get("cause") or ""))
        found = self.gh.issues(self.cfg.queue, health.LABEL)
        if found:
            text = policy.redact(health.report(key, diagnosis, filed))
            self.gh.comment(self.cfg.queue, int(found[0]["number"]), text)
        LOG.info("health: %s diagnosed (%s), %s task(s)", key, diagnosis.get("remedy"), len(filed))

    def _health_facts(self, snap: Snapshot) -> health.Facts:
        limits = self.cfg.limits
        return health.Facts(
            day=health.events(self.cfg, 24),
            published=sum(
                1 for r in retro.rows(self.cfg, health.WINDOW_H) if r.get("kind") == "pr"
            ),
            open_prs=snap.open_prs(),
            max_open_prs=limits.max_open_prs,
            ready=sum(1 for task in snap.tasks.values() if tasks.READY in task.labels),
            running=len(self.mem.active),
            max_parallel=limits.max_parallel,
            failed_units=health.failed_units(self.runner.run),
            host=tuple(retro.host_findings(self.cfg)),
            blocked=health.blocked_since(self.cfg, _blocked(snap)),
        )

    def _health_issue(self, active: dict[str, str], cleared: list[str]) -> None:
        found = self.gh.issues(self.cfg.queue, health.LABEL)
        text = health.render(active, cleared)
        if found is None or (found and text == health.said(self.cfg)):
            return
        health.remember(self.cfg, text)
        if not active:
            for issue in found:
                self.gh.close_issue(self.cfg.queue, int(issue["number"]), text)
        elif found:
            self.gh.comment(self.cfg.queue, int(found[0]["number"]), text)
        else:
            self.gh.ensure_label(self.cfg.queue, health.LABEL, "autodev: the line's health")
            self.gh.create_issue(
                self.cfg.queue, "autodev: the line's health", text, [health.LABEL, tasks.HOLD]
            )
        LOG.info("health: %s", ", ".join(active) or "all clear")

    def progress(self) -> None:
        """Post the progress toward the alpha as a new issue every
        ``progress_interval_min`` and close the one before (the maintainer,
        2026-12-20: twice a day at least). Timed by a file, as the review."""
        every = self.cfg.limits.progress_interval_min * 60
        stamp = self.cfg.state_dir / "progress.stamp"
        last = stamp.stat().st_mtime if stamp.exists() else 0.0
        if not every or time.time() - last < every:
            return
        self.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        stamp.touch()
        before = self.gh.issues(self.cfg.queue, progress.LABEL)
        body = self.progress_report(before or [])
        if not body or before is None:
            LOG.warning("progress: not posted (the gap rows or the issues could not be read)")
            return
        self.gh.ensure_label(self.cfg.queue, progress.LABEL, "autodev: progress toward the alpha")
        made = self.gh.create_issue(self.cfg.queue, progress.TITLE, body, [progress.LABEL])
        number = pipeline.pr_number(made.out.strip()) if made.ok else 0
        for old in before:
            self.gh.close_issue(self.cfg.queue, int(old["number"]), f"Superseded by #{number}.")
        LOG.info("progress posted: #%s", number)

    def progress_report(self, before: list[dict[str, Any]]) -> str:
        """The report's text on the parent's base branch as it is now; "" when
        the gap rows cannot be read."""
        repo = next(r for r in self.cfg.repos.values() if r.path == ".")
        self.git.run(self.cfg.checkout, "fetch", "--quiet", repo.remote, repo.base)
        ref = f"{repo.remote}/{repo.base}"
        shown = self.git.run(self.cfg.checkout, "show", f"{ref}:{progress.GAP_DOC}")
        listed = self.git.run(self.cfg.checkout, "show", f"{ref}:{course.FILE}")
        found = progress.rows(shown.out) if shown.ok else []
        if not found:
            return ""
        last = before[0] if before else {}
        base = self.git.run(self.cfg.checkout, "rev-parse", ref).out.strip()
        return progress.render(
            found,
            progress.previous(str(last.get("body") or "")),
            str(last.get("createdAt") or "")[:16].replace("T", " ") + " UTC",
            self._activity(repo),
            base,
            course.told(course.parse(listed.out if listed.ok else "")),
        )

    def _activity(self, repo: RepoConfig) -> progress.Activity:
        """What the line did in the last 12 hours, and what waits."""
        since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 12 * 3600))
        merged = self.gh.prs(repo.slug, state="merged", search=f"merged:>={since}", fields="number")
        closed = self.gh.issues(
            self.cfg.queue, tasks.LABEL, state="closed", search=f"closed:>={since}"
        )
        names = {
            tasks.READY: "ready", tasks.RUNNING: "running", tasks.IN_PR: "in review",
            tasks.BLOCKED: "blocked",
        }  # fmt: skip
        waiting = self.gh.issues(self.cfg.queue, tasks.HOLD) or []
        return progress.Activity(
            merged=len(merged) if isinstance(merged, list) else None,
            closed=len(closed) if isinstance(closed, list) else None,
            queue=progress.lanes(self.gh.issues(self.cfg.queue, tasks.LABEL), names),
            waiting=[(int(item["number"]), str(item.get("title") or "")) for item in waiting],
        )

    def reap(self) -> None:
        for number, running in list(self.mem.active.items()):
            if not running.future.done():
                continue
            del self.mem.active[number]
            error = running.future.exception()
            outcome = (
                Outcome(pipeline.INFRA, "supervisor_error", repr(error))
                if error
                else running.future.result()
            )
            self._finish(running.job, outcome)

    # ── pull requests ───────────────────────────────────────────────────────

    def _note_once(self, repo: RepoConfig, pr: dict[str, Any], text: str) -> None:
        if any(tasks.NOTE_MARK in str(item.get("body") or "") for item in pr.get("comments") or []):
            return
        self.gh.pr_label(repo.slug, int(pr["number"]), tasks.HOLD)
        self.gh.pr_comment(
            repo.slug,
            int(pr["number"]),
            f"{tasks.NOTE_MARK} hold -->\nNot merged by the line: {text}",
        )

    def _merge(self, repo: RepoConfig, pr: dict[str, Any], snap: Snapshot) -> None:
        code, why = policy.merge_refusal(pr, repo, self.cfg, snap.merged_today)
        if (
            code in policy.STANDING
            and policy.checks_state(pr.get("statusCheckRollup")) != "pending"
        ):
            self._note_once(repo, pr, why)
        if code:
            return
        if repo.train_size:
            snap.ready_prs.setdefault(repo.name, []).append(pr)
            return
        done = self.gh.merge_pr(repo.slug, int(pr["number"]), head=str(pr.get("headRefOid") or ""))
        if done.ok:
            snap.merged_today += 1
            health.note(self.cfg, "merged", repo=repo.name, pr=int(pr["number"]))
            LOG.info("merged %s", pr.get("url"))
        else:
            self._note_once(repo, pr, f"GitHub refused the merge: {done.tail(600)}")

    def _conflict(self, repo: RepoConfig, pr: dict[str, Any], task: tasks.Task) -> None:
        self.gh.close_pr(
            repo.slug,
            int(pr["number"]),
            "Conflicts with the base branch; the task is retried from it.",
        )
        self._move(task.number, tasks.READY)

    def _busy(self, number: int | None, task: tasks.Task | None) -> bool:
        """True when this pull request is not the line's to act on now: its
        task is gone (closed by a person), being worked on, or blocked."""
        return task is None or number in self.mem.active or tasks.BLOCKED in task.labels

    def _may_fix(self, snap: Snapshot) -> bool:
        limits = self.cfg.limits
        return (
            len(self.mem.active) < limits.max_parallel
            and snap.tokens_today < limits.max_tokens_per_day
        )

    def tend(self, repo: RepoConfig, pr: dict[str, Any], snap: Snapshot) -> None:
        number = tasks.issue_of_branch(str(pr.get("headRefName")), repo.branch_prefix)
        task = snap.tasks.get(number or 0)
        if number in self.mem.active:
            return
        if task is None or tasks.BLOCKED in task.labels:
            self._tend_idle(repo, pr, task, number)
            return
        if pr.get("mergeable") == "CONFLICTING":
            self._conflict(repo, pr, task)
        elif policy.checks_state(pr.get("statusCheckRollup")) == "red":
            self._tend_red(repo, pr, task, snap)
        else:
            self._merge(repo, pr, snap)

    def _tend_red(
        self, repo: RepoConfig, pr: dict[str, Any], task: tasks.Task, snap: Snapshot
    ) -> None:
        """A repair of the base is fixed at once: the base it would wait for
        is the one it repairs."""
        waits = not repair.workflow_of(task.title) and self._not_its_fault(repo, pr)
        if not waits and self._may_fix(snap):
            self.start(task, pr)

    def _tend_idle(
        self, repo: RepoConfig, pr: dict[str, Any], task: tasks.Task | None, number: int | None
    ) -> None:
        if task is None:
            self._leftover(repo, pr, number)
        else:
            self._tend_blocked(repo, pr, task)

    def _tend_blocked(self, repo: RepoConfig, pr: dict[str, Any], task: tasks.Task) -> None:
        """The open pull request of a blocked task: no worker is sent, but a
        red one still waits for its base and is brought up to date, and one
        that passes is the task's result after all (ADR-126 D-20)."""
        if pr.get("mergeable") != "MERGEABLE" or tasks.refusal(task, self.cfg):
            return
        state = policy.checks_state(pr.get("statusCheckRollup"))
        if state == "red":
            self._not_its_fault(repo, pr)
        elif state == "green":
            self._move(task.number, tasks.IN_PR)
            LOG.info("task %s: blocked, but its pull request passes", task.number)

    def _leftover(self, repo: RepoConfig, pr: dict[str, Any], number: int | None) -> None:
        """A pull request whose task is closed. When another one of the same
        task was merged this is a second version of finished work, and it is
        closed; otherwise a person closed the task and decides."""
        url = str(pr.get("url"))
        if number is None or time.time() - self.mem.looked.get(url, 0.0) < _LOOK_AGAIN_SEC:
            return
        self.mem.looked[url] = time.time()
        others = [u for u in tasks.pr_urls(self.gh.comments(self.cfg.queue, number)) if u != url]
        merged = next((u for u in others if (self.gh.pr_view(u) or {}).get("mergedAt")), "")
        if merged:
            self.gh.close_pr(
                repo.slug, int(pr["number"]), f"A second version of work merged with {merged}."
            )
            LOG.info("pull request %s closed: its task was merged with %s", pr["number"], merged)
        else:
            LOG.warning("pull request %s is left over: task %s is closed", pr["number"], number)

    def _not_its_fault(self, repo: RepoConfig, pr: dict[str, Any]) -> bool:
        """True while a red pull request needs no worker. While the base
        fails the same workflow it waits; then it is brought up to date with
        the repaired base, once; then its checks are run once more
        (2026-12-16: the base was red for an hour, and eight attempts looked
        for the cause in changes that had none)."""
        key = f"{repo.slug}#{pr.get('number')}"
        run = self.gh.fails_on_base(repo.slug, str(pr.get("headRefName")), repo.base)
        if run:
            self._repair_base(repo, run)
            if self.mem.refreshed.get(key) != "waits":
                LOG.warning("pull request %s waits: %s is red too", pr.get("number"), repo.base)
            self.mem.refreshed[key] = "waits"
            return True
        if self.mem.refreshed.get(key) != "done":
            self.mem.refreshed[key] = "done"
            if self.gh.update_branch(repo.slug, int(pr["number"])):
                LOG.info("pull request %s: brought up to date with the base", pr.get("number"))
                return True
        return self._rerun(repo, pr)

    def _repair_base(self, repo: RepoConfig, run: dict[str, Any]) -> None:
        """A run that failed on the base is run again once, since a failure
        by chance needs no one; when it fails again its repair is filed as
        the next task (ADR-126 D-21). When the run before it, of another
        commit, failed too, the repair is filed at once (D-21f)."""
        number = int(run.get("databaseId") or 0)
        if self.mem.base_runs.get(number) == "filed" or run.get("status") not in (
            None,
            "completed",
        ):
            return
        if number not in self.mem.base_runs:
            self.mem.base_runs[number] = "again"
            twice = self.gh.red_twice(repo.slug, repo.base, str(run.get("workflowName")))
            if not twice and self.gh.rerun(repo.slug, number):
                LOG.warning("%s fails %s: run again once", repo.base, run.get("workflowName"))
                return
        self.mem.base_runs[number] = "filed"
        self._file_repair(repo, run)

    def watch_base(self) -> None:
        """Look at the watched workflows of each base branch every few
        minutes, whether or not a red pull request asks, and repair a red one
        (ADR-126 D-21e). Until 2026-12-19 a red base was found only while a
        red pull request was looked at."""
        if time.time() - self.mem.last_base_watch < _BASE_WATCH_SEC:
            return
        self.mem.last_base_watch = time.time()
        for repo in self.cfg.repos.values():
            runs = [self.gh.base_failure(repo.slug, repo.base, w) for w in repo.watch_workflows]
            self.mem.base_red[repo.name] = any(runs)
            for run in filter(None, runs):
                self._repair_base(repo, run)

    def _file_repair(self, repo: RepoConfig, run: dict[str, Any]) -> None:
        workflow = str(run.get("workflowName"))
        title = repair.title(repo.base, workflow)
        known = self.gh.issues(self.cfg.queue, tasks.LABEL)
        if known is None or any(item.get("title") == title for item in known):
            return
        errors = self.gh.run_errors(repo.slug, int(run["databaseId"]))
        text = repair.body(repo.name, repo.base, workflow, str(run.get("url")), errors)
        self.gh.create_issue(self.cfg.queue, title, text, [*planner.issue_labels(), tasks.PRIORITY])
        LOG.warning("filed as the next task: %s", title)

    def _repaired(self, task: tasks.Task) -> bool:
        """Close a repair task nobody needs any more: the base passes."""
        workflow, repo = repair.workflow_of(task.title), self.cfg.repos.get(task.repo)
        if not workflow or repo is None:
            return False
        if self.gh.base_failure(repo.slug, repo.base, workflow):
            return False
        self.gh.close_issue(self.cfg.queue, task.number, f"`{workflow}` passes on `{repo.base}`.")
        return True

    def _rerun(self, repo: RepoConfig, pr: dict[str, Any]) -> bool:
        """Red checks are run once more before a fix is asked for: a test that
        fails by chance is not the change's fault, and a worker sent to fix it
        finds nothing to change (task 1152, 2026-12-15: a reset connection in
        one storage test cost two attempts and tripped the breaker)."""
        head = f"{repo.slug}#{pr.get('number')}@{pr.get('headRefOid')}"
        branch, before = str(pr.get("headRefName")), self.mem.reran[head]
        # A run cancelled before anything failed says nothing about the change
        # (2026-12-25: task 4413 was done, and was blocked for one).
        if before and (before >= _RERUNS or not self.gh.only_cancelled(repo.slug, branch)):
            return False
        self.mem.reran[head] += 1
        again = self.gh.rerun_failed(repo.slug, branch)
        if again:
            LOG.info("pull request %s: red checks are run once more", pr.get("number"))
        return again

    def _merge_only(self) -> None:
        """While the line starts no work (paused, or waiting to restart) its
        open pull requests are still merged when they are ready: a finished
        change does not wait two hours for a pause to end (pull request 1170,
        2026-12-15). No fix attempt is started here. Before a restart a red
        one is still brought up to date with a repaired base: that needs no
        seat, and the last worker may take two hours (2026-12-17)."""
        snap = self.snapshot()
        for repo in self.cfg.repos.values() if snap else []:
            for pr in snap.prs[repo.name]:
                number = tasks.issue_of_branch(str(pr.get("headRefName")), repo.branch_prefix)
                if not self._busy(number, snap.tasks.get(number or 0)):
                    self._tend_waiting(repo, pr, snap)
        if snap:
            self.trains(snap)

    def _tend_waiting(self, repo: RepoConfig, pr: dict[str, Any], snap: Snapshot) -> None:
        red = policy.checks_state(pr.get("statusCheckRollup")) == "red"
        if red and pr.get("mergeable") != "CONFLICTING" and not self.mem.said_paused:
            self._not_its_fault(repo, pr)
        else:
            self._merge(repo, pr, snap)

    # ── the merge train (ADR-130) ───────────────────────────────────────────

    def trains(self, snap: Snapshot) -> None:
        """Tend the open train of each repository that merges through one, or
        start the next."""
        for repo in self.cfg.repos.values():
            if repo.train_size:
                self._train_step(repo, snap)

    def _train_step(self, repo: RepoConfig, snap: Snapshot) -> None:
        listed = self.gh.prs(repo.slug, fields=github.TRAIN_FIELDS)
        base_now = self.gh.branch_sha(repo.slug, repo.base) if listed is not None else ""
        if not base_now:
            return
        runs = [
            found
            for pr in listed
            if (found := train.parse(pr, policy.checks_state(pr.get("statusCheckRollup"))))
        ]
        for extra in runs[1:]:
            self._end_train(repo, extra, "another train runs")
        if runs:
            self._tend_train(repo, runs[0], base_now, snap)
        else:
            self._next_train(repo, base_now, snap)

    def _tend_train(
        self, repo: RepoConfig, run: train.Train, base_now: str, snap: Snapshot
    ) -> None:
        heads = {int(pr["number"]): str(pr.get("headRefOid")) for pr in snap.prs[repo.name]}
        why = train.moved(run, base_now, heads)
        if why:
            self._end_train(repo, run, why)
        elif run.state == "green":
            self._land_train(repo, run, snap)
        elif run.state == "red":
            self._red_train(repo, run)

    def _land_train(self, repo: RepoConfig, run: train.Train, snap: Snapshot) -> None:
        """Each member, in the train's order, pinned to the head it tested.
        A refusal stops the rest: they go into the next train."""
        landed = 0
        for number, head in run.members:
            if snap.merged_today >= self.cfg.limits.max_merges_per_day:
                break
            done = self.gh.merge_pr(repo.slug, number, head=head)
            if not done.ok:
                LOG.warning("train %s: #%s not merged: %s", run.number, number, done.tail(300))
                break
            snap.merged_today += 1
            landed += 1
            health.note(self.cfg, "merged", repo=repo.name, pr=number)
            LOG.info(
                "merged https://github.com/%s/pull/%s (train %s)", repo.slug, number, run.number
            )
        self._cleared(repo, run)
        self._end_train(repo, run, f"green; {landed} of {len(run.members)} merged")

    def _red_train(self, repo: RepoConfig, run: train.Train) -> None:
        """A red train of several is halved until the member that fails on
        the base is alone. A member red alone is brought up to date: its own
        checks then fail with the real error and the line's fix attempt takes
        it, as for any red pull request; full trains go on."""
        if len(run.members) > 1:
            self.mem.train_suspects[repo.name] = [number for number, _ in run.members]
            self._end_train(repo, run, "red; its members are tested in halves")
            return
        self._end_train(repo, run, "red alone")
        self.mem.train_suspects.pop(repo.name, None)
        number, head = run.members[0]
        if self.gh.update_branch(repo.slug, number):
            LOG.info("train: #%s fails on the base; brought up to date", number)
            return
        self.mem.train_skip.add(f"{repo.slug}#{number}@{head}")
        LOG.warning("train: #%s fails on the base and is left out until its head changes", number)

    def _cleared(self, repo: RepoConfig, run: train.Train) -> None:
        """A green train's members are no longer suspects; with none left,
        trains go back to their full size."""
        tried = {number for number, _ in run.members}
        left = [n for n in self.mem.train_suspects.get(repo.name, []) if n not in tried]
        if left:
            self.mem.train_suspects[repo.name] = left
        else:
            self.mem.train_suspects.pop(repo.name, None)

    def _train_size(self, repo: RepoConfig) -> int:
        """Half the suspects (rounded up) while a red train is bisected, else
        the configured size."""
        suspects = len(self.mem.train_suspects.get(repo.name, []))
        return (suspects + 1) // 2 if suspects else repo.train_size

    def _suspects_first(
        self, repo: RepoConfig, ready: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        """Ready pull requests with the untried members of a red train first;
        suspects no longer ready (merged, closed, red) are forgotten."""
        numbers = {int(pr.get("number") or 0) for pr in ready}
        left = [n for n in self.mem.train_suspects.get(repo.name, []) if n in numbers]
        if not left:
            self.mem.train_suspects.pop(repo.name, None)
            return ready
        self.mem.train_suspects[repo.name] = left
        order = {number: index for index, number in enumerate(left)}
        return sorted(ready, key=lambda pr: order.get(int(pr.get("number") or 0), len(order)))

    def _end_train(self, repo: RepoConfig, run: train.Train, why: str) -> None:
        self.gh.close_pr(repo.slug, run.number, f"Train ended: {why}.")
        health.note(self.cfg, "train_end", repo=repo.name, train=run.number, why=why)
        LOG.info("train %s ended: %s", run.number, why)

    def _next_train(self, repo: RepoConfig, base_now: str, snap: Snapshot) -> None:
        if self.mem.base_red.get(repo.name):
            return
        ready = [
            pr
            for pr in sorted(
                snap.ready_prs.get(repo.name, []), key=lambda p: self._urgency(repo, p, snap)
            )
            if f"{repo.slug}#{pr.get('number')}@{pr.get('headRefOid')}" not in self.mem.train_skip
        ]
        ready = self._suspects_first(repo, ready)
        if not ready or self._fast(repo, ready, base_now, snap):
            return
        self._build_train(repo, ready[: self._train_size(repo)], base_now)

    def _urgency(self, repo: RepoConfig, pr: dict[str, Any], snap: Snapshot) -> tuple[bool, str]:
        """Repairs and priority tasks first, then the oldest."""
        number = tasks.issue_of_branch(str(pr.get("headRefName")), repo.branch_prefix)
        task = snap.tasks.get(number or 0)
        urgent = task is not None and tasks.PRIORITY in task.labels
        return (not urgent, str(pr.get("createdAt") or ""))

    def _fast(
        self, repo: RepoConfig, ready: list[dict[str, Any]], base_now: str, snap: Snapshot
    ) -> bool:
        """A pull request whose head already holds the current base was tested
        on it: it merges without a train. One per round: the base moves."""
        for pr in ready[: repo.train_size]:
            head = str(pr.get("headRefOid") or "")
            if not self.gh.contains(repo.slug, head, base_now):
                continue
            done = self.gh.merge_pr(repo.slug, int(pr["number"]), head=head)
            if done.ok:
                snap.merged_today += 1
                health.note(self.cfg, "merged", repo=repo.name, pr=int(pr["number"]))
                LOG.info("merged %s (tested on the current base)", pr.get("url"))
            return done.ok
        return False

    def _build_train(self, repo: RepoConfig, members: list[dict[str, Any]], base_now: str) -> None:
        branch = f"{train.BRANCH}{int(time.time())}"
        kept = self._train_tree(repo, members, base_now, branch)
        if not kept:
            return
        made = self.gh.create_pr(
            repo.slug,
            head=branch,
            base=repo.base,
            title=train.TITLE + " ".join(f"#{number}" for number, _ in kept),
            body=train.body(base_now, kept),
            draft=True,
        )
        number = pipeline.pr_number(made.out.strip()) if made.ok else 0
        if not number:
            LOG.warning("train: its pull request was not opened: %s", made.tail(300))
            return
        self.gh.pr_label(repo.slug, number, train.LABEL)
        LOG.info("train %s: %s on %s", number, " ".join(f"#{n}" for n, _ in kept), base_now[:9])

    def _train_tree(
        self, repo: RepoConfig, members: list[dict[str, Any]], base_now: str, branch: str
    ) -> list[tuple[int, str]]:
        """Push ``branch``: ``base_now`` with each member merged in order. The
        members that merged cleanly; none when the branch was not pushed."""
        home = self.cfg.repo_dir(repo)
        tree = self.cfg.state_dir / "trains" / repo.name
        self.git.worktree_remove(home, tree, branch)
        if not (
            self.git.fetch(home, repo.remote).ok
            and self.git.worktree_add(home, tree, branch, base_now).ok
        ):
            LOG.warning("train: no work tree on %s", base_now[:9])
            return []
        try:
            kept = [pr for pr in members if self._merged_in(tree, repo, pr)]
            return self._pushed(tree, repo, branch, kept)
        finally:
            self.git.worktree_remove(home, tree, branch)

    def _pushed(
        self, tree: Path, repo: RepoConfig, branch: str, kept: list[dict[str, Any]]
    ) -> list[tuple[int, str]]:
        """The members of a pushed train; none when nothing merged or the push failed."""
        if not kept:
            return []
        if not self.git.push(tree, repo.remote, branch).ok:
            LOG.warning("train: %s was not pushed", branch)
            return []
        return [(int(pr["number"]), str(pr["headRefOid"])) for pr in kept]

    def _merged_in(self, tree: Path, repo: RepoConfig, pr: dict[str, Any]) -> bool:
        """Merge one member's head into the train; False, and nothing left
        behind, when it does not merge cleanly with what is there."""
        number, head = int(pr["number"]), str(pr.get("headRefOid") or "")
        self.git.run(tree, "fetch", repo.remote, f"pull/{number}/head")
        done = self.git.run(tree, "merge", "--no-ff", "--no-edit", "-m", f"train: #{number}", head)
        if done.ok:
            return True
        self.git.run(tree, "merge", "--abort")
        LOG.info("train: #%s does not merge with the others; the next train takes it", number)
        return False

    def _settle(self, task: tasks.Task) -> None:
        """A task whose pull request is no longer open: merged or refused.
        One that never had a pull request goes back to ready: in this lane it
        holds its files from every other task (``_free``) and is never
        started. 2026-12-19: a hand-filed task carried only the lane label,
        and for two hours fourteen ready tasks waited on it with no worker."""
        url = tasks.last_pr_url(self.gh.comments(self.cfg.queue, task.number))
        if not url:
            LOG.warning("task %s: in the pull request lane without one: back to ready", task.number)
            self._move(task.number, tasks.READY)
            return
        pr = self.gh.pr_view(url)
        if not pr or pr.get("state") == "OPEN":
            return
        if pr.get("mergedAt"):
            self.gh.close_issue(self.cfg.queue, task.number, f"Merged: {url}")
        else:
            self.block(task.number, f"pull request closed without a merge: {url}")

    def babysit(self, snap: Snapshot) -> None:
        tended = set()
        for repo in self.cfg.repos.values():
            for pr in snap.prs[repo.name]:
                tended.add(tasks.issue_of_branch(str(pr.get("headRefName")), repo.branch_prefix))
                self.tend(repo, pr, snap)
        for task in snap.tasks.values():
            if tasks.IN_PR in task.labels and task.number not in tended | set(self.mem.active):
                self._settle(task)

    # ── dispatch and planning ───────────────────────────────────────────────

    def _room(self, snap: Snapshot) -> int:
        """How many more attempts may start now, under every cap at once."""
        limits, busy = self.cfg.limits, len(self.mem.active)
        new = sum(1 for running in self.mem.active.values() if not running.job.fix)
        if snap.tokens_today >= limits.max_tokens_per_day:
            return 0
        return max(0, min(
            limits.max_parallel - busy,
            limits.max_open_prs - snap.open_prs() - new,
            limits.max_prs_per_day - snap.prs_today - new,
        ))  # fmt: skip

    def revive(self, snap: Snapshot) -> None:
        """A blocked task a trusted person asked to retry goes back to ready."""
        for task in list(snap.tasks.values()):
            if tasks.BLOCKED not in task.labels:
                continue
            comments = self.gh.comments(self.cfg.queue, task.number)
            if tasks.retry_pending(comments, self.cfg.trusted_authors):
                self._move(task.number, tasks.READY)
                self._mark(
                    task.number, tasks.NOTE_MARK, "retry", "Retry requested: attempts start again."
                )
                LOG.info("task %s: retry requested, back to ready", task.number)

    def _free(self, task: tasks.Task, snap: Snapshot) -> bool:
        """False while the task runs, or while another task has the same
        files in work or in an open pull request: two changes to one file end
        in a conflict one of them pays for. Until 2026-12-17 only running
        tasks counted, and in nine hours seven finished pull requests were
        closed and written again, each a second after its neighbour merged."""
        held = [busy.job.task.scope for busy in self.mem.active.values()]
        held += [
            other.scope
            for other in snap.tasks.values()
            if other.number != task.number and tasks.IN_PR in other.labels
        ]
        mine = task.number in self.mem.active
        return not mine and not any(tasks.overlaps(task.scope, scope) for scope in held)

    def dispatch(self, snap: Snapshot) -> None:
        for task in snap.ready():
            why = tasks.refusal(task, self.cfg)
            if why:
                self.block(task.number, why)
            elif task.number in self._with_pr(snap):
                self._move(task.number, tasks.IN_PR)  # never a second one (D-20)
            elif (
                self._startable(task, snap)
                and self._has_room(task, snap)
                and not self._repaired(task)
            ):
                self.start(task)

    def _has_room(self, task: tasks.Task, snap: Snapshot) -> bool:
        """The repair of the base does not wait for the pull requests that
        wait for it: only a free seat is asked."""
        if repair.workflow_of(task.title):
            return len(self.mem.active) < self.cfg.limits.max_parallel
        return self._room(snap) > 0

    def _with_pr(self, snap: Snapshot) -> set[int | None]:
        """The tasks that have an open pull request of the line."""
        return {
            tasks.issue_of_branch(str(pr.get("headRefName")), repo.branch_prefix)
            for repo in self.cfg.repos.values()
            for pr in snap.prs[repo.name]
        }

    def _startable(self, task: tasks.Task, snap: Snapshot) -> bool:
        """Free, with each predecessor and every node replacing it finished.
        Closing an old issue must not release its successors while its
        replacement graph is still open (ADR-140)."""
        replacements = {root for found in snap.tasks.values() for root in found.ancestry()}
        waits = [number for number in task.after if number in snap.tasks or number in replacements]
        return not waits and self._free(task, snap)

    def _graph_pending(self, snap: Snapshot) -> bool:
        return any(
            tasks.GRAPH in task.labels
            and tasks.GRAPH_HOLD not in task.labels
            and task.number not in self.mem.plan_rewrites
            for task in snap.tasks.values()
        )

    def _plan_spent(self, snap: Snapshot) -> bool:
        limits = self.cfg.limits
        return (
            snap.tokens_today >= limits.max_tokens_per_day
            or snap.plan_tokens_today >= limits.max_plan_tokens_per_day
        )

    def _refill_due(self, snap: Snapshot) -> bool:
        limits = self.cfg.limits
        elapsed = time.time() - self.mem.last_plan >= limits.plan_interval_min * 60
        return elapsed and len(snap.ready()) < limits.queue_low_water

    def _plan_room(self, snap: Snapshot) -> int:
        if not self.cfg.planner or self.mem.plan is not None or self._plan_spent(snap):
            return 0
        rescue = self._graph_pending(snap)
        if not rescue and not self._refill_due(snap):
            return 0
        limits = self.cfg.limits
        room = max(0, min(limits.plan_max_new, limits.max_new_issues_per_day - snap.issues_today))
        return min(room, 1) if rescue else room

    def plan(self, snap: Snapshot) -> None:
        self._file_plan(snap)
        count = self._plan_room(snap)
        if count <= 0:
            return
        queued = [task.title for task in snap.tasks.values()]
        held = [(task.number, task.scope) for task in snap.tasks.values()]
        again = self._to_write_again(snap)
        self.mem.last_plan, self.mem.plan_rewrites = time.time(), tuple(again)
        self.mem.plan_idle = frozenset(
            task.number for task in snap.tasks.values() if not _LANES & task.labels
        )
        graph = planner.current_graph(snap.tasks.values(), again)
        self.mem.plan = self.pool.submit(
            planner.run,
            self.cfg,
            self.git,
            self.seats,
            queued,
            count,
            again,
            self.runner,
            held,
            graph,
            *self._first_area(),
            records=self._records(again, snap),
        )
        LOG.info("planning: up to %s new tasks", count)

    # ── further planning seats (D-31c) ──────────────────────────────────────

    def planning(self) -> bool:
        """True while any planning turn runs or waits to be filed."""
        return self.mem.plan is not None or bool(self.mem.extra_plans)

    def _first_area(self) -> tuple[planner.Area, ...]:
        """The first seat's area, named only when further seats take a part."""
        leave = tuple(self._extra_repos())
        return (planner.Area(leave=leave),) if leave else ()

    def _extra_repos(self) -> list[str]:
        """The repositories that have a planning seat of their own."""
        home = planner.home_repo(self.cfg).name
        others = sorted(name for name in self.cfg.repos if name != home)
        return others[: max(0, self.cfg.limits.plan_seats - 1)]

    def plan_extra(self, snap: Snapshot) -> None:
        """Run the further seats. Each plans one repository and nothing else:
        no task is written again there and no graph is rebuilt, so two turns
        side by side cannot propose the same files."""
        self._file_extra_plans(snap)
        for name in self._extra_repos():
            if name not in self.mem.extra_plans and self._extra_due(name, snap):
                self._start_extra(name, snap)

    def _extra_due(self, name: str, snap: Snapshot) -> bool:
        limits = self.cfg.limits
        if not self.cfg.planner or self._plan_spent(snap):
            return False
        waited = time.time() - self.mem.extra_last.get(name, 0.0) >= limits.plan_interval_min * 60
        room = limits.max_new_issues_per_day - snap.issues_today
        return waited and room > 0 and len(snap.ready()) < limits.queue_low_water

    def _start_extra(self, name: str, snap: Snapshot) -> None:
        limits = self.cfg.limits
        count = min(limits.plan_max_new, limits.max_new_issues_per_day - snap.issues_today)
        queued = [task.title for task in snap.tasks.values()]
        held = [(task.number, task.scope) for task in snap.tasks.values()]
        self.mem.extra_last[name] = time.time()
        self.mem.extra_plans[name] = self.pool.submit(
            planner.run,
            self.cfg,
            self.git,
            self.seats,
            queued,
            count,
            {},
            self.runner,
            held,
            planner.current_graph(snap.tasks.values(), {}),
            planner.Area(only=name),
        )
        LOG.info("planning (%s): up to %s new tasks", name, count)

    def _file_extra_plans(self, snap: Snapshot | None = None) -> None:
        tasks_now = snap.tasks.values() if snap else ()
        idle = frozenset(task.number for task in tasks_now if not _LANES & task.labels)
        done = [name for name, future in self.mem.extra_plans.items() if future.done()]
        for name in done:
            self._file_extra(name, self.mem.extra_plans.pop(name), idle)

    def _file_extra(self, name: str, future: Future[Any], idle: frozenset[int]) -> None:
        error = future.exception()
        found, why = ([], repr(error)) if error else future.result()
        if why:
            LOG.warning("planning (%s) did not run: %s", name, why)
            self.mem.extra_last[name] = 0.0
            self._count(Outcome(pipeline.INFRA, "planner_not_run", why))
            return
        self._file(found)
        self._note_plan(len(found), planner.Area(only=name), idle)
        if found:
            # While the queue is short, the next turn follows at once.
            self.mem.extra_last[name] = 0.0

    def _still_waiting(
        self, found: list[dict[str, str]], snap: Snapshot | None
    ) -> list[dict[str, str]]:
        """The proposals without the replacements of a task that stopped
        waiting while the planning turn ran. 2026-12-29: #5007 was retried
        by a person, its attempt ran, and a turn begun before the retry filed
        #5071 to #5073 and closed it; the attempt's pull request (UMRS #583)
        was then nobody's and its steps did the work a second time."""
        gone = self._no_longer_waiting(snap) if snap else set()
        if not gone:
            return found
        LOG.info("planning: %s no longer wait to be written again", sorted(gone))
        self.mem.plan_rewrites = tuple(n for n in self.mem.plan_rewrites if n not in gone)
        return [item for item in found if int(item.get("replaces") or 0) not in gone]

    def _no_longer_waiting(self, snap: Snapshot) -> set[int]:
        waits = {n for n, task in snap.tasks.items() if tasks.REWRITE in task.labels}
        return set(self.mem.plan_rewrites) - waits

    def _file_plan(self, snap: Snapshot | None = None) -> None:
        future = self.mem.plan
        if future is None or not future.done():
            return
        self.mem.plan = None
        error = future.exception()
        found, why = ([], repr(error)) if error else future.result()
        if why:
            LOG.warning("planning did not run: %s", why)
            self.mem.last_plan, self.mem.plan_rewrites = 0.0, ()
            self._count(Outcome(pipeline.INFRA, "planner_not_run", why))
            return
        found = self._still_waiting(found, snap)
        self._replaced(self._file(found))
        self._note_plan(len(found), planner.Area(), self.mem.plan_idle)
        # A turn that found work is followed by the next one at once while
        # the queue is short; an empty one waits out the interval. One whose
        # proposals were all refused is told why, at once but only once.
        again = not found and not self.mem.plan_again and bool(planner.last_refused(self.cfg))
        self.mem.plan_again = again
        self.mem.last_plan = 0.0 if found or again else self.mem.last_plan

    def _note_plan(self, filed: int, area: planner.Area, in_no_lane: frozenset[int]) -> None:
        """Log what the planning turn yielded and what the holds cost it: the
        line's review reads it (2026-12-29: for three days the workers were a
        fifth busy and no report said that the planner was the cause)."""
        refused = planner.last_refused(self.cfg, area)
        held = planner.holders(refused)
        idle = sorted(set(held) & in_no_lane)
        health.note(
            self.cfg,
            "plan",
            filed=filed,
            refused=len(refused),
            seat=area.only,
            held={str(number): count for number, count in held.items()},
            idle=idle,
        )
        for number in idle:
            self._say_starving(number)

    def _say_starving(self, number: int) -> None:
        """Say once, on an issue in no lane whose hold keeps refusing plans,
        what it costs. The hold stays: only its owner knows whether work on
        those files is under way elsewhere."""
        said = self.cfg.state_dir / "holds-said.json"
        known = agents.read_json(said)
        known = known if isinstance(known, dict) else {}
        count = retro.plan_facts(self.cfg, 24)["held"][number]
        if str(number) in known or count < STARVED_AT:
            return
        known[str(number)] = time.time()
        said.write_text(json.dumps(known), encoding="utf-8")
        self._mark(
            number,
            tasks.NOTE_MARK,
            "starving",
            f"This issue is in no lane, so the line never finishes it, and the files it names "
            f"are held: in the last 24 hours {count} planned tasks were refused for them. "
            "If work on them is under way elsewhere, name the single files it changes "
            "(`## Files in scope`), not directories. If not, close this issue or remove the "
            "`autodev` label. The line does not lift a hold by itself.",
        )
        LOG.warning("task %s holds files in no lane: %s proposals refused in a day", number, count)

    def _file(self, found: list[dict[str, str]]) -> dict[str, list[int]]:
        """File the proposals in order; the new issues of each task that was
        written again, by the number of the one they replace."""
        new: dict[str, list[int]] = {}
        for replaced, number in self._create_tasks(found):
            new.setdefault(replaced, []).append(number)
        return new

    def _block_partial_graph(self, replaced: str, made: list[tuple[str, int]]) -> None:
        """Partial members were born blocked and held: never try to activate
        them as a recovery action, which could turn a relabel error into work."""
        members = [number for old, number in made if old == replaced and number > 0]
        for number in members:
            self._mark(
                number,
                tasks.NOTE_MARK,
                "partial-graph",
                "Another node of this replacement graph could not be created. "
                "This partial graph must not run or close its predecessor.",
            )

    def _create_tasks(
        self, found: list[dict[str, str]], urgent: bool = False
    ) -> list[tuple[str, int]]:
        """File the proposals in order: (what each replaces, its number)."""
        model, filed, made_all = self.cfg.seat_model("plan"), {}, []
        for item in found:
            new_edges = [filed[title] for title in planner.after_of(item) if filed.get(title)]
            old_edges = [int(number) for number in item.get("before", "").split(",") if number]
            first = sorted(set(new_edges + old_edges))
            replaced = item.get("replaces", "")
            made = self.gh.create_issue(
                self.cfg.queue,
                item["title"],
                planner.issue_body(item, model, first),
                planner.issue_labels(urgent, pending=bool(replaced)),
            )
            number = pipeline.pr_number(made.out.strip())
            filed[planner.normal(item["title"])] = number
            made_all.append((replaced, number))
            if number <= 0:
                if replaced:
                    self._block_partial_graph(replaced, made_all)
                break
        LOG.info("planning: %s task(s) filed", sum(number > 0 for _, number in made_all))
        return made_all

    def _hold_publication(self, pending: list[tuple[int, list[int]]]) -> None:
        """No replacement becomes ready after a closure could not be confirmed.
        Scope holds protect against duplicate filing while GitHub is degraded."""
        stopped = {number for number, _ in pending}
        self.mem.passed_over = {
            number: count for number, count in self.mem.passed_over.items() if number not in stopped
        }
        for number, _ in pending:
            self.gh.ensure_label(self.cfg.queue, tasks.GRAPH_HOLD, "autodev: graph needs a person")
            self.gh.relabel(self.cfg.queue, number, [tasks.GRAPH_HOLD], [tasks.GRAPH])
            self._mark(
                number,
                tasks.NOTE_MARK,
                "publication-failed",
                "The old target could not be closed and confirmed. Replacement nodes stay "
                "blocked; inspect them before activating or closing anything.",
            )

    def _close_replacements(self, pending: list[tuple[int, list[int]]]) -> bool:
        for number, members in pending:
            named = ", ".join(f"#{made}" for made in members)
            if self.gh.close_issue(self.cfg.queue, number, f"Written again as {named}.").ok:
                continue
            LOG.error("task %s: replacement closure was not confirmed; no activation", number)
            self._hold_publication(pending)
            return False
        return True

    def _request_activation(self, number: int) -> None:
        """Record retry permission only after every old target has closed."""
        self.gh.ensure_label(self.cfg.queue, tasks.ACTIVATE, "autodev: complete graph to activate")
        done = self.gh.relabel(self.cfg.queue, number, [tasks.ACTIVATE], [])
        if not done.ok:
            LOG.error("replacement %s: activation state was not recorded", number)

    def activate_pending(self, snap: Snapshot) -> None:
        """Retry transitions whose full graph closed, using state read from
        GitHub on every tick. No process-local activation ledger is needed."""
        required = {tasks.BLOCKED, tasks.HOLD, tasks.REWRITE, tasks.GRAPH_HOLD}
        for task in snap.tasks.values():
            if task.replaces and tasks.ACTIVATE in task.labels and required <= task.labels:
                self._activate_replacement(task.number)

    def _activate_replacement(self, number: int) -> None:
        held = [
            tasks.BLOCKED,
            tasks.HOLD,
            tasks.REWRITE,
            tasks.GRAPH,
            tasks.GRAPH_HOLD,
            tasks.ACTIVATE,
        ]
        done = self.gh.relabel(self.cfg.queue, number, [tasks.READY], held)
        if done.ok:
            LOG.info("planning: replacement #%s activated", number)
        else:
            LOG.warning("replacement %s: activation failed; the saved request will retry", number)

    def _replaced(self, new: dict[str, list[int]]) -> None:
        """Create all members first, close confirmed targets next, activate last.
        Quarantined replacements cannot escape through a failed edit or restart."""
        shown, self.mem.plan_rewrites = self.mem.plan_rewrites, ()
        pending = []
        for number in shown:
            by = new.get(str(number), [])
            if by and all(made > 0 for made in by):
                pending.append((number, by))
            else:
                self.mem.passed_over[number] += 1
                if self.mem.passed_over[number] >= _PASSED_OVER:
                    self._not_rewritten(number)
        if not self._close_replacements(pending):
            return
        for _, members in pending:
            for number in members:
                self._request_activation(number)
                self._activate_replacement(number)

    def _hold_text(self) -> str:
        """Why the planner's last proposals were not filed, for the issue: a
        person (or the next planning turn) must not need the host's journal
        (2026-12-28, #4709)."""
        why = planner.last_refused(self.cfg)
        rows = "\n".join(f"- `{title}`: {reason}" for title, reason in sorted(why.items()))
        return (
            "No replacement graph after two planning turns; the graph waits for a person "
            "(`/autodev retry` starts it again).\n\nNot filed from the last plan:\n"
            + (rows or "- (nothing was proposed)")
        )

    def _not_rewritten(self, number: int) -> None:
        """End the wait of a task the planner does not write again. It holds
        its files as long as it is open, and proposals that need them are
        refused (2026-12-25: eight such tasks, twelve proposals in five
        hours). A false premise is closed. An escaped graph stays blocked;
        another ordinary rewrite goes on only within its automatic retries."""
        comments = self.gh.comments(self.cfg.queue, number)
        if tasks.false_premise(tasks.since_retry(comments, self.cfg.trusted_authors)):
            del self.mem.passed_over[number]
            self.gh.close_issue(self.cfg.queue, number, _PREMISE_CLOSED)
            LOG.info("task %s: closed, its premise does not hold", number)
        elif tasks.graph_replan_pending(tasks.since_retry(comments, self.cfg.trusted_authors)):
            del self.mem.passed_over[number]
            self.gh.ensure_label(self.cfg.queue, tasks.GRAPH_HOLD, "autodev: graph needs a person")
            self.gh.relabel(self.cfg.queue, number, [tasks.GRAPH_HOLD], [tasks.GRAPH])
            self._mark(number, tasks.NOTE_MARK, "graph-hold", self._hold_text())
            LOG.warning("task %s: no replacement graph after two planning turns", number)
        elif tasks.auto_retries(comments) < self.cfg.limits.auto_retries:
            del self.mem.passed_over[number]
            self._move(number, tasks.READY)
            self._mark(number, tasks.NOTE_MARK, "auto-retry", _GOES_ON)
            LOG.info("task %s: not written again, goes on from its kept change", number)

    # ── the loop ────────────────────────────────────────────────────────────

    def _retry_by_itself(self, task: tasks.Task) -> None:
        """A blocked task gets its attempts back when the line starts anew:
        it starts anew after its code or configuration changed, and most
        blocks were the line's or the host's fault, not the task's
        (2026-12-15). Bounded per task; after that a person decides. A task
        waiting to be written again (its premise did not hold) is not retried:
        the old text cannot pass (2026-12-20)."""
        if tasks.REWRITE in task.labels:
            return
        comments = self.gh.comments(self.cfg.queue, task.number)
        if tasks.auto_retries(comments) >= self.cfg.limits.auto_retries:
            return
        self.mem.retried.add(task.number)
        self._move(task.number, tasks.READY)
        self._mark(
            task.number,
            tasks.NOTE_MARK,
            "auto-retry",
            "The line restarted on new code or configuration: attempts start again.",
        )
        LOG.info("task %s: blocked, retried by the line after its restart", task.number)

    def reclaim(self) -> None:
        """After a restart: attempts that were running are nobody's now."""
        snap = self.snapshot()
        if snap is None:
            return
        with_pr = self._with_pr(snap)
        for task in snap.tasks.values():
            if tasks.RUNNING in task.labels:
                self._cut_off(task.number)
                self._move(task.number, tasks.IN_PR if task.number in with_pr else tasks.READY)
            elif tasks.BLOCKED in task.labels:
                self._retry_by_itself(task)
        self._sweep_trees()
        self._announce_start()

    def _announce_start(self) -> None:
        """Say on the report issue which commit the line runs now, so that a
        restart on new code is readable without the host's journal
        (2026-12-28: waiting for #4709's planner fix)."""
        found = self.gh.issues(self.cfg.queue, tasks.REPORT)
        if found:
            head = self.git.rev(self.cfg.checkout, "HEAD")[:9]
            self.gh.comment(
                self.cfg.queue, int(found[0]["number"]), f"autodev started on `{head}`."
            )

    def _cut_off(self, number: int) -> None:
        """An attempt a restart interrupted gets a result, so that it is not
        counted as a try and the issue does not end on an open start."""
        fields = tasks.unfinished(self.gh.comments(self.cfg.queue, number) or [])
        found = re.search(r"n=(\d+) id=(\S+)", fields)
        if not found:
            return
        self._mark(
            number, tasks.RESULT_MARK, f"n={found.group(1)} outcome={tasks.INFRA}",
            f"Attempt {found.group(1)} (`{found.group(2)}`): **interrupted** by a restart of "
            "the line; not counted as a try.",
        )  # fmt: skip

    def _sweep_trees(self) -> None:
        """Work trees of attempts that no longer run (nothing runs at start)."""
        for repo in self.cfg.repos.values():
            home = self.cfg.state_dir / "worktrees" / repo.name
            for tree in sorted(home.glob("ad-*")) if home.is_dir() else []:
                self.git.run(self.cfg.repo_dir(repo), "worktree", "remove", "--force", str(tree))
            self.git.run(self.cfg.repo_dir(repo), "worktree", "prune")

    def tick(self) -> None:
        self.reap()
        why = self.paused()
        if why != self.mem.said_paused:
            self.mem.said_paused = why
            LOG.info("paused: %s", why) if why else LOG.info("pause ended")
        if why or self.mem.stale or self.mem.ops_stale:
            self._wait()
            return
        if self.mem.failed and not self.fit():
            return
        snap = self.snapshot()
        if snap is None:
            LOG.warning("GitHub could not be read; nothing done this tick")
            return
        self.watch_base()
        self.activate_pending(snap)
        self.revive(snap)
        self.babysit(snap)
        self.trains(snap)
        self.dispatch(snap)
        self.plan(snap)
        self.plan_extra(snap)

    def _wait(self) -> None:
        """A tick that starts no work. While the line waits to restart on new
        code, a planning turn that ended is filed here: until 2026-12-16 it
        was filed only by a tick that starts work, and the restart waits for
        no plan to be pending, so the line stood still."""
        if self.mem.stale or self.mem.ops_stale:
            self._file_plan()
            self._file_extra_plans()
        self._merge_only()

    def _base_tree(self) -> str:
        """The base branch's tree of this tool's code, "" when it cannot be read."""
        repo = next((r for r in self.cfg.repos.values() if r.path == "."), None)
        if repo is None or not self.git.fetch(self.cfg.checkout, repo.remote).ok:
            return ""
        return self.git.tree_id(self.cfg.checkout, SELF_PATH, f"{repo.remote}/{repo.base}")

    def _stale(self) -> bool:
        """True when the base branch has other code for this tool than the
        code this process runs. Looked up at most every ten minutes, busy or
        not: a line that is never idle must still notice (2026-12-15: six
        parallel tasks kept a fix waiting for an hour)."""
        if time.time() - self.mem.last_update < _UPDATE_EVERY_SEC:
            return self.mem.stale
        self.mem.last_update = time.time()
        self.mem.own_tree = self.mem.own_tree or self.git.tree_id(self.cfg.checkout, SELF_PATH)
        theirs = self._base_tree()
        if not theirs:
            return self.mem.stale
        if theirs != self.mem.own_tree and not self.mem.stale:
            LOG.info("own code changed on the base branch: starting nothing new until idle")
            self.mem.stale_since = time.time()
        self.mem.stale = theirs != self.mem.own_tree
        self.mem.stale_since = self.mem.stale_since if self.mem.stale else 0.0
        return self.mem.stale

    def updated(self) -> bool:
        """True when the process should end so that the service manager
        starts this tool's new code: the base branch has it, nothing runs, and
        the checkout holds it (moved here, or by someone else's pull)."""
        busy = bool(self.mem.active) or self.planning()
        if not self._stale() or (busy and not self._drain_over()):
            return False
        repo = next(r for r in self.cfg.repos.values() if r.path == ".")
        self.git.fast_forward(self.cfg.checkout, repo.remote, repo.base)
        moved = self.git.tree_id(self.cfg.checkout, SELF_PATH) != self.mem.own_tree
        if moved and busy:
            self._keep_running_work()
        return moved

    def _drain_over(self) -> bool:
        """True when the line has waited ``limits.drain_max_min`` for its
        running attempts since its own code changed (0: it waits for them)."""
        wait = self.cfg.limits.drain_max_min * 60
        return bool(wait and self.mem.stale_since and time.time() - self.mem.stale_since >= wait)

    def _keep_running_work(self) -> None:
        """The drain limit is up: keep what each running attempt changed so
        far, as a failed attempt's change is kept, before the restart ends it."""
        LOG.warning(
            "drain limit reached: restarting under %s running attempt(s)", len(self.mem.active)
        )
        for running in self.mem.active.values():
            job = running.job
            tree = self.cfg.state_dir / "worktrees" / job.repo.name / job.task_id
            kept = carry.Carry(self.cfg.state_dir, job.repo.name, job.task.number)
            if tree.is_dir() and carry.salvage(self.git, tree, kept, job.task_id, job.fix):
                LOG.info("task %s: its change so far is kept for the next attempt", job.task.number)

    # ── labelled pull requests and the line's own configuration (D-11) ─────

    def _landable(self) -> list[tuple[str, bool, RepoConfig | None]]:
        """``(slug, allow_no_checks, repository)`` of every repository the
        line may merge in; no repository for the operations one."""
        repos = [
            (repo.slug, repo.allow_no_checks, repo)
            for repo in self.cfg.repos.values()
            if repo.merge == "auto" and not repo.never_merge
        ]
        ops = self.cfg.ops
        return [*repos, (ops.slug, ops.allow_no_checks, None)] if ops.slug else repos

    def _now_refusal(
        self, slug: str, pr: dict[str, Any], judge: Callable[[dict[str, Any]], str], fields: str
    ) -> str:
        """Why the pull request is not merged as it stands now; "" when it
        may be. Read again just before the merge, it must be open with the
        base and head that were judged (``gh pr merge`` pins the head, not
        the base) and the rule that let it through must still do so: a hold,
        a draft flip or a change request since the list stops it (D-26)."""
        now = self.gh.pr_now(slug, int(pr["number"]), fields)
        if not isinstance(now, dict):
            return "could not read it again"
        judged = ("OPEN", pr.get("baseRefName"), pr.get("headRefOid"))
        if (now.get("state"), now.get("baseRefName"), now.get("headRefOid")) != judged:
            return "its base or head moved"
        return judge(now)

    def _ready_now(self, repo: RepoConfig, number: int, now: dict[str, Any]) -> str:
        """The ready rule on the pull request as it stands, with when its base
        was last changed: checks that ran before that ran against another base."""
        changed = self.gh.base_changed_at(repo.slug, number)
        if changed is None:
            return "could not read when its base was changed"
        return policy.ready_refusal({**now, "baseChangedAt": changed}, repo, self.cfg)

    def _merge_failed(self, pr: dict[str, Any], why: str, err: str) -> None:
        """Say gh's answer once per pull request and head, not every round."""
        seen = f"{pr.get('url')}@{pr.get('headRefOid')}"
        said = " ".join(err.split())[:300]
        if seen in self.mem.land_failed:
            LOG.debug("could not land %s (%s): %s", pr.get("url"), why, said)
            return
        self.mem.land_failed.add(seen)
        LOG.warning("could not land %s (%s): %s", pr.get("url"), why, policy.redact(said))

    def _land_one(
        self, slug: str, pr: dict[str, Any], why: str, judge: Callable[[dict[str, Any]], str],
        fields: str = github.PR_FIELDS,
    ) -> None:  # fmt: skip
        """Merge, pinned to the head commit whose checks were read (D-26),
        unless it no longer passes ``judge`` as it stands now."""
        refused = self._now_refusal(slug, pr, judge, fields)
        if refused:
            LOG.info("not landing %s (%s): %s", pr.get("url"), why, refused)
            return
        done = self.gh.merge_pr(slug, int(pr["number"]), head=str(pr.get("headRefOid") or ""))
        if done.ok:
            health.note(self.cfg, "merged", repo=slug, pr=int(pr["number"]))
            LOG.info("landed %s (%s)", pr.get("url"), why)
        else:
            self._merge_failed(pr, why, done.err or done.out)

    def _land_labelled(self, slug: str, no_checks: bool) -> None:
        def judge(now: dict[str, Any]) -> str:
            return policy.land_refusal(now, self.cfg.trusted_authors, no_checks)

        for pr in self.gh.prs(slug, search=f"label:{tasks.LAND}") or []:
            if not may_merge_into(slug, str(pr.get("baseRefName") or "")):
                continue
            if not judge(pr):
                self._land_one(slug, pr, "label", judge)

    def _land_ready(self, repo: RepoConfig) -> None:
        """Every open pull request that is ready to land without a label."""
        for pr in self.gh.prs(repo.slug, fields=github.LAND_FIELDS) or []:
            why = policy.ready_refusal(pr, repo, self.cfg)
            if why:
                LOG.debug("not landing %s: %s", pr.get("url"), why)
                continue
            number = int(pr["number"])
            self._land_one(
                repo.slug, pr, "ready", lambda now, n=number: self._ready_now(repo, n, now),
                github.LAND_FIELDS,
            )  # fmt: skip

    def land(self) -> None:
        """Merge the pull requests a trusted author labelled for landing, and
        under ``land_ready`` those that are ready, when their checks pass.
        Runs while the line is paused or waiting to restart too: the fix for
        what stopped it usually comes this way."""
        if time.time() - self.mem.last_land < _LAND_EVERY_SEC:
            return
        self.mem.last_land = time.time()
        for slug, no_checks, repo in self._landable():
            self._land_labelled(slug, no_checks)
            if repo is not None and repo.land_ready:
                self._land_ready(repo)

    def _ops_stale(self) -> bool:
        """True when the operations repository has another installer or
        configuration for this line than its checkout here."""
        ops = self.cfg.ops
        if not ops.slug or time.time() - self.mem.last_ops < _UPDATE_EVERY_SEC:
            return self.mem.ops_stale
        self.mem.last_ops = time.time()
        if not self.git.fetch(ops.dir, ops.remote).ok:
            return self.mem.ops_stale
        theirs = self.git.tree_id(ops.dir, ops.path, f"{ops.remote}/{ops.base}")
        mine = self.git.tree_id(ops.dir, ops.path)
        self.mem.ops_stale = theirs not in ("", mine, self.mem.ops_skip)
        return self.mem.ops_stale

    def ops_updated(self) -> bool:
        """True when the line's configuration was installed anew and the
        process should end so that it is read. Only while nothing runs."""
        ops = self.cfg.ops
        if not self._ops_stale() or self.mem.active or self.planning():
            return False
        self.mem.ops_stale = False
        if not self.git.fast_forward(ops.dir, ops.remote, ops.base):
            self.mem.ops_skip = self.git.tree_id(ops.dir, ops.path, f"{ops.remote}/{ops.base}")
            LOG.error("the operations checkout %s cannot move to its base branch", ops.dir)
            return False
        done = self.runner.run(
            ["bash", "-c", ops.apply], cwd=ops.dir, timeout=ops.apply_timeout_sec
        )
        if not done.ok:
            LOG.error("installing the new configuration failed: %s", done.tail(1500))
        return True

    def _leave_running_attempts(self) -> None:
        """Attempts that still run when the line restarts (drain limit) must
        not hold the process: the pool's threads would wait for them, so the
        exit is immediate; the service manager ends their processes with the
        service, and the restart gives each a result that is not a try."""
        if not self.mem.active:
            return
        self.pool.shutdown(wait=False, cancel_futures=True)
        logging.shutdown()
        os._exit(EXIT_RESTART)

    def run_forever(self) -> int:
        health.note(self.cfg, "start")
        self.ensure_labels()
        self.reclaim()
        if not self.paused():
            self.fit()
        while True:
            self.land()
            self.review()
            self.progress()
            self.health()
            self.clean()
            self.refresh_runtime()
            if self.ops_updated() or self.updated():
                LOG.info("own code or configuration changed: restarting")
                self._leave_running_attempts()
                return EXIT_RESTART
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - one bad tick must not end a 24 h service
                LOG.exception("tick failed")
            time.sleep(self.cfg.tick_sec)
