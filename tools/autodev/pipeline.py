"""One attempt at one task: work, screen, gate, commit, review, publish.

Each step returns ``None`` to go on or an :class:`Outcome` to stop. The order
is fixed and a later step never runs after an earlier one stopped, so nothing
is pushed that the gate or the reviewer refused.
"""

from __future__ import annotations

import shlex
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from . import agents, carry, policy, turns
from .config import Config, RepoConfig
from .github import GitHub
from .gitops import Git
from .shell import Runner
from .tasks import CI_OK, HOLD, Task, size_note

PR = "pr"
FAILED = "failed"
INFRA = "infra"
STOPPED = "stopped"

#: Worker issue codes that void the measurement (ADR-120 D-2, D-3).
_VOIDING = ("worker_committed", "refs_changed", "measure_failed", "patch_changed")
#: A stop requested by the no-change watchdog is ordinary only with these
#: report markers; any other issue keeps the existing recovery path.
_WATCHDOG_STOP_ISSUES = frozenset(("stopped", "no_files_modified"))


#: The complexity check of each repository: the parent's, then UMRS's.
RATCHETS = ("tools/complexity_baseline.py", "ratchets/complexity_baseline.py")
PARENT_BASELINE = "tools/complexity_baseline_parent.json"
RATCHET_SEC = 120


@dataclass(frozen=True)
class Outcome:
    """How an attempt ended. ``failed`` uses an attempt and is retried,
    ``infra`` is retried without using one, ``stopped`` is never retried."""

    kind: str
    code: str
    detail: str = ""
    url: str = ""
    holds: tuple[str, ...] = ()
    #: What the attempt did, for the issue: measured lines first, the
    #: worker's own account marked as a claim.
    summary: tuple[str, ...] = ()
    #: Added and removed lines of the whole change, once it was screened.
    lines: int = 0


@dataclass
class Job:
    task: Task
    repo: RepoConfig
    attempt: int
    branch: str
    notes: list[str] = field(default_factory=list)
    feedback: str = ""
    ci_log: str = ""
    pr_number: int = 0
    #: The record of the task this one replaces ("" when it replaces none).
    before: str = ""

    @property
    def fix(self) -> bool:
        """True when the attempt continues the branch of an open pull request."""
        return self.pr_number > 0

    @property
    def task_id(self) -> str:
        return f"ad-{self.task.number}-{self.attempt}"

    @property
    def turn(self) -> int:
        """Which of several work models this attempt gets (``Config.seat_model``)."""
        return self.task.number + self.attempt


def pr_number(url: str) -> int:
    """The number at the end of a pull request URL; 0 when there is none."""
    last = url.rstrip("/").rsplit("/", 1)[-1]
    return int(last) if last.isdigit() else 0


def _log_tail(record: Path, name: str, chars: int = 3000) -> str:
    path = record / name
    if path.is_symlink() or not path.is_file():
        return ""
    return path.read_text(encoding="utf-8", errors="replace")[-chars:]


def _claim(report: dict[str, Any]) -> str:
    """The model's own final words: a claim, kept apart from what was measured."""
    claimed = report.get("claimed")
    return str(claimed.get("summary", "")) if isinstance(claimed, dict) else ""


#: Refs the line itself moves while a worker is in its turn: a fetch, a
#: second attempt's branch and commit, a review or planning tree. `r4 worker`
#: reports every moved ref of the repository ("its doing or somebody else's");
#: with two attempts at once the somebody else is this supervisor, and an
#: honest attempt was voided (seen on the first host run, 2026-12-15).
_LINE_REFS = ("refs/remotes/", "refs/heads/autodev/")


def foreign_refs(report: dict[str, Any], prefix: str) -> list[str]:
    """The moved refs the line cannot account for. ``HEAD`` (the worker
    changed branch) and every branch that is not the line's stay here."""
    own = (*_LINE_REFS, f"refs/heads/{prefix}")
    return [str(ref) for ref in report.get("refs_changed") or [] if not str(ref).startswith(own)]


