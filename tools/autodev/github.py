"""GitHub through the ``gh`` CLI: the host's own login, no token in this process."""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import quote

from .shell import Result, Runner

LOG = logging.getLogger("autodev")

_ISSUE_FIELDS = "number,title,body,author,labels,createdAt,state"
PR_FIELDS = (
    "number,title,url,headRefName,baseRefName,labels,mergeable,statusCheckRollup,isDraft,"
    "additions,deletions,files,changedFiles,comments,createdAt,mergedAt,closedAt,state,mergeCommit,"
    "headRefOid,author"
)
#: What landing a ready pull request also reads (ADR-126 D-26): a reviewer's
#: change request holds it.
LAND_FIELDS = PR_FIELDS + ",reviewDecision,latestReviews,reviews"
#: A train pull request's record is in its body (ADR-130).
TRAIN_FIELDS = PR_FIELDS + ",body"
#: The newest base change of a pull request; ``gh pr view`` does not give it.
_BASE_CHANGED = (
    "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name)"
    "{pullRequest(number:$number){timelineItems(itemTypes:[BASE_REF_CHANGED_EVENT],last:1)"
    "{nodes{... on BaseRefChangedEvent{createdAt}}}}}}"
)


_STAMP_RE = re.compile(r"^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ")
#: The job that only adds up the others: its log is a list of results.
_SUMMARY_JOBS = ("CI Success",)
_BEFORE_ERROR = 12
#: How the test runners used here name a failed test: TAP (node), pytest, vitest.
_FAILED_TEST_RE = re.compile(r"\s*(not ok \d|FAILED\s|FAIL\s|[✗×✖]\s)")
_NAMED_MAX, _AFTER_NAMED = 6, 9


def _steps(log: str) -> dict[tuple[str, str], list[str]]:
    """The lines of a ``gh run view --log-failed`` text by job and step."""
    found: dict[tuple[str, str], list[str]] = {}
    for line in log.splitlines():
        job, _, rest = line.partition("\t")
        step, _, text = rest.partition("\t")
        if job not in _SUMMARY_JOBS:
            found.setdefault((job, step), []).append(_STAMP_RE.sub("", text))
    return found


def _named(lines: list[str]) -> list[str]:
    """The tests a step names as failed, each with the lines after it. A test
    runner prints them far above its last lines (2026-12-17, task 1505:
    "not ok 295 - PARITY.md is generated from the current matrix" stood 1500
    lines above the "# fail 1" that three fix attempts were given, and each
    found nothing to change)."""
    hits = [n for n, text in enumerate(lines) if _FAILED_TEST_RE.match(text)][:_NAMED_MAX]
    return [line[:300] for n in hits for line in lines[n : n + _AFTER_NAMED]]


def error_lines(log: str, chars: int = 4000) -> str:
    """The part of a failed run's log a fix needs: per failed step, the
    tests it names as failed, then each ``##[error]`` line with the lines
    before it. Until 2026-12-16 the line passed the last 4000 characters of
    the log, which were the summary job's list of results; the type error
    that failed the run was not in them."""
    parts = []
    for (job, step), lines in _steps(log).items():
        hits = [n for n, text in enumerate(lines) if text.startswith("##[error]")]
        if not hits or all("operation was canceled" in lines[n] for n in hits):
            continue
        first = max(0, hits[0] - _BEFORE_ERROR)
        kept = [*_named(lines[:first]), *lines[first : hits[-1] + 1]]
        parts.append(f"== {job} / {step}\n" + "\n".join(kept))
    return "\n\n".join(parts)[:chars]


#: A run of the REST API under the names ``gh run list`` gives its fields.
_RUN_FIELDS = (
    "[.workflow_runs[] | {databaseId: .id, conclusion, status, attempt: .run_attempt, "
    "url: .html_url, workflowName: .name, headBranch: .head_branch}]"
)


def _step_failed(job: dict[str, Any]) -> bool:
    return any(step.get("conclusion") == "failure" for step in job.get("steps") or [])


def _unstarted(job: dict[str, Any]) -> bool:
    """Failed without one step: refused before it ran (2026-12-16: "recent
    account payments have failed or your spending limit needs to be
    increased", on the one required job that used GitHub's own runners)."""
    return job.get("conclusion") == "failure" and not job.get("steps")


def _failed_steps(job: dict[str, Any]) -> str:
    """The job and its failed steps by name. GitHub keeps no log of a job the
    run was cancelled in, and then this line is all there is (2026-12-18,
    pull request 1745: two attempts were told nothing and changed nothing)."""
    steps = [step for step in job.get("steps") or [] if step.get("conclusion") == "failure"]
    return f"== {job.get('name')}: failed at " + ", ".join(
        f'"{step.get("name")}"' for step in steps
    )


