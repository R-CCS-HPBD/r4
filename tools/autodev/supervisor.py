"""The loop: read GitHub, tend pull requests, start attempts, refill the queue.

State lives in GitHub (issue labels and marker comments, pull requests) and
in git. What this process keeps in memory is only what it can lose: which
attempts are running now, a failure counter, and two timers.
"""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import (
    agents,
    cleanup,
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
    #: The running planning turn follows one whose proposals were all refused.
    plan_again: bool = False
    cleaning: Future[int] | None = None
    last_clean: float = 0.0
    #: The tasks of the attempts that ended without a pull request since the
    #: last one that published; 0 stands for a planning turn.
    failed: list[int] = field(default_factory=list)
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
    #: Pull request heads whose failed checks were already run a second time.
    reran: set[str] = field(default_factory=set)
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


def _blocked(snap: Snapshot) -> dict[int, bool]:
    """The blocked tasks, each with whether it waits to be written again."""
    found = snap.tasks.values()
    return {t.number: tasks.REWRITE in t.labels for t in found if tasks.BLOCKED in t.labels}


class Supervisor:
    def __init__(self, cfg: Config, runner: Runner | None = None) -> None:
        self.cfg = cfg
        self.runner = runner or Runner()
        self.git = Git(self.runner)
        self.gh = GitHub(self.runner)
        self.seats = agents.Seats(cfg, self.runner)
        self.pool = ThreadPoolExecutor(max_workers=max(1, cfg.limits.max_parallel) + 1)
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
        self.mem.failed = []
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
        spread = len(set(failed)) >= min(limits.breaker_tasks, limits.breaker_failures)
        if len(failed) >= limits.breaker_failures * (1 if spread else 3):
            del failed[: len(failed) - limits.breaker_failures + 1]
            self.stuck(
                f"{len(failed) + 1} attempts on {len(set(failed))} task(s) in a row ended "
                f"without a pull request (last: {outcome.code})",
                outcome.detail,
            )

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
            gone.append(tasks.REWRITE)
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

    def _give_up(self, number: int, why: str, *, published: bool) -> None:
        """A task that published did what it says: its text is not the fault,
        and it is neither written again nor closed (2026-12-16: tasks 1284
        and 1287 were, for a base branch that was red)."""
        if published:
            self.block(number, f"it published, but its pull request does not pass ({why})")
        else:
            self.rewrite(number, why)

    def rewrite(self, number: int, why: str) -> None:
        """Stop a task that cannot pass as written and ask the planning
        agent to write it again (ADR-126 D-17)."""
        self.gh.ensure_label(self.cfg.queue, tasks.REWRITE, "autodev: to be written again")
        self.block(number, f"it cannot pass as written ({why}). The planning agent writes it again")
        self.gh.relabel(self.cfg.queue, number, [tasks.REWRITE], [])

    # ── attempts ────────────────────────────────────────────────────────────

    def _stopped_early(
        self, task: tasks.Task, counted: list[dict[str, Any]], published: bool
    ) -> bool:
        """Stop a task more attempts do not help. The repair of a red base is
        never written again: the planner is not asked while the queue is
        full. It stops only when it found nothing it can change, which is how
        it says that a person has to."""
        lost, stuck = tasks.unwinnable(counted), tasks.stuck_tests(counted)
        if repair.workflow_of(task.title):
            stuck = ()
            if lost:
                self.block(task.number, lost)
        elif lost:
            self._give_up(task.number, lost, published=published)
        elif stuck:
            self._stuck_on_tests(task.number, stuck, published=published)
        return bool(lost or stuck)

    def _stuck_on_tests(self, number: int, stuck: tuple[str, ...], *, published: bool) -> None:
        """Two attempts failed on the same tests. When other tasks fail on
        them too, the cause is outside this task (the base, the host, the
        line): it waits, and the line tries it again when it restarts."""
        why = "two attempts in a row failed on the same tests: " + ", ".join(stuck[:4])
        others = retro.others_on(self.cfg, number, stuck)
        if others:
            shown = ", ".join(f"#{other}" for other in others[:4])
            self.block(
                number, f"{why}. {shown} failed on them too: the cause may be outside this task"
            )
        else:
            self._give_up(number, why, published=published)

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
        )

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
        """Warn about a nearly full ``/tmp`` or swap; changes nothing (D-16c, D-16d)."""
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
        if head in self.mem.reran:
            return False
        self.mem.reran.add(head)
        again = self.gh.rerun_failed(repo.slug, str(pr.get("headRefName")))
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
        """Free, and every task it comes after is finished: its issue is no
        longer open in the queue (merged, or closed by a person)."""
        waits = [number for number in task.after if number in snap.tasks]
        return not waits and self._free(task, snap)

    def _plan_room(self, snap: Snapshot) -> int:
        limits = self.cfg.limits
        idle = (
            self.mem.plan is None
            and time.time() - self.mem.last_plan >= limits.plan_interval_min * 60
        )
        wanted = self.cfg.planner and idle and len(snap.ready()) < limits.queue_low_water
        spent = (
            snap.tokens_today >= limits.max_tokens_per_day
            or snap.plan_tokens_today >= limits.max_plan_tokens_per_day
        )
        if spent or not wanted:
            return 0
        return max(0, min(limits.plan_max_new, limits.max_new_issues_per_day - snap.issues_today))

    def plan(self, snap: Snapshot) -> None:
        self._file_plan()
        count = self._plan_room(snap)
        if count <= 0:
            return
        queued = [task.title for task in snap.tasks.values()]
        held = [(task.number, task.scope) for task in snap.tasks.values()]
        again = {t.number: t.title for t in snap.tasks.values() if tasks.REWRITE in t.labels}
        self.mem.last_plan, self.mem.plan_rewrites = time.time(), tuple(again)
        self.mem.plan = self.pool.submit(
            planner.run, self.cfg, self.git, self.seats, queued, count, again, self.runner, held
        )
        LOG.info("planning: up to %s new tasks", count)

    def _file_plan(self) -> None:
        future = self.mem.plan
        if future is None or not future.done():
            return
        self.mem.plan = None
        error = future.exception()
        found, why = ([], repr(error)) if error else future.result()
        if why:
            LOG.warning("planning did not run: %s", why)
            self.mem.last_plan = 0.0
            self._count(Outcome(pipeline.INFRA, "planner_not_run", why))
            return
        self._replaced(self._file(found))
        # A turn that found work is followed by the next one at once while
        # the queue is short; an empty one waits out the interval. One whose
        # proposals were all refused is told why, at once but only once.
        again = not found and not self.mem.plan_again and bool(planner.last_refused(self.cfg))
        self.mem.plan_again = again
        self.mem.last_plan = 0.0 if found or again else self.mem.last_plan

    def _file(self, found: list[dict[str, str]]) -> dict[str, int]:
        """File the proposals in order; the new issue of each task that was
        written again, by the number of the one it replaces."""
        return dict(self._create_tasks(found))

    def _create_tasks(
        self, found: list[dict[str, str]], urgent: bool = False
    ) -> list[tuple[str, int]]:
        """File the proposals in order: (what each replaces, its number)."""
        model, filed, made_all = self.cfg.seat_model("plan"), {}, []
        for item in found:
            first = [filed[title] for title in planner.after_of(item) if filed.get(title)]
            made = self.gh.create_issue(
                self.cfg.queue,
                item["title"],
                planner.issue_body(item, model, first),
                planner.issue_labels(urgent),
            )
            number = pipeline.pr_number(made.out.strip())
            filed[planner.normal(item["title"])] = number
            made_all.append((item.get("replaces", ""), number))
        LOG.info("planning: %s task(s) filed", len(found))
        return made_all

    def _replaced(self, new: dict[str, int]) -> None:
        """Close only tasks with a successfully created replacement.

        Leave omitted or failed rewrites open without repeating comments.
        """
        shown, self.mem.plan_rewrites = self.mem.plan_rewrites, ()
        for number in shown:
            by = new.get(str(number), 0)
            if by > 0:
                self.gh.close_issue(self.cfg.queue, number, f"Written again as #{by}.")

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
        self.revive(snap)
        self.babysit(snap)
        self.trains(snap)
        self.dispatch(snap)
        self.plan(snap)

    def _wait(self) -> None:
        """A tick that starts no work. While the line waits to restart on new
        code, a planning turn that ended is filed here: until 2026-12-16 it
        was filed only by a tick that starts work, and the restart waits for
        no plan to be pending, so the line stood still."""
        if self.mem.stale or self.mem.ops_stale:
            self._file_plan()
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
        self.mem.stale = theirs != self.mem.own_tree
        return self.mem.stale

    def updated(self) -> bool:
        """True when the process should end so that the service manager
        starts this tool's new code: the base branch has it, nothing runs, and
        the checkout holds it (moved here, or by someone else's pull)."""
        if not self._stale() or self.mem.active or self.mem.plan is not None:
            return False
        repo = next(r for r in self.cfg.repos.values() if r.path == ".")
        self.git.fast_forward(self.cfg.checkout, repo.remote, repo.base)
        return self.git.tree_id(self.cfg.checkout, SELF_PATH) != self.mem.own_tree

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
        if not self._ops_stale() or self.mem.active or self.mem.plan is not None:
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
                return EXIT_RESTART
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - one bad tick must not end a 24 h service
                LOG.exception("tick failed")
            time.sleep(self.cfg.tick_sec)