def standing_issues(
    report: dict[str, Any], prefix: str, base: str, synced: bool
) -> tuple[list[str], list[str]]:
    """``(issues, foreign refs)`` of a report, less the moves of refs that the
    line made itself. One answer for judging an attempt and for keeping its
    work: when only the first knew of ``synced``, every failed attempt during
    which the clone was updated lost its work (2026-12-22)."""
    foreign = foreign_refs(report, prefix)
    if synced and foreign == [f"refs/heads/{base}"]:
        foreign = []
    issues = [str(c) for c in report.get("issues", []) if foreign or c != "refs_changed"]
    return issues, foreign


def without_gate(check: str, gate: str) -> str:
    """The task check without the repository gate. The line runs the gate
    itself; a planned check that also calls it ran it a second time, inside
    the worker, where its test stage fails for the place it runs in (task
    1168, 2026-12-15)."""
    script = next((word for word in shlex.split(gate) if word.endswith(".sh")), "")
    parts = [part.strip() for part in check.split("&&")]
    return " && ".join(part for part in parts if part and not (script and script in part))


def _no_verdict(report: dict[str, Any], approved: bool, findings: list[str]) -> bool:
    """True when the reviewing turn did not finish and left no decision: the
    reviewer's failure, not a rejection of the change (task 1162, 2026-12-15:
    a review that ran into its time limit was counted against the task)."""
    unread = findings == [agents.NO_VERDICT]
    return not approved and unread and report.get("status") != "completed"


def _review_outcome(report: dict[str, Any], approved: bool, findings: list[str]) -> Outcome | None:
    if agents.is_infra(report) or _no_verdict(report, approved, findings):
        return Outcome(INFRA, "reviewer_not_run", agents.claimed_summary(report))
    if approved:
        return None
    return Outcome(FAILED, "review_rejected", "\n".join(f"- {t}" for t in findings))


def _voiding_issues(issues: list[str], sandbox: str) -> list[str]:
    found = [code for code in issues if code in _VOIDING]
    if sandbox == "on" and "sandbox_off" in issues:
        found.append("sandbox_off")
    return found


def _unfinished(
    report: dict[str, Any], issues: list[str], record: Path, resumed: bool
) -> Outcome | None:
    if report.get("status") != "completed":
        # Its own word that work remains is no sign of a task too large.
        code = "work_remains" if "work_remains" in issues else str(report.get("status"))
        return Outcome(FAILED, code, _claim(report))
    if "validation_failed" in issues:
        return Outcome(FAILED, "validation_failed", _log_tail(record, "validate-task.log"))
    # A resumed attempt may find the kept work already right and add nothing.
    if not report.get("modified_files") and not resumed:
        return Outcome(FAILED, "no_change", _claim(report))
    return None


def _voided(voiding: list[str], issues: list[str], foreign: list[str], base: str) -> Outcome:
    """The attempt is thrown away. When all that moved besides the line's
    own refs is the clone's base branch, an update of the clone did it (the
    installer, 2026-12-15: four attempts at once), not the worker: the
    attempt is still void, but it is not the task's try."""
    if voiding == ["refs_changed"] and base and set(foreign) == {f"refs/heads/{base}"}:
        return Outcome(INFRA, "base_moved", f"the clone's {base} branch moved during the turn")
    return Outcome(FAILED, voiding[0], f"issues: {', '.join(issues)}")


def work_failure(
    report: dict[str, Any],
    record: Path,
    sandbox: str,
    prefix: str,
    resumed: bool = False,
    base: str = "",
    synced: bool = False,
) -> Outcome | None:
    """Why a work report cannot go on; None when it can. ``prefix`` is the
    line's branch prefix: refs under it are the line's own doing. ``resumed``:
    the tree started with the kept work of an earlier attempt. ``synced``:
    the clone's base branch is at its remote's now, so a move of it was an
    update of the clone, not the worker's doing (2026-12-22: two pulls of the
    line's checkout threw away the work of every running attempt and tripped
    the breaker twice)."""
    issues, foreign = standing_issues(report, prefix, base, synced)
    if agents.is_infra(report):
        return Outcome(INFRA, "worker_not_run", _claim(report))
    voiding = _voiding_issues(issues, sandbox)
    if voiding:
        return _voided(voiding, issues, foreign, base)
    return _unfinished(report, issues, record, resumed)