class GitHub:
    def __init__(self, runner: Runner) -> None:
        self._runner = runner

    def _gh(self, *args: str, stdin: str | None = None) -> Result:
        return self._runner.run(["gh", *args], stdin=stdin, timeout=120)

    def _json(self, *args: str) -> Any:
        """Parsed output; ``None`` when the call or the JSON failed (callers
        treat that as "could not look", never as "nothing there")."""
        done = self._gh(*args)
        if not done.ok:
            said = " ".join(done.err.split())[:200]
            LOG.warning("gh %s failed (%d): %s", " ".join(args[:2]), done.code, said)
            return None
        try:
            return json.loads(done.out or "null")
        except ValueError:
            return None

    # ── issues ──────────────────────────────────────────────────────────────

    def issues(self, slug: str, label: str, *, state: str = "open", search: str = "") -> Any:
        args = ["issue", "list", "--repo", slug, "--label", label, "--state", state]
        args += ["--limit", "200", "--json", _ISSUE_FIELDS]
        return self._json(*args, *(["--search", search] if search else []))

    def comments(self, slug: str, number: int) -> list[dict[str, Any]]:
        data = self._json("issue", "view", str(number), "--repo", slug, "--json", "comments")
        return list((data or {}).get("comments") or [])

    def relabel(self, slug: str, number: int, add: list[str], remove: list[str]) -> Result:
        args = ["issue", "edit", str(number), "--repo", slug]
        for name in add:
            args += ["--add-label", name]
        for name in remove:
            args += ["--remove-label", name]
        return self._gh(*args)

    def comment(self, slug: str, number: int, body: str) -> Result:
        return self._gh("issue", "comment", str(number), "--repo", slug, "-F", "-", stdin=body)

    def create_issue(self, slug: str, title: str, body: str, labels: list[str]) -> Result:
        args = ["issue", "create", "--repo", slug, "--title", title, "--body-file", "-"]
        for name in labels:
            args += ["--label", name]
        return self._gh(*args, stdin=body)

    def close_issue(self, slug: str, number: int, body: str) -> Result:
        return self._gh("issue", "close", str(number), "--repo", slug, "--comment", body)

    def labels(self, slug: str) -> set[str] | None:
        """The names of the repository's labels; None when not readable."""
        found = self._json("label", "list", "--repo", slug, "--limit", "500", "--json", "name")
        return {str(item["name"]) for item in found} if isinstance(found, list) else None

    def ensure_label(self, slug: str, name: str, description: str) -> Result:
        return self._gh(
            "label", "create", name, "--repo", slug, "--force", "--description", description
        )

    # ── pull requests ───────────────────────────────────────────────────────

    def prs_of_day(self, slug: str, day: str) -> Any:
        """The pull requests changed since ``day``, with what counting needs.
        With all fields of :meth:`prs` GitHub answered four of five such
        questions with "504 Gateway Timeout" once a day had 50 of them, and
        each cost the line a tick (2026-12-16)."""
        return self._json(
            "pr", "list", "--repo", slug, "--state", "all", "--limit", "200",
            "--json", "headRefName,createdAt,mergedAt", "--search", f"updated:>={day}",
        )  # fmt: skip

    def prs(
        self, slug: str, *, state: str = "open", search: str = "", fields: str = PR_FIELDS
    ) -> Any:
        args = ["pr", "list", "--repo", slug, "--state", state, "--limit", "200"]
        args += ["--json", fields]
        return self._json(*args, *(["--search", search] if search else []))

    def pr_view(self, url: str) -> Any:
        return self._json("pr", "view", url, "--json", "state,mergedAt,url,number")

    def pr_now(self, slug: str, number: int, fields: str = PR_FIELDS) -> Any:
        """A pull request as it stands now, with ``state`` and ``fields``."""
        args = ["pr", "view", str(number), "--repo", slug]
        return self._json(*args, "--json", "state," + fields)

    def base_changed_at(self, slug: str, number: int) -> str | None:
        """When the pull request's base branch was last changed ("" when
        never); None when that could not be read."""
        owner, _, name = slug.partition("/")
        found = self._json(
            "api", "graphql", "-f", f"query={_BASE_CHANGED}", "-f", f"owner={owner}",
            "-f", f"name={name}", "-F", f"number={number}",
        )  # fmt: skip
        try:
            nodes = found["data"]["repository"]["pullRequest"]["timelineItems"]["nodes"]
        except (KeyError, TypeError):
            return None
        if not isinstance(nodes, list) or not all(isinstance(node, dict) for node in nodes):
            return None
        return str(nodes[-1].get("createdAt") or "") if nodes else ""

    def create_pr(
        self, slug: str, *, head: str, base: str, title: str, body: str, draft: bool
    ) -> Result:
        args = ["pr", "create", "--repo", slug, "--head", head, "--base", base]
        args += ["--title", title, "--body-file", "-"]
        return self._gh(*args, *(["--draft"] if draft else []), stdin=body)

    def pr_comment(self, slug: str, number: int, body: str) -> Result:
        return self._gh("pr", "comment", str(number), "--repo", slug, "-F", "-", stdin=body)

    def pr_label(self, slug: str, number: int, label: str) -> Result:
        return self._gh("pr", "edit", str(number), "--repo", slug, "--add-label", label)

    def close_pr(self, slug: str, number: int, body: str) -> Result:
        """Close one of the tool's own pull requests and delete its branch."""
        return self._gh(
            "pr", "close", str(number), "--repo", slug, "--comment", body, "--delete-branch"
        )

    def merge_pr(self, slug: str, number: int, head: str = "") -> Result:
        """A merge commit, the repository's convention. No ``--admin``: a
        branch rule that refuses the merge is obeyed. With ``head`` GitHub
        merges only while that commit is the pull request's head: a push
        between reading its checks and merging is refused, never merged
        unchecked (ADR-126 D-26)."""
        pin = ["--match-head-commit", head] if head else []
        return self._gh("pr", "merge", str(number), "--repo", slug, "--merge", *pin)

    def _runs_of(self, slug: str, branch: str, commits: int) -> Iterator[dict[str, Any]]:
        """The workflow runs of the newest commits of ``branch``, newest
        first. They are asked commit by commit: the list by branch at times
        leaves out the last days without saying so (2026-12-16: it ended on
        the 13th, so a red base looked green and four fix attempts looked
        for a fault their changes did not have). A merge brings the commits
        of the merged branch along: their runs are not this branch's."""
        where = f"repos/{slug}/commits?sha={quote(branch, safe='')}&per_page={commits}"
        for sha in self._json("api", where, "--jq", "[.[].sha]") or []:
            runs = f"repos/{slug}/actions/runs?head_sha={sha}&per_page=50"
            found = self._json("api", runs, "--jq", _RUN_FIELDS) or []
            yield from (run for run in found if run.get("headBranch") == branch)

    def _not_passed(self, slug: str, branch: str) -> dict[str, Any] | None:
        """The newest run on ``branch`` that failed or was cancelled. This
        repository's CI cancels its own run when a job fails, so a real
        failure ends as "cancelled" (pull request 1211, 2026-12-16)."""
        ended = ("failure", "cancelled")
        runs = self._runs_of(slug, branch, commits=1)
        return next((run for run in runs if run.get("conclusion") in ended), None)

    def _jobs(self, slug: str, run_id: int) -> list[dict[str, Any]]:
        path = f"repos/{slug}/actions/runs/{run_id}/jobs?per_page=100"
        return self._json("api", path, "--jq", ".jobs") or []

    def _failed_jobs(self, slug: str, run_id: int) -> list[dict[str, Any]]:
        """The jobs of a run in which a step failed or that never started,
        the summary job left out. A job that failed and then cancelled the
        run ends "cancelled", so the step's result is asked, not the job's."""
        return [
            job
            for job in self._jobs(slug, run_id)
            if job.get("name") not in _SUMMARY_JOBS and (_step_failed(job) or _unstarted(job))
        ]

    def _why_unstarted(self, slug: str, job: dict[str, Any]) -> str:
        """GitHub's reason for a job without a step: it leaves no log."""
        notes = self._json("api", f"repos/{slug}/check-runs/{job['id']}/annotations")
        said = " ".join(str(note.get("message")) for note in notes or [])
        return f"== {job.get('name')}: never started\n{said}"

    def run_errors(self, slug: str, run_id: int, chars: int = 4000) -> str:
        """What failed in a run: the error lines of the jobs with a failed
        step, with the lines before them, and why a job never started."""
        jobs = self._failed_jobs(slug, run_id)
        failed = [job for job in jobs if _step_failed(job)][:3]
        logs = [
            self._gh("run", "view", "--repo", slug, "--job", str(job["id"]), "--log").out
            for job in failed
        ]
        unstarted = [self._why_unstarted(slug, job) for job in jobs if _unstarted(job)][:3]
        parts = [*unstarted, *map(_failed_steps, failed), error_lines("\n".join(logs), chars)]
        return "\n".join(part for part in parts if part)[:chars]

    def failed_log(self, slug: str, branch: str, chars: int = 4000) -> str:
        """:meth:`run_errors` of the newest run on ``branch`` that did not
        pass; "" when none."""
        run = self._not_passed(slug, branch)
        return self.run_errors(slug, int(run["databaseId"]), chars) if run else ""

    def _red(self, slug: str, run: dict[str, Any]) -> bool:
        """A completed run that failed: "failure", or "cancelled" after a step
        of one of its jobs failed. This repository's CI cancels its own run
        when a job fails, so most red runs of the base end "cancelled"
        (2026-12-19: four of them were read as saying nothing, and the
        repair of a red main was filed 1.5 hours late)."""
        if run.get("conclusion") == "failure":
            return True
        if run.get("conclusion") != "cancelled":
            return False
        jobs = self._failed_jobs(slug, int(run.get("databaseId") or 0))
        return any(_step_failed(job) for job in jobs)

    def only_cancelled(self, slug: str, branch: str) -> bool:
        """True when the newest run on ``branch`` that did not pass was
        cancelled before a step of it failed. Jobs that could not be read
        are no such proof."""
        run = self._not_passed(slug, branch)
        if run is None or run.get("conclusion") != "cancelled":
            return False
        jobs = self._jobs(slug, int(run.get("databaseId") or 0))
        return bool(jobs) and not any(map(_step_failed, jobs))

    def _base_verdicts(
        self, slug: str, base: str, workflow: str
    ) -> Iterator[tuple[dict[str, Any], bool]]:
        """The runs of ``workflow`` on ``base`` that say something, newest
        first, each with whether it is red. A run cancelled without a failed
        step and a first run still going say nothing; a run being run again
        is red until it passes."""
        for run in self._runs_of(slug, base, commits=20):
            if run.get("workflowName") != workflow:
                continue
            if run.get("status", "completed") != "completed":
                if int(run.get("attempt") or 1) > 1:
                    yield run, True
                continue
            red = self._red(slug, run)
            if red or run.get("conclusion") != "cancelled":
                yield run, red

    def base_failure(self, slug: str, base: str, workflow: str) -> dict[str, Any] | None:
        """The newest run of ``workflow`` on ``base`` when it failed, also
        while it is being run again; None when it passed or never ran."""
        for run, red in self._base_verdicts(slug, base, workflow):
            return run if red else None
        return None

    def red_twice(self, slug: str, base: str, workflow: str) -> bool:
        """True when the two newest runs of ``workflow`` on ``base`` that say
        something are two runs and both red: a failure by chance does not
        come back on the next commit, so running it again only costs time."""
        seen: set[int] = set()
        for run, red in self._base_verdicts(slug, base, workflow):
            if not red:
                return False
            seen.add(int(run.get("databaseId") or 0))
            if len(seen) == 2:
                return True
        return False

    def fails_on_base(self, slug: str, branch: str, base: str) -> dict[str, Any] | None:
        """The base's failed run of the workflow that did not pass on
        ``branch``; None when the base passes it. Only that workflow is
        asked: another one may be red on the base for months."""
        mine = self._not_passed(slug, branch)
        return self.base_failure(slug, base, str(mine.get("workflowName"))) if mine else None

    def branch_sha(self, slug: str, branch: str) -> str:
        """The commit ``branch`` points to now; "" when it cannot be read."""
        done = self._gh("api", f"repos/{slug}/commits/{quote(branch, safe='')}", "--jq", ".sha")
        return done.out.strip() if done.ok else ""

    def contains(self, slug: str, head: str, base_sha: str) -> bool:
        """True when ``base_sha`` is in the history of ``head``: checks run on
        ``head`` then ran on that base too (ADR-130, the fast path)."""
        done = self._gh("api", f"repos/{slug}/compare/{base_sha}...{head}", "--jq", ".status")
        return done.ok and done.out.strip() in ("ahead", "identical")

    def rerun(self, slug: str, run_id: int) -> bool:
        """Run the failed jobs of one run again."""
        return self._gh("run", "rerun", str(run_id), "--repo", slug, "--failed").ok

    def update_branch(self, slug: str, number: int) -> bool:
        """Merge the base into a pull request's branch, which runs its checks
        again on both. False when it had nothing to merge, or was refused."""
        done = self._gh("pr", "update-branch", str(number), "--repo", slug)
        return done.ok and "already up-to-date" not in (done.out + done.err)

    def rerun_failed(self, slug: str, branch: str) -> bool:
        """Run the newest run on ``branch`` that did not pass again: its
        failed jobs, or all of it when it was cancelled. False when there is
        none or GitHub refuses."""
        run = self._not_passed(slug, branch)
        if run is None:
            return False
        only = [] if run["conclusion"] == "cancelled" else ["--failed"]
        return self._gh("run", "rerun", str(run["databaseId"]), "--repo", slug, *only).ok

    def login(self) -> str:
        done = self._gh("api", "user", "--jq", ".login")
        return done.out.strip() if done.ok else ""