def _measured(job: Job, cfg: Config, report: dict[str, Any]) -> list[str]:
    stat, usage = report.get("diff_stat", {}), report.get("usage", {})
    check = job.task.validate if job.task.validate else "none given"
    gate = job.repo.gate if job.repo.gate else "none configured"
    return [
        f"- Worker: `{job.task_id}` on `{report.get('model')}`, attempt {job.attempt}, "
        f"{report.get('seconds')} s, {report.get('tool_calls')} tool calls, "
        f"{usage.get('total_tokens')} tokens",
        f"- Change: {stat.get('files')} file(s), +{stat.get('insertions')} -{stat.get('deletions')}",
        f"- Task check: `{check}`",
        f"- Gate: `{gate}` passed before the commit",
        report.get("review_note")
        or f"- Reviewing agent (`{cfg.seat_model('review', job.turn)}`): approved",
    ]


#: The steps of an attempt, as a reader of the issue would name them.
STEPS = {
    "_work": "the work turn",
    "_check": "the task check",
    "_screen": "the credential screen",
    "_gate": "the repository gate",
    "_review": "the reviewing agent",
    "_commit": "the commit",
    "_publish": "the push and the pull request",
}


def _tokens(report: dict[str, Any]) -> str:
    total = int((report.get("usage") or {}).get("total_tokens") or 0)
    return f"{total / 1e6:.2f} M tokens" if total >= 10_000 else f"{total} tokens"


def _turn_line(seat: str, report: dict[str, Any]) -> str:
    return (
        f"- {seat} (`{report.get('model')}`): {report.get('seconds')} s, "
        f"{report.get('tool_calls')} tool calls, {_tokens(report)}"
    )


def _change_line(report: dict[str, Any]) -> str:
    files = [str(name) for name in report.get("modified_files") or []]
    if not files:
        return "- Changed: nothing"
    stat = report.get("diff_stat") or {}
    named = ", ".join(f"`{name}`" for name in files[:8]) + (" …" if len(files) > 8 else "")
    return (
        f"- Changed: {len(files)} file(s), +{stat.get('insertions')} "
        f"-{stat.get('deletions')}: {named}"
    )


def _claim_line(who: str, report: dict[str, Any]) -> list[str]:
    said = " ".join(policy.redact(_claim(report)).split())
    if not said:
        return []
    short = said if len(said) <= 600 else said[:600].rsplit(" ", 1)[0] + " …"
    return [f"- {who} says (a claim, not measured): {agents.quoted(short)}"]


def _steps_line(stopped_at: str) -> str:
    names = list(STEPS)
    if stopped_at not in STEPS:
        return "- Passed: " + "; ".join(STEPS.values())
    passed = [STEPS[name] for name in names[: names.index(stopped_at)]]
    return f"- Stopped at {STEPS[stopped_at]}" + (
        f"; passed: {'; '.join(passed)}" if passed else ""
    )


def attempt_summary(
    report: dict[str, Any], review: dict[str, Any], stopped_at: str
) -> tuple[str, ...]:
    """What one attempt did, in a few lines. Empty when no turn ran."""
    if not report or agents.is_infra(report):
        return ()
    lines = [_turn_line("Worker", report), _change_line(report), *_claim_line("The worker", report)]
    lines += [policy.redact(line) for line in agents.handoff_lines(report)]
    if review and not agents.is_infra(review):
        lines += [_turn_line("Reviewer", review), *_claim_line("The reviewer", review)]
    return (*lines, _steps_line(stopped_at))


def _titled(title: str, items: list[str]) -> list[str]:
    return ["", f"## {title}", "", *[f"- {text}" for text in items]] if items else []


def pr_body(
    job: Job, cfg: Config, report: dict[str, Any], findings: list[str], holds: list[str]
) -> str:
    opening = "Closes #" if job.repo.slug == cfg.queue else "Development line task "
    lines = [
        "## Summary",
        "",
        f"{opening}{job.task.number}: {job.task.title}",
        "",
        "Written and reviewed by agents without a person in the turn (ADR-126). "
        "The figures below are measured by `r4 worker` and the supervisor; the "
        "model's own summary is quoted last and is a claim, not evidence.",
        "",
        "## Validation",
        "",
        *_measured(job, cfg, report),
        *[f"  - note: {text}" for text in findings],
        *_titled("Held for the maintainer", holds),
        *_titled("The worker's claim", [policy.redact(_claim(report)).strip()]),
    ]
    return "\n".join([*lines, ""])


#: Output of a check that could not run because the host is full. It says
#: nothing about the change (2026-12-16: ``/tmp`` out of inodes failed the
#: gate for two approved changes).
_HOST_FULL = ("No space left on device", "Errno 28", "Disk quota exceeded")
_LINE_MOVES_LOCK = threading.Lock()


def _stopped(code: str, output: str) -> Outcome:
    """A failed check: the task's fault, unless the host was full."""
    if any(mark in output for mark in _HOST_FULL):
        return Outcome(INFRA, "host_full", output)
    return Outcome(FAILED, code, output)


class _LineFastForwards:
    """Fast-forwards made through the supervisor's shared ``Git`` object.

    A worker runs in another process and cannot add to this record. One
    wrapper is shared by attempts using the same object, so direct ``Git``
    users and tests keep its original interface.
    """

    def __init__(self, git: Git) -> None:
        self.git = git
        self._lock = threading.Lock()
        self._moves: dict[tuple[Path, str, str], list[tuple[str, str]]] = {}
        self._original = git.fast_forward
        git.fast_forward = self.fast_forward  # type: ignore[method-assign]

    @classmethod
    def installed(cls, git: Git) -> _LineFastForwards:
        """Install once per ``Git`` object, including for concurrent attempts."""
        with _LINE_MOVES_LOCK:
            found = git.__dict__.get("_autodev_line_moves")
            if not isinstance(found, cls):
                found = cls(git)
                git.__dict__["_autodev_line_moves"] = found
            return found

    def fast_forward(self, checkout: Path, remote: str, base: str) -> bool:
        """Record only a real move, after the original operation succeeds."""
        before = self.git.rev(checkout, "HEAD")
        moved = self._original(checkout, remote, base)
        after = self.git.rev(checkout, "HEAD")
        if moved and before and after and before != after:
            key = (checkout.resolve(), remote, base)
            with self._lock:
                self._moves.setdefault(key, []).append((before, after))
        return moved

    def moves(self, checkout: Path, remote: str, base: str) -> list[tuple[str, str]]:
        """A stable copy of the line's moves for one base branch."""
        with self._lock:
            return list(self._moves.get((checkout.resolve(), remote, base), []))


class _NoChangeWatchdog:
    """Ask the existing worker control to end a work turn with no task edits."""

    def __init__(self, attempt: Attempt, grace: int) -> None:
        self._attempt = attempt
        self._grace = grace
        self._base = carry.tree_base(attempt.git, attempt.worktree) if grace else ""
        self._stopped = threading.Event()
        self._timer = threading.Timer(grace, self._stop)
        self._timer.daemon = True

    @property
    def stopped(self) -> bool:
        return self._stopped.is_set()

    def __enter__(self) -> _NoChangeWatchdog:
        if self._grace:
            self._timer.start()
        return self

    def __exit__(self, *_args: Any) -> None:
        if self._grace:
            self._timer.cancel()
            self._timer.join()

    def _stop(self) -> None:
        attempt = self._attempt
        if not self._base or carry.work_files(attempt.git, attempt.worktree, self._base):
            return
        done = attempt.runner.run(
            [attempt.cfg.r4_bin, "worker", "stop", attempt.job.task_id, "--now"],
            cwd=attempt.repo_dir,
            timeout=60,
        )
        if done.ok:
            self._stopped.set()


class Attempt:
    def __init__(
        self, cfg: Config, runner: Runner, git: Git, gh: GitHub, seats: agents.Seats, job: Job
    ) -> None:
        self.cfg, self.runner, self.git, self.gh, self.seats, self.job = (
            cfg,
            runner,
            git,
            gh,
            seats,
            job,
        )
        self.repo_dir = cfg.repo_dir(job.repo)
        self.worktree = cfg.state_dir / "worktrees" / job.repo.name / job.task_id
        self.record = self.repo_dir / ".r4" / "workers" / job.task_id
        self.report: dict[str, Any] = {}
        self.findings: list[str] = []
        self.holds: list[str] = []
        self.url = ""
        self.head = ""
        self.review: dict[str, Any] = {}
        self.stopped_at = ""
        self.base = ""
        self._line_moves = _LineFastForwards.installed(git)
        self.local_base = ""
        #: The clone's base branch moved only by the line, as of the work turn's end.
        self.synced = False
        self.lines = 0
        self.kept: tuple[str, ...] = ()
        self.carry = carry.Carry(cfg.state_dir, job.repo.name, job.task.number)
        #: The commit the reviewer read while the gate ran ("" when none did).
        self.reviewed = ""
        #: True when the change touches CI and the screen found nothing taken away.
        self.ci_ok = False

    # ── the attempt ─────────────────────────────────────────────────────────

    def run(self) -> Outcome:
        opened = self._open()
        try:
            outcome = opened or self._steps()
            said = [
                *attempt_summary(self.report, self.review, self.stopped_at),
                *self._keep(outcome),
            ]
            return replace(outcome, summary=tuple(said), lines=self.lines)
        finally:
            self.git.worktree_remove(self.repo_dir, self.worktree, self.job.branch)

    def _steps(self) -> Outcome:
        for step in (
            self._work,
            self._check,
            self._screen,
            self._judge,
            self._commit,
            self._confirm,
            self._publish,
        ):
            stopped = step()
            if stopped is not None:
                self.stopped_at = self.stopped_at or step.__name__
                return stopped
        return Outcome(PR, "published", url=self.url, holds=tuple(self.holds))

    def _trusted(self) -> bool:
        """True when what the work turn left may be a starting point: it ran,
        and nothing voided its measurement."""
        repo = self.job.repo
        issues, _ = standing_issues(self.report, repo.branch_prefix, repo.base, self.synced)
        ran = bool(self.report) and "not_started" not in issues
        return ran and not _voiding_issues(issues, self.cfg.sandbox)

    def _keep(self, outcome: Outcome) -> list[str]:
        """Keep the change of an attempt that did not publish, for the next
        one; drop it when the task is done, stopped, or failing the same way."""
        job = self.job
        if outcome.kind in (PR, STOPPED):
            self.carry.drop()
            if outcome.kind == PR:
                self.carry.sign(job.task_id, on_branch=True)
            return []
        if not self._trusted():
            return []
        if not self._files():
            self.carry.sign(job.task_id, on_branch=job.fix)
            return []
        saved = self.carry.save(self.git, self.worktree, self.base, self._files(), outcome.code)
        if saved:
            self.carry.sign(job.task_id, on_branch=job.fix)
            size = sum(carry.stat_of(self.carry.text()))
            return [
                "- The change is kept: the next attempt continues from it.",
                size_note(size, len(self._files())),
            ]
        return ["- The change is not kept: the next attempt starts from an empty tree."]

    def _bash(self, command: str, timeout: float):
        return self.runner.run(["bash", "-c", command], cwd=self.worktree, timeout=timeout)

    def _open(self) -> Outcome | None:
        repo = self.job.repo
        fetched = self.git.fetch(self.repo_dir, repo.remote)
        if not fetched.ok:
            return Outcome(INFRA, "fetch_failed", fetched.tail(800))
        start = f"{repo.remote}/{self.job.branch if self.job.fix else repo.base}"
        added = self.git.worktree_add(self.repo_dir, self.worktree, self.job.branch, start)
        if not added.ok:
            return Outcome(INFRA, "worktree_failed", added.tail(800))
        self.local_base = self.git.rev(self.repo_dir, f"refs/heads/{repo.base}")
        prepared = self._bash(repo.prepare, 1800) if repo.prepare else None
        if prepared is not None and not prepared.ok:
            return Outcome(INFRA, "prepare_failed", prepared.tail(1500))
        self.base = self.git.rev(self.worktree, "HEAD")
        self.kept = self.carry.restore(self.git, self.worktree)
        return None

    def _continues(self) -> str:
        """The attempt before this one, when its conversation goes on here."""
        job = self.job
        here = self.carry.left(f"ad-{job.task.number}-{job.attempt - 1}", on_branch=job.fix)
        return turns.to_continue(self.record.parent, job.task.number, job.attempt, here)

    def _work(self) -> Outcome | None:
        job = self.job
        watchdog = _NoChangeWatchdog(self, self.cfg.limits.no_change_grace_sec)
        with watchdog:
            self.report = self.seats.run(
                self.repo_dir,
                task_id=job.task_id,
                text=agents.work_text(
                    job.task,
                    job.notes,
                    job.feedback,
                    job.ci_log,
                    job.repo.pythonpath,
                    bool(self.kept),
                    job.before,
                ),
                worktree=self.worktree,
                seat="work",
                turn=job.turn,
                continues=self._continues(),
            )
        self.synced = self._base_synced()
        outcome = work_failure(
            self.report,
            self.record,
            self.cfg.sandbox,
            self.job.repo.branch_prefix,
            bool(self.kept),
            self.job.repo.base,
            self.synced,
        )
        issues = set(self.report.get("issues") or [])
        if (
            watchdog.stopped
            and outcome is not None
            and outcome.kind == FAILED
            and outcome.code == "stopped"
            and self.report.get("status") == "stopped"
            and issues <= _WATCHDOG_STOP_ISSUES
            and not carry.work_files(self.git, self.worktree, watchdog._base)
        ):
            return Outcome(FAILED, "no_change", _claim(self.report))
        return outcome

    def _base_synced(self) -> bool:
        """The base is at its remote, or behind it only by recorded line moves."""
        repo = self.job.repo
        here = self.git.rev(self.repo_dir, f"refs/heads/{repo.base}")
        remote = self.git.rev(self.repo_dir, f"refs/remotes/{repo.remote}/{repo.base}")
        if not here or not self.local_base or not remote:
            return False
        if self.local_base == here == remote:
            return True
        moves = self._line_moves.moves(self.repo_dir, repo.remote, repo.base)
        return self._line_base_at(moves, here, remote)

    def _line_base_at(self, moves: list[tuple[str, str]], here: str, remote: str) -> bool:
        """Follow only this line's fast-forwards from the attempt's base."""
        current = self.local_base
        matched = False
        for before, after in moves:
            if before == current:
                current = after
                matched = True
        # An earlier line tip may be a worker rollback; only the last one counts.
        if not matched or current != here:
            return False
        return self.git.run(self.repo_dir, "merge-base", "--is-ancestor", here, remote).ok

    def _check(self) -> Outcome | None:
        """The task's own check, run by the line in the work tree like the
        gate. Until 2026-12-15 the worker ran it: inside its sandbox and with
        its environment, where checks failed for reasons that were not the
        change's (a nested sandbox, the agent profile, a second gate run)."""
        repo = self.job.repo
        check = without_gate(self.job.task.validate, repo.gate)
        if not check:
            return None
        done = self._bash(repo.with_sources(self.worktree, check), repo.gate_timeout_sec)
        return None if done.ok else _stopped("validation_failed", done.tail())

    def _files(self) -> list[str]:
        """The files of the whole change: kept work and this turn's."""
        return sorted(name for name in {*self.kept, *self._reported()} if not carry.scratch(name))

    def _reported(self) -> list[str]:
        return [str(name) for name in self.report.get("modified_files") or []]

    def _whole_patch(self) -> str:
        """The change to screen and to size. With kept work it is the tree
        against its base, not this turn's part of it."""
        if not self.kept and not any(map(carry.scratch, self._reported())):
            return _log_tail(self.record, "patch.diff", chars=10**9)
        patch = carry.patch_of(self.git, self.worktree, self.base, self._files())
        added, removed = carry.stat_of(patch)
        stat = {"files": len(self._files()), "insertions": added, "deletions": removed}
        self.report = {**self.report, "diff_stat": stat}
        return patch

    def _screen(self) -> Outcome | None:
        hits = policy.secret_lines(self._whole_patch())
        if hits:
            return Outcome(STOPPED, "secret_shaped_text", f"patch.diff lines {hits[:10]}")
        stat = self.report.get("diff_stat") or {}
        self.lines = int(stat.get("insertions") or 0) + int(stat.get("deletions") or 0)
        self.holds = policy.hold_reasons(self._files(), self.lines, self.cfg)
        self._screen_ci()
        return None

    def _screen_ci(self) -> None:
        """A change to CI is compared with what CI was: something taken away
        holds the pull request for a person, nothing taken away earns the
        label without which the line does not merge it."""
        changed = policy.ci_files(self._files())
        if not changed:
            return
        before, after = {}, {}
        for name in changed:
            was = self.git.run(self.worktree, "show", f"{self.base}:{name}")
            before[name] = was.out if was.ok else ""
            now = self.worktree / name
            after[name] = now.read_text(encoding="utf-8", errors="replace") if now.is_file() else ""
        weak = policy.ci_weakening(before, after)
        self.holds += ["weakens CI: " + "; ".join(weak[:6])] if weak else []
        self.ci_ok = not weak

    def _gate(self) -> Outcome | None:
        repo = self.job.repo
        if not repo.gate:
            return None
        files = " ".join(shlex.quote(name) for name in self._files())
        gate = repo.with_sources(self.worktree, repo.gate.replace("{files}", files))
        done = self._bash(gate, repo.gate_timeout_sec)
        return None if done.ok else _stopped("gate_failed", done.tail())

    def _python_files(self) -> list[str]:
        """The changed Python files that still exist."""
        files = [name for name in self._files() if name.endswith(".py")]
        return [name for name in files if (self.worktree / name).is_file()]

    def _ratchet_command(self) -> str:
        """The complexity check of the changed Python files, "" when the
        repository has no gate, no such check, or nothing to measure."""
        script = next((name for name in RATCHETS if (self.worktree / name).is_file()), "")
        named = " ".join(map(shlex.quote, self._python_files()))
        if not (self.job.repo.gate and script and named):
            return ""
        baseline = f"COMPLEXITY_BASELINE_FILE={PARENT_BASELINE} " if script == RATCHETS[0] else ""
        return f"{baseline}python {script} check {named}"

    def _ratchet(self) -> Outcome | None:
        """The gate's complexity check alone, before a reviewer is started: it
        takes a second, and 31 of the 67 gate failures of 2026-12-31 were
        this one (D-32c). Only its own "no" (exit 1) stops the attempt here;
        anything else is left to the gate."""
        command = self._ratchet_command()
        if not command:
            return None
        done = self._bash(self.job.repo.with_sources(self.worktree, command), RATCHET_SEC)
        return _stopped("gate_failed", done.tail()) if done.code == 1 else None

    def _commit(self) -> Outcome | None:
        job = self.job
        message = (
            f"autodev: {job.task.title} (task {job.task.number})\n\n"
            f"Attempt {job.attempt}, worker {job.task_id} on {self.report.get('model')} "
            f"through r4 worker (ADR-120), unattended line (ADR-126)."
        )
        hooks = job.repo.sources_env(self.worktree)
        if self.kept and not carry.uncheckpoint(self.git, self.worktree, self.base):
            return Outcome(INFRA, "checkpoint_failed", "the kept work could not be folded in")
        files = carry.live(self.git, self.worktree, self.base, self._files())
        done = self.git.commit(self.worktree, files, message, hooks)
        self.head = self.git.rev(self.worktree, "HEAD")
        return None if done.ok else _stopped("commit_refused", done.tail())

    def _light(self) -> bool:
        """True when the change gets no reviewing turn (and says why)."""
        light = policy.light_review(self._files(), self.lines, self.cfg)
        if light:
            self.report = {**self.report, "review_note": f"- Reviewing agent: not run ({light})"}
        return bool(light)

    def _judge(self) -> Outcome | None:
        """The gate and the reviewing agent at the same time (2026-12-15: one
        waited for the other, and neither needs the other's result). The
        reviewer reads a commit of the change made beside the work tree; the
        gate's failure comes first, since it is the cheaper one to act on."""
        title = f"autodev: {self.job.task.title} (task {self.job.task.number}), for review"
        early = self._ratchet()
        if early or self._light():
            return self._stop("_gate", early or self._gate())
        seen = carry.snapshot(self.git, self.worktree, self.base, self._files(), title)
        if not seen:
            return self._stop("_gate", self._gate())
        with ThreadPoolExecutor(max_workers=1) as pool:
            reviewing = pool.submit(self._review, seen)
            gate = self._gate()
            review = reviewing.result()
        self.reviewed = seen
        return self._stop("_gate", gate) or self._stop("_review", review)

    def _stop(self, step: str, outcome: Outcome | None) -> Outcome | None:
        if outcome is not None:
            self.stopped_at = step
        return outcome

    def _confirm(self) -> Outcome | None:
        """What is pushed is what was reviewed. When the commit differs from
        the commit the reviewer read (a hook changed a file, or no review ran
        beside the gate), the commit itself is reviewed now."""
        if self._light() or carry.same_tree(self.git, self.worktree, self.reviewed, self.head):
            return None
        return self._stop("_review", self._review(self.head, "-c-r"))

    def _before(self, commit: str) -> tuple[str, bool]:
        """The commit the task's change started from, and whether commits of
        the task lie between it and ``commit``. An attempt that continues an
        open pull request starts at that branch: the parent of what it adds
        is the task's own published work, not the code before the task."""
        repo = self.job.repo
        found = self.git.run(
            self.repo_dir, "merge-base", commit, f"refs/remotes/{repo.remote}/{repo.base}"
        )
        before = found.out.strip() if found.ok else ""
        return before, bool(before) and before != self.git.rev(self.repo_dir, f"{commit}~1")

    def _review(self, commit: str, suffix: str = "-r") -> Outcome | None:
        job = self.job
        review_id, branch = f"{job.task_id}{suffix}", f"autodev/review-{job.task_id}"
        tree = self.worktree.with_name(review_id)
        added = self.git.worktree_add(self.repo_dir, tree, branch, commit)
        if not added.ok:
            return Outcome(INFRA, "worktree_failed", added.tail(800))
        try:
            if self.job.repo.prepare:
                # The reviewer may run the repository's checks too; a failed
                # prepare only limits what it can run, the verdict still counts.
                self.runner.run(["bash", "-c", self.job.repo.prepare], cwd=tree, timeout=1800)
            report = self.seats.run(
                self.repo_dir,
                task_id=review_id,
                text=agents.review_text(job.task, job.repo.pythonpath, *self._before(commit)),
                worktree=tree,
                seat="review",
                turn=job.turn,
            )
            self.review = report
            approved, self.findings = agents.verdict(tree)
        finally:
            self.git.worktree_remove(self.repo_dir, tree, branch)
        return _review_outcome(report, approved, self.findings)

    def _publish(self) -> Outcome | None:
        job, repo = self.job, self.job.repo
        if self.git.rev(self.worktree, "HEAD") != self.head:
            # What is pushed is the commit that was reviewed, or nothing.
            return Outcome(FAILED, "head_moved", "the branch moved after the commit was made")
        pushed = self.git.push(
            self.worktree, repo.remote, job.branch, repo.sources_env(self.worktree)
        )
        if not pushed.ok:
            return Outcome(FAILED, "push_refused", pushed.tail())
        if job.fix:
            self.gh.pr_comment(
                repo.slug, job.pr_number, f"Attempt {job.attempt} pushed a fix (`{job.task_id}`)."
            )
            self._label(job.pr_number)
            return None
        body = pr_body(job, self.cfg, self.report, self.findings, self.holds)
        title = f"autodev: {job.task.title} (task {job.task.number})"
        made = self.gh.create_pr(
            repo.slug, head=job.branch, base=repo.base, title=title, body=body, draft=repo.draft
        )
        if not made.ok:
            return Outcome(FAILED, "pr_failed", made.tail())
        self.url = made.out.strip().splitlines()[-1] if made.out.strip() else ""
        self._label(pr_number(self.url))
        return None

    def _label(self, number: int) -> None:
        """Held for a person, or (a change to CI that passed its screen) free
        to merge. A fix that weakens CI holds a pull request that was free."""
        label = HOLD if self.holds else (CI_OK if self.ci_ok else "")
        if number and label:
            self.gh.pr_label(self.job.repo.slug, number, label)
