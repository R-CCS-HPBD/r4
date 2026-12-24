"""autodev (ADR-126): the rules of the unattended development line.

The pipeline tests use a real scratch git repository with a bare remote and a
fake ``r4`` and ``gh``; nothing leaves the temporary directory.
"""

from __future__ import annotations

import dataclasses
import json
import os
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import unquote

import pytest

from tools.autodev import (
    agents,
    carry,
    cleanup,
    config,
    github,
    health,
    pipeline,
    planner,
    policy,
    progress,
    repair,
    retro,
    supervisor,
    tasks,
    train,
    turns,
)
from tools.autodev.github import GitHub
from tools.autodev.gitops import Git
from tools.autodev.shell import Result, Runner
from tools.autodev.supervisor import Snapshot, Supervisor

ME = "maintainer"
EXAMPLE = Path(config.__file__).with_name("config.example.toml")


def make_config(tmp_path: Path, **limits: int) -> config.Config:
    return config.from_dict(
        {
            "checkout": str(tmp_path / "checkout"),
            "state_dir": str(tmp_path / "state"),
            "queue": "owner/parent",
            "source": "site",
            "trusted_authors": [ME],
            "repos": {
                "parent": {"slug": "owner/parent", "merge": "auto", "gate": "test ! -e GATE_FAILS"},
                "umrs": {"slug": "UMRS-org/umrs", "path": "umrs", "draft": True},
            },
            "limits": limits,
            # The host's own swap must not reach a test (hermetic): off unless a test sets it.
            "cleanup": {"swap_watch_percent": 0},
        }
    )


def issue(
    number: int, *labels: str, author: str = ME, body: str = "Do the thing.", title: str = ""
) -> dict:
    return {
        "number": number,
        "title": title or f"Task {number}",
        "body": body,
        "author": {"login": author},
        "labels": [{"name": name} for name in (tasks.LABEL, *labels)],
    }


def pull(number: int, branch: str, *, checks: str = "SUCCESS", **extra) -> dict:
    base = {
        "number": number,
        "url": f"https://github.com/owner/parent/pull/{number}",
        "headRefName": branch,
        "headRefOid": f"sha{number}",
        "mergeable": "MERGEABLE",
        "isDraft": False,
        "labels": [],
        "comments": [],
        "files": [{"path": "r4/src/r4/x.py"}],
        "additions": 5,
        "deletions": 1,
        "statusCheckRollup": [{"name": "CI Success", "conclusion": checks}],
    }
    return {**base, **extra}


# ── configuration ───────────────────────────────────────────────────────────


def test_example_config_loads_and_never_merges_umrs():
    cfg = config.load(EXAMPLE)
    assert cfg.model == "kimi-k3.1-pro"
    assert cfg.repos["umrs"].merge == "never" and cfg.repos["umrs"].never_merge


@pytest.mark.parametrize("slug", ["UMRS-org/umrs", "someone/umrs"])
def test_config_refuses_auto_merge_for_umrs(tmp_path, slug):
    raw = {
        "checkout": str(tmp_path),
        "state_dir": str(tmp_path),
        "queue": "o/p",
        "source": "s",
        "trusted_authors": [ME],
        "repos": {"u": {"slug": slug, "merge": "auto"}},
    }
    with pytest.raises(config.ConfigError, match="never merged"):
        config.from_dict(raw)


def test_config_allows_auto_merge_for_umrs_into_devel_only(tmp_path):
    table = {"slug": "UMRS-org/umrs", "merge": "auto", "base": "devel"}
    assert not config._repo("umrs", table).never_merge
    for base in ("main", "devel2", ""):
        with pytest.raises(config.ConfigError, match="never merged"):
            config._repo("umrs", {**table, "base": base})


def test_config_names_what_is_wrong(tmp_path):
    good = {
        "checkout": str(tmp_path),
        "state_dir": str(tmp_path),
        "queue": "o/p",
        "source": "s",
        "trusted_authors": [ME],
        "repos": {"p": {"slug": "o/p"}},
    }
    assert config.from_dict(good).repos["p"].merge == "never"
    for change, message in (
        ({"trusted_authors": []}, "trusted_authors"),
        ({"source": ""}, "source"),
        ({"surprise": 1}, "unknown key"),
        ({"limits": {"max_parallel": -1}}, "non-negative"),
        ({"repos": {"p": {"slug": "o/p", "merge": "always"}}}, "merge must be"),
    ):
        with pytest.raises(config.ConfigError, match=message):
            config.from_dict({**good, **change})


# ── policy ──────────────────────────────────────────────────────────────────


def test_secret_scan_reads_added_lines_only():
    key = "AKIA" + "ABCDEFGHIJKLMNOP"
    patch = f"--- a/x\n+++ b/x\n-old {key}\n context {key}\n+new {key}\n+fine\n"
    assert policy.secret_lines(patch) == [5]
    assert key not in policy.redact(f"log {key}")


@pytest.mark.parametrize(
    ("rollup", "state"),
    [
        ([], "none"),
        ([{"conclusion": "SUCCESS"}, {"conclusion": "SKIPPED"}], "green"),
        ([{"conclusion": "SUCCESS"}, {"status": "IN_PROGRESS", "conclusion": ""}], "pending"),
        ([{"conclusion": "SUCCESS"}, {"state": "FAILURE"}, {"conclusion": ""}], "red"),
    ],
)
def test_checks_state(rollup, state):
    assert policy.checks_state(rollup) == state


REFUSALS = [
    ("", {}, 0),
    ("cap", {}, 2),
    ("checks", {"checks": "FAILURE"}, 0),
    ("checks", {"statusCheckRollup": []}, 0),
    ("not_mergeable", {"mergeable": "UNKNOWN"}, 0),
    ("draft", {"isDraft": True}, 0),
    ("hold", {"additions": 900}, 0),
    ("hold", {"files": [{"path": ".github/workflows/ci.yaml"}]}, 0),
    ("hold", {"files": [{"path": "tools/autodev/policy.py"}]}, 0),
    ("hold", {"files": [{"path": "CONSTITUTION.md"}]}, 0),
    ("held", {"labels": [{"name": tasks.HOLD}]}, 0),
]


@pytest.mark.parametrize(("code", "change", "merged"), REFUSALS)
def test_merge_refusal_in_this_repository(tmp_path, code, change, merged):
    cfg = make_config(tmp_path, max_merges_per_day=2)
    pr = pull(1, "wave/autodev-1-a1-x", **change)
    assert policy.merge_refusal(pr, cfg.repos["parent"], cfg, merged)[0] == code


def test_merge_refusal_puts_the_repository_rule_first(tmp_path):
    cfg = make_config(tmp_path)
    green = pull(1, "wave/autodev-1-a1-x")
    forced = config.RepoConfig(name="u", slug="UMRS-org/umrs", merge="auto")
    for repo in (cfg.repos["umrs"], forced):
        assert policy.merge_refusal(green, repo, cfg, 0)[0] == "maintainer_repo"


@pytest.mark.parametrize(
    ("base", "code"), [("devel", ""), ("main", "maintainer_repo"), (None, "maintainer_repo")]
)
def test_umrs_merge_follows_the_base_of_the_pull_request(tmp_path, base, code):
    """The configured base is not enough: somebody may point the pull request
    at main after it was opened."""
    cfg = make_config(tmp_path)
    repo = config.RepoConfig(name="umrs", slug="UMRS-org/umrs", merge="auto", base="devel")
    pr = pull(1, "wave/autodev-1-a1-x", baseRefName=base)
    assert policy.merge_refusal(pr, repo, cfg, 0)[0] == code


# ── tasks ───────────────────────────────────────────────────────────────────


def test_issue_becomes_task(tmp_path):
    cfg = make_config(tmp_path)
    body = "```autodev\nrepo: umrs\nvalidate: pytest -q tests/test_x.py\n```\n\nFix the thing."
    task = tasks.from_issue(issue(7, tasks.READY, body=body, title="Fix: the Thing!"), "parent")
    assert (task.repo, task.validate, task.body) == (
        "umrs",
        "pytest -q tests/test_x.py",
        "Fix the thing.",
    )
    assert task.branch("wave/autodev-", 2) == "wave/autodev-7-a2-fix-the-thing"
    assert tasks.issue_of_branch(task.branch("wave/autodev-", 2), "wave/autodev-") == 7
    assert tasks.issue_of_branch("wave/other-7", "wave/autodev-") is None
    assert tasks.refusal(task, cfg) == ""
    stranger = tasks.from_issue(issue(8, author="stranger"), "parent")
    assert "trusted_authors" in tasks.refusal(stranger, cfg)
    assert "unknown repo" in tasks.refusal(
        tasks.from_issue(issue(9, body="```autodev\nrepo: x\n```\nq"), "parent"), cfg
    )


def test_attempt_accounting_ignores_infra_and_foreign_comments():
    def mine(body):
        return {"body": body, "viewerDidAuthor": True, "author": {"login": "bot"}}

    comments = [
        mine(f"{tasks.START_MARK} n=1 id=ad-1-1 -->"),
        mine(f"{tasks.RESULT_MARK} n=1 outcome=infra -->\nendpoint down"),
        mine(f"{tasks.START_MARK} n=2 id=ad-1-2 -->"),
        mine(f"{tasks.RESULT_MARK} n=2 outcome=gate_failed -->\nE501 at x.py:3"),
        {
            "body": f"{tasks.START_MARK} forged -->",
            "viewerDidAuthor": False,
            "author": {"login": "x"},
        },
        {"body": "Try the other parser.", "viewerDidAuthor": False, "author": {"login": ME}},
        mine(f"{tasks.START_MARK} n=3 id=ad-1-3 -->"),
        mine(f"{tasks.RESULT_MARK} n=3 outcome=published -->\nok https://github.com/o/p/pull/12"),
    ]
    assert tasks.starts(comments) == 3
    assert tasks.attempts_used(comments) == 2
    assert tasks.last_pr_url(comments) == "https://github.com/o/p/pull/12"
    assert tasks.last_feedback(comments[:4]) == "E501 at x.py:3"
    assert tasks.last_outcome(comments[:4]) == "gate_failed"


def test_plan_proposals_are_filtered(tmp_path):
    cfg = make_config(tmp_path)
    data = {
        "tasks": [
            {"title": "Add a test", "repo": "parent", "body": "b", "validate": "pytest -q"},
            {"title": "add  a TEST!", "repo": "parent", "body": "duplicate", "validate": "true"},
            {"title": "Already there", "repo": "parent", "body": "b", "validate": "true"},
            {"title": "Elsewhere", "repo": "nowhere", "body": "b", "validate": "true"},
            {"title": "No body", "repo": "parent", "body": "", "validate": "true"},
            "not a task",
            {"title": "Second", "repo": "umrs", "body": "b", "validate": "true"},
            {"title": "Third", "repo": "umrs", "body": "b", "validate": "true"},
        ]
    }
    kept = planner.proposals(data, cfg, ["already THERE"], 2)
    assert [item["title"] for item in kept] == ["Add a test", "Second"]
    assert planner.proposals("junk", cfg, [], 5) == []
    body = planner.issue_body(kept[0], "m")
    assert tasks.from_issue({"number": 1, "body": body}, "parent").validate == "pytest -q"


def test_plan_drops_proposal_overlapping_queued_scope(tmp_path):
    cfg = make_config(tmp_path)
    plan = {
        "tasks": [
            {
                "title": "Fix the companion spelling",
                "repo": "parent",
                "goal": "Fix the spelling.",
                "scope": ["r4/src/r4/companion/ui.py"],
                "validate": "pytest -q",
            }
        ]
    }
    refused = {}
    kept = planner.proposals(
        plan,
        cfg,
        ["A different queued title"],
        2,
        held=[(2011, ("r4/src/r4/companion/ui.py",))],
        refused=refused,
    )
    assert kept == []
    assert refused == {"Fix the companion spelling": "its files are held by task 2011"}


def test_plan_replacement_named_as_text_may_reuse_its_scope(tmp_path):
    cfg = make_config(tmp_path)
    replacement = {
        "title": "Correct the bounded spelling task",
        "repo": "parent",
        "goal": "Correct the spelling.",
        "scope": ["r4/src/r4/companion/ui.py"],
        "validate": "pytest -q",
        "replaces": "2011",
    }
    held = [(2011, ("r4/src/r4/companion/ui.py",))]
    refused = {}
    kept = planner.proposals({"tasks": [replacement]}, cfg, [], 2, held=held, refused=refused)
    assert [item["replaces"] for item in kept] == ["2011"] and refused == {}


def test_plan_allows_replacement_to_reuse_replaced_task_scope(tmp_path):
    cfg = make_config(tmp_path)
    replacement = {
        "title": "Correct the bounded spelling task",
        "repo": "parent",
        "goal": "Correct the spelling.",
        "scope": ["r4/src/r4/companion/ui.py"],
        "validate": "pytest -q",
        "replaces": 2011,
    }
    held = [
        (2011, ("r4/src/r4/companion/ui.py",)),
        (2012, ("r4/src/r4/companion/ui.py",)),
    ]
    refused = {}
    kept = planner.proposals({"tasks": [replacement]}, cfg, [], 2, held=held[:1], refused=refused)
    assert [item["title"] for item in kept] == [replacement["title"]]
    assert kept[0]["replaces"] == "2011" and refused == {}
    assert planner.proposals({"tasks": [replacement]}, cfg, [], 2, held, refused) == []
    assert refused == {"Correct the bounded spelling task": "its files are held by task 2012"}


# ── the pipeline, on a real scratch repository ──────────────────────────────


class Lab(Runner):
    """Real git and bash; a scripted ``r4 worker run`` and ``gh``."""

    def __init__(self, repo: Path) -> None:
        self.repo = repo
        self.calls: list[list[str]] = []
        self.work = {
            "files": {"new.txt": "hello\n"},
            "status": "completed",
            "issues": [],
            "tool_calls": 4,
        }
        self.review = {"verdict": "approve", "findings": ["nit: x.py:1"]}
        self.seen: list[dict] = []
        self.reviewed: list[dict] = []

    def run(self, argv, **kwargs):
        argv = list(argv)
        self.calls.append(argv)
        if argv[0] == "r4":
            return self._worker(argv)
        if argv[0] == "gh":
            return Result(0, "https://github.com/owner/parent/pull/41\n")
        return super().run(argv, **kwargs)

    def _worker(self, argv):
        task_id, tree = argv[argv.index("--id") + 1], Path(argv[argv.index("--worktree") + 1])
        record = self.repo / ".r4" / "workers" / task_id
        record.mkdir(parents=True)
        if task_id.endswith("-r"):
            self.reviewed.append(
                {
                    "files": _git(tree, "show", "--name-only", "--format=", "HEAD").split(),
                    "branches": _git(self.repo, "branch", "--format=%(refname:short) %(subject)"),
                }
            )
            if self.review is not None:
                (tree / agents.REVIEW_FILE).write_text(json.dumps(self.review))
            status = getattr(self, "review_status", "completed")
            report = {"status": status, "issues": [], "tool_calls": 3, "modified_files": []}
        else:
            dirty = _git(tree, "status", "--porcelain")
            self.seen.append({"clean": not dirty, "files": sorted(p.name for p in tree.iterdir())})
            for name in self.work.get("remove", []):
                (tree / name).unlink()
            for name, text in self.work["files"].items():
                (tree / name).write_text(text)
            patch = "".join(f"+++ b/{n}\n+{t}" for n, t in self.work["files"].items())
            (record / "patch.diff").write_text(patch)
            report = {
                "status": self.work["status"],
                "issues": self.work["issues"],
                "refs_changed": self.work.get("refs_changed", []),
                "tool_calls": self.work["tool_calls"],
                "modified_files": sorted([*self.work["files"], *self.work.get("remove", [])]),
                "diff_stat": {"files": len(self.work["files"]), "insertions": 1, "deletions": 0},
                "model": "kimi-k3.1-pro",
                "claimed": {"summary": self.work.get("summary", "I did it.")},
                "usage": {"total_tokens": 1000},
                "ended_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        (record / "report.json").write_text(json.dumps(report))
        return Result(0, "{}")

    def said(self, *prefix: str) -> list[list[str]]:
        return [call for call in self.calls if call[: len(prefix)] == list(prefix)]


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.fixture
def lab(tmp_path, monkeypatch):
    for key, value in {
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_CONFIG_SYSTEM": "/dev/null",
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.invalid",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid",
    }.items():
        monkeypatch.setenv(key, value)
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(name, raising=False)
    remote, checkout = tmp_path / "remote.git", tmp_path / "checkout"
    _git(tmp_path, "init", "-q", "--bare", "-b", "main", str(remote))
    _git(tmp_path, "clone", "-q", str(remote), str(checkout))
    (checkout / "README.md").write_text("base\n")
    _git(checkout, "add", "README.md")
    _git(checkout, "commit", "-q", "-m", "base")
    _git(checkout, "push", "-q", "origin", "HEAD:main")
    return make_config(tmp_path), Lab(checkout), remote


def attempt(cfg, runner, **job):
    task = tasks.from_issue(issue(5, tasks.READY, title="Add new file"), "parent")
    repo = cfg.repos["parent"]
    made = pipeline.Job(
        task=task, repo=repo, attempt=1, branch=task.branch(repo.branch_prefix, 1), **job
    )
    seats = agents.Seats(cfg, runner)
    return pipeline.Attempt(cfg, runner, Git(runner), GitHub(runner), seats, made), made


def remote_branches(remote: Path) -> list[str]:
    return _git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split()


def flag(argv: list[str], name: str) -> str:
    return argv[argv.index(name) + 1]


def _submodule_at_old_pin(tmp_path, checkout):
    """A checkout whose submodule is checked out at an older commit than the
    one it records, as on the host on 2026-12-21."""
    source = tmp_path / "subsource"
    _git(tmp_path, "init", "-q", "-b", "main", str(source))
    for text in ("one\n", "two\n"):
        (source / "f.txt").write_text(text)
        _git(source, "add", "f.txt")
        _git(source, "commit", "-q", "-m", text.strip())
    old, new = _git(source, "rev-parse", "HEAD~1"), _git(source, "rev-parse", "HEAD")
    _git(checkout, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(source), "sub")
    _git(checkout, "commit", "-q", "-m", "add sub")
    _git(checkout, "push", "-q", "origin", "HEAD:main")
    _git(checkout / "sub", "checkout", "-q", old)
    return old, new


def test_a_submodule_at_another_commit_does_not_keep_the_line_from_its_new_code(lab, tmp_path):
    cfg, runner, remote = lab
    checkout = runner.repo
    _old, new = _submodule_at_old_pin(tmp_path, checkout)
    other = tmp_path / "other"
    _git(tmp_path, "clone", "-q", str(remote), str(other))
    (other / "line.py").write_text("new code\n")
    _git(other, "add", "line.py")
    _git(other, "commit", "-q", "-m", "new line code")
    _git(other, "push", "-q", "origin", "HEAD:main")
    git = Git(runner)
    git.fetch(checkout, "origin")

    assert git.fast_forward(checkout, "origin", "main") is True
    assert (checkout / "line.py").is_file()
    assert _git(checkout / "sub", "rev-parse", "HEAD") == new


def test_a_checkout_with_a_real_local_change_stays_and_the_journal_says_why(lab, caplog):
    cfg, runner, remote = lab
    checkout = runner.repo
    (checkout / "README.md").write_text("edited on the host\n")
    with caplog.at_level("WARNING", logger="autodev"):
        moved = [Git(runner).fast_forward(checkout, "origin", "main") for _ in range(3)]
    assert moved == [False, False, False]
    said = [r.getMessage() for r in caplog.records if "not moved" in r.getMessage()]
    assert len(said) == 1 and "local changes: M README.md" in said[0]


def test_attempt_publishes_only_the_measured_files(lab):
    cfg, runner, remote = lab
    run, job = attempt(cfg, runner)
    outcome = run.run()
    assert (outcome.kind, outcome.url) == (pipeline.PR, "https://github.com/owner/parent/pull/41")
    assert job.branch in remote_branches(remote)
    assert _git(remote, "show", "--name-only", "--format=", job.branch).split() == ["new.txt"]
    created = runner.said("gh", "pr", "create")[0]
    assert flag(created, "--head") == job.branch
    assert "--draft" not in created
    assert not run.worktree.exists(), "the work tree is removed after the attempt"
    assert runner.said("git", "push", "--force") == []
    assert runner.said("gh", "pr", "merge") == []


def test_new_remote_tip_after_line_fast_forward_keeps_a_completed_attempt(lab):
    cfg, runner, remote = lab
    run, _job = attempt(cfg, runner)
    assert run._open() is None
    upstream = cfg.checkout.parent / "upstream"
    _git(cfg.checkout, "clone", "-q", str(remote), str(upstream))
    (upstream / "upstream.txt").write_text("first\n")
    _git(upstream, "add", "upstream.txt")
    _git(upstream, "commit", "-q", "-m", "first upstream change")
    _git(upstream, "push", "-q", "origin", "main")

    # The runtime refresh uses the same Git object as the attempt. The next
    # fetch advances origin/main again before this worker completes.
    assert run.git.fetch(run.repo_dir, "origin").ok
    assert run.git.fast_forward(run.repo_dir, "origin", "main")
    (upstream / "upstream.txt").write_text("second\n")
    _git(upstream, "commit", "-q", "-am", "second upstream change")
    _git(upstream, "push", "-q", "origin", "main")
    assert run.git.fetch(run.repo_dir, "origin").ok
    runner.work.update(
        issues=["refs_changed"],
        refs_changed=["refs/heads/main", "refs/remotes/origin/main"],
    )

    assert run._work() is None
    assert run._commit() is None


def test_worker_fast_forward_is_not_a_line_base_move(lab):
    cfg, runner, remote = lab
    run, _job = attempt(cfg, runner)
    assert run._open() is None
    upstream = cfg.checkout.parent / "upstream"
    _git(cfg.checkout, "clone", "-q", str(remote), str(upstream))
    (upstream / "upstream.txt").write_text("upstream\n")
    _git(upstream, "add", "upstream.txt")
    _git(upstream, "commit", "-q", "-m", "upstream")
    _git(upstream, "push", "-q", "origin", "HEAD:main")
    assert run.git.fetch(run.repo_dir, "origin").ok
    _git(run.repo_dir, "merge", "--ff-only", "origin/main")
    runner.work.update(
        issues=["refs_changed"],
        refs_changed=["refs/heads/main", "refs/remotes/origin/main"],
    )

    outcome = run._work()

    assert outcome is not None
    assert (outcome.kind, outcome.code) == ("infra", "base_moved")


def test_prior_line_fast_forward_does_not_explain_a_later_base_move(lab):
    cfg, runner, remote = lab
    first, _job = attempt(cfg, runner)
    assert first._open() is None
    upstream = cfg.checkout.parent / "upstream"
    _git(cfg.checkout, "clone", "-q", str(remote), str(upstream))
    (upstream / "upstream.txt").write_text("first\n")
    _git(upstream, "add", "upstream.txt")
    _git(upstream, "commit", "-q", "-m", "first")
    _git(upstream, "push", "-q", "origin", "HEAD:main")
    assert first.git.fetch(first.repo_dir, "origin").ok
    assert first.git.fast_forward(first.repo_dir, "origin", "main")

    second, _job = attempt(cfg, runner)
    second.job = dataclasses.replace(second.job, attempt=2, branch="wave/autodev-5-a2-add-new-file")
    second.worktree = second.worktree.with_name("ad-5-2")
    assert second._open() is None
    (upstream / "upstream.txt").write_text("second\n")
    _git(upstream, "commit", "-q", "-am", "second")
    _git(upstream, "push", "-q", "origin", "HEAD:main")
    assert second.git.fetch(second.repo_dir, "origin").ok
    _git(second.repo_dir, "merge", "--ff-only", "origin/main")
    runner.work.update(
        issues=["refs_changed"],
        refs_changed=["refs/heads/main", "refs/remotes/origin/main"],
    )

    outcome = second._work()

    assert outcome is not None
    assert (outcome.kind, outcome.code) == ("infra", "base_moved")


def test_worker_rollback_to_an_earlier_line_tip_is_not_a_line_move(lab):
    cfg, runner, remote = lab
    run, _job = attempt(cfg, runner)
    assert run._open() is None
    upstream = cfg.checkout.parent / "upstream"
    _git(cfg.checkout, "clone", "-q", str(remote), str(upstream))
    first = ""
    for text in ("first\n", "second\n"):
        (upstream / "upstream.txt").write_text(text)
        _git(upstream, "add", "upstream.txt")
        _git(upstream, "commit", "-q", "-m", text.strip())
        _git(upstream, "push", "-q", "origin", "main")
        assert run.git.fetch(run.repo_dir, "origin").ok
        assert run.git.fast_forward(run.repo_dir, "origin", "main")
        first = first or _git(run.repo_dir, "rev-parse", "HEAD")

    # A worker rolling the base back must not inherit the line's provenance.
    _git(run.repo_dir, "update-ref", "refs/heads/main", first)
    runner.work.update(
        issues=["refs_changed"],
        refs_changed=["refs/heads/main", "refs/remotes/origin/main"],
    )
    outcome = run._work()
    assert outcome is not None
    assert (outcome.kind, outcome.code) == ("infra", "base_moved")


def test_worker_is_started_on_the_configured_model_source_and_sandbox(lab):
    cfg, runner, _remote = lab
    attempt(cfg, runner)[0].run()
    worker = runner.said("r4", "worker", "run")[0]
    seat = [flag(worker, name) for name in ("--model", "--source", "--sandbox")]
    assert seat == ["kimi-k3.1-pro", "site", "on"]


@pytest.mark.parametrize(
    ("spoil", "kind", "code"),
    [
        (
            lambda lab: (lab.repo / "x").touch() or lab.work["files"].update({"GATE_FAILS": "x\n"}),
            "failed",
            "gate_failed",
        ),
        (
            lambda lab: setattr(lab, "review", {"verdict": "reject", "findings": ["wrong"]}),
            "failed",
            "review_rejected",
        ),
        (lambda lab: setattr(lab, "review", None), "failed", "review_rejected"),
        (
            lambda lab: lab.work["files"].update({"k.txt": "AKIA" + "ABCDEFGHIJKLMNOP\n"}),
            "stopped",
            "secret_shaped_text",
        ),
        (lambda lab: lab.work.update(issues=["worker_committed"]), "failed", "worker_committed"),
        (lambda lab: lab.work.update(issues=["sandbox_off"]), "failed", "sandbox_off"),
        (lambda lab: lab.work.update(status="timeout"), "failed", "timeout"),
        (lambda lab: lab.work.update(files={}), "failed", "no_change"),
        (lambda lab: lab.work.update(status="error", tool_calls=0), "infra", "worker_not_run"),
    ],
)
def test_attempt_that_must_not_publish_pushes_nothing(lab, spoil, kind, code):
    cfg, runner, remote = lab
    spoil(runner)
    run, _job = attempt(cfg, runner)
    outcome = run.run()
    assert (outcome.kind, outcome.code) == (kind, code)
    assert remote_branches(remote) == ["main"]
    assert not runner.said("gh", "pr", "create")
    assert not run.worktree.exists()


def test_held_change_is_published_with_the_hold_label(lab):
    cfg, runner, _remote = lab
    runner.work["files"] = {"CONSTITUTION.md": "edited\n"}
    outcome = attempt(cfg, runner)[0].run()
    assert outcome.kind == pipeline.PR and "protected paths" in outcome.holds[0]
    assert runner.said("gh", "pr", "edit", "41")[0][-1] == tasks.HOLD


# ── the supervisor ──────────────────────────────────────────────────────────


class Hub(Runner):
    """A scripted GitHub. Every other command fails loudly."""

    def __init__(self) -> None:
        self.runs: list[dict] = []
        self.base_runs: list[dict] = []
        #: The jobs of a run, by run id, as GitHub's jobs API gives them.
        self.jobs: dict[int, list[dict]] = {}
        #: The base branch's commit, and heads that already hold it (ADR-130).
        self.base_sha = "base1"
        self.holds_base: set[str] = set()
        #: Opened, closed and merged pull requests change the lists (trains).
        self.live = False
        self.merged: list[str] = []
        self.views: dict[str, dict] = {}
        #: When each pull request's base was last changed (number: time).
        self.base_changes: dict[int, str] = {}
        self.behind = False
        self.calls: list[list[str]] = []
        self.issues: list[dict] = []
        self.prs: dict[str, list[dict]] = {"owner/parent": [], "UMRS-org/umrs": []}
        self.comments: list[dict] = []
        self.status: list[dict] = []
        self.reports: list[dict] = []
        self.health: list[dict] = []
        self.texts: list[str] = []
        self.down = False

    def run(self, argv, **kwargs):
        argv = list(argv)
        self.calls.append(argv)
        self.texts.append(str(kwargs.get("stdin") or ""))
        if argv[0] != "gh" or self.down:
            return Result(1, "", "unavailable")
        answer = {
            ("issue", "list"): self._issues,
            ("pr", "list"): self._prs,
            ("issue", "view"): lambda _argv: {"comments": self.comments},
            ("pr", "view"): self._view,
        }.get(tuple(argv[1:3]))
        if answer is not None:
            return Result(0, json.dumps(answer(argv)))
        return self._command(argv, str(kwargs.get("stdin") or ""))

    def _command(self, argv, stdin):
        """Every ``gh`` call that is not a plain list or view."""
        if argv[1] == "api":
            return self._api_result(argv)
        if self._is_live(argv):
            return self._live(argv, stdin)
        if argv[1:3] == ["pr", "update-branch"]:
            return Result(0, "updated" if self.behind else "PR branch already up-to-date")
        if argv[1:3] == ["issue", "create"]:
            number = 500 + len(self.said("gh", "issue", "create"))
            return Result(0, f"https://github.com/owner/parent/issues/{number}\n")
        return Result(0, "")

    def _api_call(self, argv):
        if argv[2] == "graphql":
            return self._base_changed(argv)
        return self._api(argv[2])

    def _base_changed(self, argv):
        """The newest base change event, as GitHub's GraphQL API gives it."""
        number = int(next(word for word in argv if word.startswith("number=")).split("=")[1])
        when = self.base_changes.get(number)
        nodes = [{"createdAt": when}] if when else []
        return {"data": {"repository": {"pullRequest": {"timelineItems": {"nodes": nodes}}}}}

    def _api_result(self, argv):
        """``--jq`` gives a single string raw, everything else as JSON."""
        got = self._api_call(argv)
        return Result(0, got if isinstance(got, str) else json.dumps(got))

    def _is_live(self, argv):
        return self.live and argv[1] == "pr" and argv[2] in ("create", "close", "merge")

    def _live(self, argv, stdin):
        """A train pull request opened, or one closed or merged, as GitHub would."""
        slug = argv[argv.index("--repo") + 1]
        if argv[2] == "create":
            number = 900 + len(self.said("gh", "pr", "create"))
            self.prs[slug].append({
                **pull(number, argv[argv.index("--head") + 1], checks="PENDING"),
                "body": stdin, "isDraft": "--draft" in argv,
            })  # fmt: skip
            return Result(0, f"https://github.com/{slug}/pull/{number}\n")
        self.prs[slug] = [pr for pr in self.prs[slug] if str(pr["number"]) != argv[3]]
        self.merged += [argv[3]] if argv[2] == "merge" else []
        return Result(0, "")

    def _branch_api(self, where):
        """The base branch's commit and comparisons with it (ADR-130); None otherwise."""
        if "/compare/" in where:
            return "ahead" if where.rsplit("...", 1)[1] in self.holds_base else "behind"
        if "/commits/" in where and "?" not in where:
            return self.base_sha
        return None

    def _api(self, where):
        """A branch has one commit here, named like the branch."""
        found = self._branch_api(where)
        if found is not None:
            return found
        if "/jobs?" in where:
            return self.jobs.get(int(where.split("/runs/")[1].split("/")[0]), [])
        if "/commits?sha=" in where:
            return [where.split("sha=")[1].split("&")[0]]
        if "head_sha=" in where:
            branch = where.split("head_sha=")[1].split("&")[0]
            runs = self.base_runs if branch == "main" else self.runs
            return [{"headBranch": unquote(branch), **run} for run in runs]
        return []

    def _issues(self, argv):
        if tasks.STATUS in argv:
            return self.status
        if tasks.REPORT in argv:
            return self.reports
        if health.LABEL in argv:
            return self.health
        return [] if "--search" in argv else self.issues

    def _view(self, argv):
        """A scripted view, else the listed pull request as it stands."""
        if argv[3] in self.views or "--repo" not in argv:
            return self.views.get(argv[3])
        found = self.prs.get(argv[argv.index("--repo") + 1], [])
        return next(({"state": "OPEN", **pr} for pr in found if str(pr["number"]) == argv[3]), None)

    def _prs(self, argv):
        found = self.prs.get(argv[argv.index("--repo") + 1], [])
        if "--search" not in argv:
            return found
        wanted = argv[argv.index("--search") + 1].removeprefix("label:")
        if not argv[argv.index("--search") + 1].startswith("label:"):
            return []
        return [pr for pr in found if wanted in [label["name"] for label in pr["labels"]]]

    def said(self, *prefix: str) -> list[list[str]]:
        return [call for call in self.calls if call[: len(prefix)] == list(prefix)]


@pytest.fixture
def line(tmp_path):
    hub = Hub()
    sup = Supervisor(make_config(tmp_path, max_parallel=2, max_open_prs=3, breaker_failures=2), hub)
    sup.cfg.state_dir.mkdir(parents=True)
    started: list[pipeline.Job] = []
    sup.seats.probe = lambda: ""
    sup._attempt = lambda _job: pipeline.Outcome(pipeline.FAILED, "gate_failed", "E501")
    asked = sup._job

    def noted(*args):
        """Noted in the line's own thread: noted by the attempt, a test that
        read the list right after a tick failed twice in twenty runs."""
        job = asked(*args)
        started.extend([job] if job else [])
        return job

    sup._job = noted
    return sup, hub, started


def settle(sup: Supervisor) -> None:
    for running in list(sup.mem.active.values()):
        running.future.result(timeout=10)
    sup.reap()


def test_umrs_pull_request_is_never_merged(line):
    sup, hub, _ = line
    hub.issues = [issue(3, tasks.IN_PR, body="```autodev\nrepo: umrs\n```\nq")]
    hub.prs["UMRS-org/umrs"] = [pull(9, "wave/autodev-3-a1-q")]
    sup.tick()
    sup.tick()
    assert not hub.said("gh", "pr", "merge")
    assert len(hub.said("gh", "pr", "comment", "9")) == 2, "the fake does not store the note"
    hub.prs["UMRS-org/umrs"][0]["comments"] = [{"body": f"{tasks.NOTE_MARK} hold -->"}]
    hub.calls.clear()
    sup.tick()
    assert not hub.said("gh", "pr", "comment") and not hub.said("gh", "pr", "merge")


def test_green_parent_pull_request_is_merged_unless_held(line):
    sup, hub, _ = line
    hub.issues = [
        issue(1, tasks.IN_PR),
        issue(2, tasks.IN_PR),
        issue(4, tasks.IN_PR, tasks.BLOCKED),
    ]
    hub.prs["owner/parent"] = [
        pull(11, "wave/autodev-1-a1-x"),
        pull(12, "wave/autodev-2-a1-x", files=[{"path": ".github/workflows/ci.yaml"}]),
        pull(13, "wave/autodev-4-a1-x"),
        pull(14, "wave/autodev-99-a1-x"),
        pull(15, "wave/someone-elses-branch"),
    ]
    sup.tick()
    merges = hub.said("gh", "pr", "merge")
    assert [call[3] for call in merges] == ["11"], "held, blocked, orphaned and foreign PRs stay"
    assert "--admin" not in merges[0] and "--merge" in merges[0]
    assert hub.said("gh", "pr", "edit", "12")[0][-1] == tasks.HOLD


def test_dispatch_takes_trusted_tasks_within_the_caps(line):
    sup, hub, started = line
    hub.issues = [
        issue(1, tasks.READY),
        issue(2, tasks.READY, author="stranger"),
        issue(3, tasks.READY, tasks.PRIORITY),
        issue(4, tasks.READY),
    ]
    sup.tick()
    settle(sup)
    assert sorted(job.task.number for job in started) == [1, 3], "priority first, two in parallel"
    assert any(call[3] == "2" and tasks.BLOCKED in call for call in hub.said("gh", "issue", "edit"))
    assert started[0].branch.startswith("wave/autodev-") and started[0].task_id.startswith("ad-")


def test_red_pull_request_gets_a_fix_on_its_own_branch(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="FAILURE")]
    sup.tick()
    settle(sup)
    assert (started[0].pr_number, started[0].branch, started[0].fix) == (
        11,
        "wave/autodev-1-a1-x",
        True,
    )
    assert not hub.said("gh", "pr", "merge")


def test_attempts_run_out(line):
    sup, hub, started = line
    limits = dataclasses.replace(sup.cfg.limits, max_attempts=3)
    sup.cfg = dataclasses.replace(sup.cfg, limits=limits)
    hub.issues = [issue(1, tasks.READY)]
    hub.comments = [
        {"body": f"{tasks.START_MARK} n={n} -->", "viewerDidAuthor": True} for n in (1, 2, 3)
    ]
    sup.tick()
    assert not started
    assert any(tasks.BLOCKED in call for call in hub.said("gh", "issue", "edit", "1"))


def test_breaker_pauses_then_the_pause_ends_itself(line, monkeypatch):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY), issue(2, tasks.READY)]
    sup.tick()
    settle(sup)
    assert "breaker" in sup.paused()
    before = len(started)
    sup.tick()
    assert len(started) == before, "a paused line starts nothing"
    later = time.time() + sup.cfg.limits.breaker_cooldown_min * 60 + 1
    monkeypatch.setattr(time, "time", lambda: later)
    assert sup.paused() == ""


def test_manual_pause_has_no_end(line, monkeypatch):
    sup, _hub, _ = line
    sup.pause("maintenance")
    monkeypatch.setattr(time, "time", lambda: 10**12)
    assert sup.paused() == "maintenance"


def test_unreadable_github_means_no_action(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    hub.down = True
    sup.tick()
    assert sup.snapshot() is None and not started
    assert not [call for call in hub.calls if call[1:3] not in (["issue", "list"], ["pr", "list"])]


def test_room_is_the_tightest_cap(line):
    sup, _hub, _ = line
    snap = Snapshot(tasks={}, prs={"parent": [{}, {}], "umrs": []})
    assert sup._room(snap) == 1, "three open pull requests allowed, two exist"
    snap.tokens_today = sup.cfg.limits.max_tokens_per_day
    assert sup._room(snap) == 0


# ── a line that is stuck says so once, and backs off ────────────────────────


def test_host_that_cannot_run_a_worker_costs_no_attempt(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    sup.mem.failed = [1]
    sup.seats.probe = lambda: "the r4 environment cannot run a worker turn: No module named 'rich'"
    sup.tick()
    assert started == []
    assert hub.said("gh", "issue", "comment") == [], "nothing is written on the task"
    assert "cannot run a worker turn" in sup.paused()
    created = hub.said("gh", "issue", "create")
    assert len(created) == 1
    assert tasks.STATUS in created[0]
    assert tasks.LABEL not in created[0], "the status issue is never a task"


def test_stuck_line_reports_once_and_waits_longer_each_time(line):
    sup, hub, _ = line
    waits = []
    for _ in range(4):
        sup.stuck("this host cannot run a worker turn", "detail")
        waits.append(sup._cooldown())
        hub.status = [{"number": 77, "body": "this host cannot run a worker turn"}]
    assert waits == [30, 60, 120, 240]
    assert len(hub.said("gh", "issue", "create")) == 1
    assert hub.said("gh", "issue", "comment") == []
    sup.mem.trips = 50
    assert sup._cooldown() == sup.cfg.limits.breaker_max_cooldown_min


def test_new_reason_is_added_to_the_open_status_issue(line):
    sup, hub, _ = line
    hub.status = [{"number": 77, "body": "an older reason"}]
    sup.stuck("5 attempts in a row ended without a pull request (last: gate_failed)")
    assert hub.said("gh", "issue", "create") == []
    assert hub.said("gh", "issue", "comment", "77") != []


def test_recovery_closes_the_status_issue(line):
    sup, hub, _ = line
    sup.stuck("anything")
    hub.status = [{"number": 77, "body": "anything"}]
    sup._count(pipeline.Outcome(pipeline.PR, "published"))
    assert hub.said("gh", "issue", "close", "77") != []
    assert (sup.mem.trips, sup.mem.failed) == (0, [])


def test_planning_turn_that_did_not_run_is_counted(line):
    sup, _hub, _ = line
    sup.mem.plan = sup.pool.submit(lambda: ([], "No module named 'rich'"))
    sup.mem.plan.result(timeout=10)
    sup.mem.last_plan = time.time()
    sup._file_plan()
    assert (sup.mem.failed, sup.mem.last_plan) == ([0], 0.0)


def test_probe_reads_the_launcher_and_the_sources(tmp_path, monkeypatch):
    cfg = make_config(tmp_path)
    launcher = tmp_path / "r4"
    launcher.write_text("#!/opt/venv/bin/python3\nimport r4\n")
    monkeypatch.setattr(agents.shutil, "which", lambda _name: str(launcher))
    assert agents.r4_python("r4") == "/opt/venv/bin/python3"

    class Host(Runner):
        imports, sources = Result(0), Result(0, "  NAME  KIND\n* site  public\n")

        def run(self, argv, **_kwargs):
            return self.imports if list(argv)[1] == "-c" else self.sources

    host = Host()
    seats = agents.Seats(cfg, host)
    assert seats.probe() == ""
    host.sources = Result(0, "* other public\n")
    assert "no source named" in seats.probe()
    host.imports = Result(1, "", "ModuleNotFoundError: No module named 'rich'")
    assert "No module named 'rich'" in seats.probe()
    launcher.write_text("#!/bin/sh\nexec python\n")
    assert agents.r4_python("r4") == ""
    monkeypatch.setattr(agents.shutil, "which", lambda _name: None)
    assert "not on PATH" in seats.probe()


# ── the planning seat has a budget of its own ───────────────────────────────


def test_planning_stops_at_its_own_token_budget(line):
    sup, _hub, _ = line
    snap = Snapshot(tasks={}, prs={"parent": [], "umrs": []})
    assert sup._plan_room(snap) == sup.cfg.limits.plan_max_new
    snap.plan_tokens_today = sup.cfg.limits.max_plan_tokens_per_day
    assert sup._plan_room(snap) == 0, "work may go on; planning may not"
    assert sup._room(snap) > 0


def test_tokens_are_counted_per_kind_of_turn(tmp_path):
    cfg = make_config(tmp_path)
    home = cfg.repo_dir(cfg.repos["parent"]) / ".r4" / "workers"
    records = (
        ("ad-plan-1", 700, "2026-12-15"),
        ("ad-9-1", 50, "2026-12-15"),
        ("ad-plan-0", 9, "2026-12-14"),
    )
    for name, tokens, day in records:
        (home / name).mkdir(parents=True)
        report = {"ended_at": f"{day}T01:00:00+00:00", "usage": {"total_tokens": tokens}}
        (home / name / "report.json").write_text(json.dumps(report))
    assert supervisor.tokens_today(cfg, "2026-12-15") == 750
    assert supervisor.tokens_today(cfg, "2026-12-15", "ad-plan-") == 700


def test_planning_turn_without_a_plan_file_is_a_failure_not_an_empty_plan(lab):
    cfg, runner, _remote = lab
    found, why = planner.run(cfg, Git(runner), agents.Seats(cfg, runner), [], 3)
    assert found == []
    assert "left no plan file" in why


def test_pause_is_logged_when_it_changes_not_every_tick(line, caplog):
    sup, _hub, _ = line
    sup.pause("maintenance")
    with caplog.at_level("INFO", logger="autodev"):
        for _ in range(3):
            sup.tick()
        sup.cfg.pause_file.unlink()
        sup.tick()
    ticks = [record for record in caplog.records if record.levelname == "INFO"]
    said = [record.getMessage() for record in ticks if "pause" in record.getMessage()]
    assert said == ["paused: maintenance", "pause ended"]


# ── two attempts at once: the line's own refs do not void a worker ──────────


@pytest.mark.parametrize(
    ("moved", "code"),
    [
        (
            [
                "refs/remotes/origin/main",
                "refs/heads/wave/autodev-7-a1-x",
                "refs/heads/autodev/review-ad-7-1",
            ],
            None,
        ),
        (["refs/heads/main"], "refs_changed"),
        (["HEAD"], "refs_changed"),
        (["refs/remotes/origin/main", "refs/tags/v1"], "refs_changed"),
    ],
)
def test_only_refs_the_line_does_not_move_void_an_attempt(tmp_path, moved, code):
    report = {
        "status": "completed",
        "issues": ["refs_changed"],
        "refs_changed": moved,
        "modified_files": ["a.py"],
    }
    outcome = pipeline.work_failure(report, tmp_path, "on", "wave/autodev-")
    assert (outcome.code if outcome else None) == code


def test_branch_moved_after_the_commit_is_not_pushed(lab):
    cfg, runner, _remote = lab
    run, _job = attempt(cfg, runner)
    assert run._open() is None
    (run.worktree / "note.txt").write_text("x\n")
    run.report = {"modified_files": ["note.txt"], "model": "m"}
    assert run._commit() is None
    Git(runner).run(run.worktree, "commit", "-q", "--allow-empty", "-m", "later")
    outcome = run._publish()
    assert outcome is not None
    assert outcome.code == "head_moved"


# ── what an attempt did is written on the issue ─────────────────────────────

_WORK = {
    "status": "completed",
    "model": "m",
    "seconds": 457.6,
    "tool_calls": 61,
    "usage": {"total_tokens": 1235112},
    "modified_files": ["docs/a.md", "src/b.py"],
    "diff_stat": {"files": 2, "insertions": 26, "deletions": 3},
    "claimed": {"summary": "Added the section.\nChecked it with token ghp_" + "a" * 36},
}


def test_attempt_summary_says_what_was_measured_and_what_is_claimed():
    review = {
        "status": "completed",
        "model": "m",
        "seconds": 318.0,
        "tool_calls": 47,
        "usage": {"total_tokens": 752653},
    }
    lines = pipeline.attempt_summary(_WORK, review, "")
    text = "\n".join(lines)
    assert "457.6 s, 61 tool calls, 1.24 M tokens" in lines[0]
    assert "2 file(s), +26 -3: `docs/a.md`, `src/b.py`" in lines[1]
    assert "The worker says (a claim, not measured): `Added the section. Checked" in text
    assert "ghp_" not in text, "a credential-shaped string never reaches the issue"
    assert "- Reviewer (`m`): 318.0 s" in text
    assert lines[-1].startswith("- Passed: the work turn")


def test_attempt_summary_names_the_step_that_stopped_it():
    lines = pipeline.attempt_summary(_WORK, {}, "_gate")
    assert lines[-1] == (
        "- Stopped at the repository gate; passed: the work turn; the task check; the credential screen"
    )
    assert not any("Reviewer" in line for line in lines)
    assert pipeline.attempt_summary({}, {}, "") == ()
    assert (
        pipeline.attempt_summary({"status": "error", "issues": ["turn_error"]}, {}, "_work") == ()
    )


def test_result_comment_on_the_issue_carries_the_summary(line):
    sup, hub, _ = line
    task = tasks.from_issue(issue(5, tasks.RUNNING), "parent")
    repo = sup.cfg.repos["parent"]
    job = pipeline.Job(task=task, repo=repo, attempt=2, branch="wave/autodev-5-a2-x")
    summary = pipeline.attempt_summary(_WORK, {}, "_gate")
    sup._finish(
        job, pipeline.Outcome(pipeline.FAILED, "gate_failed", "ruff: E501", summary=summary)
    )
    said = next(text for text in reversed(hub.texts) if "Attempt 2" in text)
    assert "**gate_failed**" in said
    assert "Changed: 2 file(s)" in said
    assert "Stopped at the repository gate" in said
    assert "ruff: E501" in said


# ── checks import the work tree; a person can give a task its tries back ────


def test_checks_put_the_work_tree_sources_first(tmp_path):
    repo = config.RepoConfig(name="p", slug="o/p", pythonpath=("r4/src", "lib src"))
    line = repo.with_sources(tmp_path, "python -m pytest r4/tests")
    assert line.startswith(f"export PYTHONPATH={tmp_path}/r4/src:'{tmp_path}/lib src'")
    assert line.endswith("; python -m pytest r4/tests")
    assert repo.with_sources(tmp_path, "") == ""
    assert config.RepoConfig(name="p", slug="o/p").with_sources(tmp_path, "x") == "x"
    done = subprocess.run(
        ["bash", "-c", line.replace("python -m pytest r4/tests", "echo $PYTHONPATH")],
        capture_output=True,
        text=True,
        env={"PATH": os.environ["PATH"], "PYTHONPATH": "/old"},
        check=True,
    )
    assert done.stdout.strip() == f"{tmp_path}/r4/src:{tmp_path}/lib src:/old"


@pytest.mark.parametrize("bad", [["/etc"], ["../x"], [""], "r4/src", [3]])
def test_pythonpath_outside_the_repository_is_refused(tmp_path, bad):
    raw = {
        "checkout": str(tmp_path),
        "state_dir": str(tmp_path / "state"),
        "queue": "o/p",
        "source": "site",
        "trusted_authors": [ME],
        "repos": {"parent": {"slug": "o/p", "pythonpath": bad}},
    }
    with pytest.raises(config.ConfigError, match="pythonpath"):
        config.from_dict(raw)


def test_agents_are_told_how_to_test_the_tree():
    task = tasks.from_issue(issue(5, tasks.READY), "parent")
    assert "PYTHONPATH=r4/src:umrs/src python -B -m pytest" in agents.work_text(
        task, [], "", "", ("r4/src", "umrs/src")
    )
    assert "PYTHONPATH=r4/src" in agents.review_text(task, ("r4/src",))
    assert "PYTHONPATH" not in agents.work_text(task, [], "", "")


def _said(body: str, login: str = ME, own: bool = True) -> dict:
    return {"body": body, "author": {"login": login}, "viewerDidAuthor": own}


_THREE = [
    _said(f"<!-- autodev:{kind} n={n} {extra} -->")
    for n in (1, 2, 3)
    for kind, extra in (("start", f"id=ad-5-{n}"), ("result", "outcome=gate_failed"))
]


def test_retry_word_of_a_trusted_person_gives_the_attempts_back():
    trusted = (ME,)
    assert tasks.attempts_used(tasks.since_retry(_THREE, trusted)) == 3
    asked = [*_THREE, _said("please /autodev retry, the host is fixed")]
    assert tasks.attempts_used(tasks.since_retry(asked, trusted)) == 0
    assert tasks.retry_pending(asked, trusted)
    stranger = [*_THREE, _said("/autodev retry", login="someone", own=False)]
    assert tasks.attempts_used(tasks.since_retry(stranger, trusted)) == 3
    assert not tasks.retry_pending(stranger, trusted)
    answered = [*asked, _said("<!-- autodev:note retry -->")]
    assert not tasks.retry_pending(answered, trusted)
    assert tasks.starts(asked) == 3, "worker ids go on from where they were"


def test_blocked_task_with_a_retry_request_goes_back_to_ready(line):
    sup, hub, _ = line
    hub.issues = [issue(5, tasks.BLOCKED)]
    hub.comments = [*_THREE, _said("/autodev retry")]
    sup.tick()
    moved = hub.said("gh", "issue", "edit", "5")
    assert any(tasks.READY in call for call in moved)
    assert any("Retry requested" in text for text in hub.texts)


def test_attempt_cut_off_by_a_restart_is_not_a_used_try(line):
    sup, hub, _ = line
    hub.issues = [issue(5, tasks.RUNNING)]
    hub.comments = [_said("<!-- autodev:start n=2 id=ad-5-2 -->")]
    assert tasks.unfinished(hub.comments) == "n=2 id=ad-5-2"
    sup.reclaim()
    written = next(text for text in hub.texts if "interrupted" in text)
    assert f"n=2 outcome={tasks.INFRA}" in written
    done = [*hub.comments, _said(written)]
    assert tasks.unfinished(done) == ""
    assert tasks.attempts_used(done) == 0


# ── a planned task is filed as formatted text ───────────────────────────────


def test_planned_task_is_filed_in_sections(tmp_path):
    cfg = make_config(tmp_path)
    plan = {
        "tasks": [
            {
                "title": "Pin the refusal",
                "repo": "parent",
                "goal": "Add a regression test.\nIt pins the refusal.",
                "scope": ["tests/test_plan.py"],
                "verify": ["`TOP_KINDS` has no `workflow`", "- the runner table has none either"],
                "keep": "production code\ngates and baselines",
                "acceptance": ["the test passes on current code"],
                "validate": "python -m pytest tests/test_plan.py -q",
            }
        ]
    }
    (item,) = planner.proposals(plan, cfg, [], 3)
    body = planner.issue_body(item, "m")
    assert "## Goal\n\nAdd a regression test. It pins the refusal." in body
    assert "## Files in scope\n\n- tests/test_plan.py" in body
    assert (
        "## Verify first\n\n- `TOP_KINDS` has no `workflow`\n- the runner table has none either"
        in body
    )
    assert "## Must not change\n\n- production code\n- gates and baselines" in body
    assert "## Check\n\n```sh\npython -m pytest tests/test_plan.py -q\n```" in body
    task = tasks.from_issue({"number": 9, "title": "Pin the refusal", "body": body}, "umrs")
    assert (task.repo, task.validate) == ("parent", "python -m pytest tests/test_plan.py -q")
    assert "## Acceptance" in task.body
    assert "```autodev" not in task.body


def test_planned_task_given_as_one_text_is_still_filed(tmp_path):
    cfg = make_config(tmp_path)
    (item,) = planner.proposals(
        {"tasks": [{"title": "T", "repo": "parent", "body": "Do it.", "validate": "true"}]},
        cfg,
        [],
        3,
    )
    assert planner.issue_body(item, "m").startswith("Do it.")
    assert (
        planner.proposals(
            {"tasks": [{"title": "T", "repo": "parent", "scope": [], "validate": "true"}]},
            cfg,
            [],
            3,
        )
        == []
    )


# ── the hooks of a commit see the same sources as the gate ──────────────────


def test_commit_hooks_import_the_work_tree(lab, monkeypatch):
    cfg, runner, _remote = lab
    monkeypatch.setenv("PYTHONPATH", "/old")
    repo = dataclasses.replace(cfg.repos["parent"], pythonpath=("r4/src",))
    assert cfg.repos["parent"].sources_env(Path("/t")) == {}
    assert repo.sources_env(Path("/t")) == {"PYTHONPATH": f"/t/r4/src{os.pathsep}/old"}
    run, job = attempt(cfg, runner)
    run.job = dataclasses.replace(job, repo=repo)
    assert run._open() is None
    hook = run.repo_dir / ".git" / "hooks" / "pre-commit"
    hook.write_text(
        '#!/bin/sh\ncase "$PYTHONPATH" in */r4/src:*) exit 0;; esac\necho "no tree sources"; exit 1\n'
    )
    hook.chmod(0o755)
    (run.worktree / "note.txt").write_text("x\n")
    run.report = {"modified_files": ["note.txt"], "model": "m"}
    assert run._commit() is None, "the hook saw the work tree's sources"


# ── the work of a failed attempt is kept for the next one ───────────────────


def _again(cfg, runner, number: int):
    run, job = attempt(cfg, runner)
    branch = job.task.branch(job.repo.branch_prefix, number)
    run.job = dataclasses.replace(job, attempt=number, branch=branch)
    run.worktree = run.worktree.with_name(run.job.task_id)
    run.record = run.record.with_name(run.job.task_id)
    return run


def _pushed(remote) -> tuple[str, list[str]]:
    """Commits ahead of main on the one pushed branch, and the files of its tip."""
    (branch,) = [name for name in remote_branches(remote) if name != "main"]
    ahead = _git(remote, "rev-list", "--count", f"main..{branch}")
    return ahead, _git(remote, "show", "--name-only", "--format=", branch).split()


def test_failed_attempt_keeps_its_change_and_pushes_nothing(lab):
    cfg, runner, remote = lab
    runner.work["files"] = {"a.txt": "one\n", "GATE_FAILS": "x\n"}
    first = attempt(cfg, runner)[0].run()
    assert (first.kind, first.code) == ("failed", "gate_failed")
    assert "- The change is kept: the next attempt continues from it." in first.summary
    assert remote_branches(remote) == ["main"]


def test_next_attempt_continues_from_the_kept_change(lab):
    cfg, runner, remote = lab
    runner.work["files"] = {"a.txt": "one\n", "GATE_FAILS": "x\n"}
    attempt(cfg, runner)[0].run()
    runner.work.update(files={"b.txt": "two\n"}, remove=["GATE_FAILS"])
    second = _again(cfg, runner, 2).run()
    assert second.kind == "pr", second
    assert runner.seen[-1]["clean"], "r4 worker only takes a clean tree"
    assert {"a.txt", "GATE_FAILS"} <= set(runner.seen[-1]["files"]), "the kept change was there"
    assert _pushed(remote) == ("1", ["a.txt", "b.txt"]), "one plain commit of the whole change"
    assert list((cfg.state_dir / "carry").glob("*")) == [], "nothing is kept after a pull request"


def test_same_failure_twice_starts_the_next_attempt_empty(lab):
    cfg, runner, _remote = lab
    runner.work["files"] = {"a.txt": "one\n", "GATE_FAILS": "x\n"}
    attempt(cfg, runner)[0].run()
    runner.work["files"] = {}
    second = _again(cfg, runner, 2).run()
    assert second.code == "gate_failed"
    assert "- The change is not kept: the next attempt starts from an empty tree." in second.summary
    runner.work["files"] = {"c.txt": "three\n"}
    third = _again(cfg, runner, 3).run()
    assert third.kind == "pr"
    assert "a.txt" not in runner.seen[-1]["files"]


def _left(runner, number: int, **report) -> Path:
    """Attempt ``number`` of task 5 left a conversation; more report fields."""
    record = runner.repo / ".r4" / "workers" / f"ad-5-{number}"
    (record / "conversation.json").write_text('{"schema_version": 1, "messages": [{}]}')
    path = record / "report.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), **report}))
    return record


def _work_turns(runner) -> list[list[str]]:
    ran = [call for call in runner.calls if call[0] == "r4"]
    return [call for call in ran if not flag(call, "--id").endswith("-r")]


def _failed_once(lab):
    cfg, runner, _remote = lab
    runner.work["files"] = {"a.txt": "one\n", "GATE_FAILS": "x\n"}
    attempt(cfg, runner)[0].run()
    runner.work.update(files={}, remove=["GATE_FAILS"])
    return cfg, runner


def test_next_attempt_continues_the_conversation_of_the_last(lab):
    cfg, runner = _failed_once(lab)
    _left(runner, 1)
    assert _again(cfg, runner, 2).run().kind == "pr"
    first, second = _work_turns(runner)
    assert "--continue" not in first
    assert flag(second, "--continue") == "ad-5-1"


def test_reviewer_never_reads_the_workers_conversation(lab):
    cfg, runner = _failed_once(lab)
    _left(runner, 1)
    _again(cfg, runner, 2).run()
    reviews = [call for call in runner.said("r4") if flag(call, "--id").endswith("-r")]
    assert reviews
    assert not [call for call in reviews if "--continue" in call]


def test_attempt_starts_afresh_when_the_last_change_is_gone(lab):
    # The agent would believe in edits that are not in its work tree.
    cfg, runner = _failed_once(lab)
    _left(runner, 1)
    carry.Carry(cfg.state_dir, "parent", 5).drop()
    runner.work.update(files={"b.txt": "two\n"}, remove=[])
    _again(cfg, runner, 2).run()
    assert "--continue" not in _work_turns(runner)[-1]


def test_attempt_starts_afresh_after_the_kept_change_was_dropped(lab):
    # The second attempt adds nothing of its own and fails the same way.
    cfg, runner = _failed_once(lab)
    runner.work.update(remove=[])
    _again(cfg, runner, 2).run()
    _left(runner, 2)
    _again(cfg, runner, 3).run()
    assert "--continue" not in _work_turns(runner)[-1]


def test_attempt_starts_afresh_after_one_that_was_voided(lab):
    # The first one's change is still kept; the second one's b.txt is not.
    cfg, runner = _failed_once(lab)
    runner.work.update(files={"b.txt": "two\n"}, remove=[], issues=["measure_failed"])
    _again(cfg, runner, 2).run()
    _left(runner, 2)
    runner.work.update(files={}, remove=["GATE_FAILS"], issues=[])
    _again(cfg, runner, 3).run()
    assert "a.txt" in runner.seen[-1]["files"]
    assert "--continue" not in _work_turns(runner)[-1]


@pytest.mark.parametrize("by_the_line", [True, False])
def test_failed_work_is_kept_and_continued_when_the_line_updated_its_clone(
    lab, monkeypatch, by_the_line
):
    cfg, runner, _remote = lab
    monkeypatch.setattr(pipeline.Attempt, "_base_synced", lambda _self: by_the_line)
    runner.work.update(
        files={"a.txt": "one\n", "GATE_FAILS": "x\n"},
        issues=["refs_changed"],
        refs_changed=["refs/heads/main", "refs/remotes/origin/main"],
    )
    first = attempt(cfg, runner)[0].run()
    _left(runner, 1)
    runner.work.update(files={}, remove=["GATE_FAILS"] if by_the_line else [])
    _again(cfg, runner, 2).run()

    kept = "- The change is kept: the next attempt continues from it." in first.summary
    assert (first.code, kept) == (("gate_failed", True) if by_the_line else ("base_moved", False))
    assert ("--continue" in _work_turns(runner)[-1]) is by_the_line


def test_a_start_is_signed_by_the_attempt_that_left_it(tmp_path):
    kept = carry.Carry(tmp_path, "parent", 5)
    assert not kept.left("ad-5-1", False)
    kept.sign("ad-5-1", on_branch=True)
    assert kept.left("ad-5-1", True)
    assert not kept.left("ad-5-1", False), "a new branch does not hold the published change"
    assert not kept.left("ad-5-2", True)
    kept.drop()
    assert not kept.left("ad-5-1", True)


def test_an_empty_conversation_is_not_continued(lab):
    cfg, runner = _failed_once(lab)
    (_left(runner, 1) / "conversation.json").write_text('{"schema_version": 1, "messages": []}')
    _again(cfg, runner, 2).run()
    assert "--continue" not in _work_turns(runner)[-1]


def test_worker_is_told_what_counts_as_remaining_work():
    # 2026-12-22: six finished changes went back for a cache directory or a
    # test that cannot run in the sandbox.
    said = " ".join(agents.prompt("worker").split())
    assert "only for something the task asks for that your files do not do yet" in said
    assert "When the change is complete, the state is `done`" in said


def test_planner_is_asked_for_several_tasks_and_an_early_file():
    # 2026-12-23: a turn filed one task on average, and ten seats waited.
    said = " ".join(agents.prompt("planner").split())
    assert "about 60 tool calls and 25 minutes" in said
    assert "Aim for four, as whole tasks" in said
    assert "latest after 15 tool calls" in said


def test_work_that_remains_is_not_a_task_too_large(lab):
    cfg, runner, _remote = lab
    runner.work.update(files={"a.txt": "one\n"}, status="exhausted", issues=["work_remains"])
    first = attempt(cfg, runner)[0].run()
    assert first.code == "work_remains"
    assert "- The change is kept: the next attempt continues from it." in first.summary
    bodies = [f"{tasks.RESULT_MARK} n={n} outcome=work_remains -->\nx" for n in (1, 2, 3)]
    assert tasks.unwinnable([{"body": b, "viewerDidAuthor": True} for b in bodies]) == ""


@pytest.mark.parametrize(
    "said", ["outcome=infra", tasks.START_MARK, tasks.RESULT_MARK, tasks.AUTO_RETRY]
)
def test_what_an_agent_says_is_not_read_as_a_mark_of_the_line(said):
    bodies = [
        text
        for n in (1, 2)
        for text in (
            f"{tasks.START_MARK} n={n} id=ad-5-{n} -->\nstarted",
            f"{tasks.RESULT_MARK} n={n} outcome=gate_failed -->\nfound: {said}",
        )
    ]
    comments = [{"body": body, "viewerDidAuthor": True} for body in bodies]
    assert (tasks.starts(comments), tasks.attempts_used(comments)) == (2, 2)
    assert tasks.outcomes(comments) == ["gate_failed", "gate_failed"]
    assert said in tasks.last_feedback(comments)
    assert tasks.since_retry(comments, ()) == comments


def test_an_agents_words_mention_nobody():
    report = {"claimed": {"handoff": {"findings": ["x.py:3 uses `@dataclass`"]}}}
    assert agents.handoff_lines(report) == [
        "- The worker's handoff, found: `x.py:3 uses '@dataclass'`"
    ]


def test_attempt_starts_afresh_after_a_turn_that_went_in_circles(lab):
    cfg, runner = _failed_once(lab)
    record = _left(runner, 1, modified_files=[])
    (record / "activity.log").write_text("r4 -p: tool file_read -> same\n" * 120)
    _again(cfg, runner, 2).run()
    assert "--continue" not in _work_turns(runner)[-1]


def test_a_conversation_ends_after_three_turns(tmp_path):
    for number in (1, 2, 3):
        record = tmp_path / f"ad-5-{number}"
        record.mkdir()
        (record / "conversation.json").write_text('{"messages": [{}]}')
        before = f"ad-5-{number - 1}" if number > 1 else None
        (record / "report.json").write_text(json.dumps({"status": "timeout", "continues": before}))
    found = [turns.to_continue(tmp_path, 5, number, True) for number in (1, 2, 3, 4)]
    assert found == ["", "ad-5-1", "ad-5-2", ""]


def test_a_record_without_a_conversation_is_not_continued(lab):
    # An r4 from before 2026-12-22 leaves none, and knows no --continue.
    cfg, runner = _failed_once(lab)
    _again(cfg, runner, 2).run()
    assert "--continue" not in _work_turns(runner)[-1]


def test_unfinished_work_is_kept_twice_and_dropped_the_third_time(lab):
    cfg, runner, _remote = lab
    runner.work.update(files={"a.txt": "one\n"}, status="exhausted")
    attempt(cfg, runner)[0].run()
    kept = cfg.state_dir / "carry"
    _again(cfg, runner, 2).run()
    assert len(list(kept.glob("*.patch"))) == 1
    _again(cfg, runner, 3).run()
    assert list(kept.glob("*")) == []


def test_handoff_goes_to_the_issue_redacted_and_bounded():
    secret = "AKIA" + "ABCDEFGHIJKLMNOP"
    handoff = {"state": "partial", "remaining": ["add\nthe test", secret], "findings": ["x"] * 30}
    report = {
        "status": "exhausted",
        "tool_calls": 3,
        "claimed": {"summary": "", "handoff": handoff},
    }
    said = pipeline.attempt_summary(report, {}, "_work")
    assert "- The worker's handoff, remains: `add the test`" in said
    assert sum("found: `x`" in line for line in said) == 8
    assert secret not in "\n".join(said)


@pytest.mark.parametrize("claimed", [{}, {"summary": "ok"}, {"handoff": None}, {"handoff": "no"}])
def test_report_without_a_handoff_says_nothing_about_one(claimed):
    assert agents.handoff_lines({"claimed": claimed}) == []


def test_turn_closed_just_before_its_limit_counts_as_out_of_time():
    closed = {"status": "exhausted", "issues": ["time_exhausted"], "continues": "ad-5-1"}
    facts = retro.turn_facts(closed)
    assert (facts["status"], facts["continues"]) == ("timeout", "ad-5-1")
    assert retro.turn_facts({"status": "exhausted", "issues": []})["status"] == "exhausted"


def test_resumed_attempt_may_add_nothing(lab):
    cfg, runner, remote = lab
    runner.review = {"verdict": "reject", "findings": ["rename it"]}
    assert attempt(cfg, runner)[0].run().code == "review_rejected"
    runner.review = {"verdict": "approve", "findings": []}
    runner.work["files"] = {}
    second = _again(cfg, runner, 2).run()
    assert second.kind == "pr", second
    assert _pushed(remote) == ("1", ["new.txt"])


def test_kept_change_is_screened_with_the_rest(lab):
    cfg, runner, _remote = lab
    runner.work.update(files={"k.txt": "AKIA" + "ABCDEFGHIJKLMNOP\n"}, status="timeout")
    assert attempt(cfg, runner)[0].run().code == "timeout"
    runner.work.update(files={"ok.txt": "fine\n"}, status="completed")
    second = _again(cfg, runner, 2).run()
    assert (second.kind, second.code) == ("stopped", "secret_shaped_text")
    assert list((cfg.state_dir / "carry").glob("*")) == []


def test_kept_change_that_no_longer_applies_is_dropped(lab):
    cfg, runner, _remote = lab
    kept = carry.Carry(cfg.state_dir, "parent", 5)
    kept.patch.parent.mkdir(parents=True)
    kept.patch.write_text("not a patch\n")
    kept.meta.write_text(json.dumps({"files": ["a.txt"], "code": "gate_failed", "streak": 1}))
    outcome = attempt(cfg, runner)[0].run()
    assert outcome.kind == "pr"
    assert runner.seen[-1]["clean"]


def test_voided_work_is_never_kept(lab):
    cfg, runner, _remote = lab
    runner.work.update(issues=["worker_committed"])
    assert attempt(cfg, runner)[0].run().code == "worker_committed"
    assert not (cfg.state_dir / "carry").exists()


@pytest.mark.parametrize(
    ("files", "lines", "limit", "skipped"),
    [
        (["docs/a.md"], 26, 60, True),
        (["docs/a.md"], 61, 60, False),
        (["docs/a.md", "src/b.py"], 5, 60, False),
        (["docs/adr/126-x.md"], 5, 60, False),
        (["docs/a.md"], 5, 0, False),
    ],
)
def test_small_prose_change_gets_no_reviewing_turn(tmp_path, files, lines, limit, skipped):
    cfg = make_config(tmp_path, review_skip_docs_lines=limit)
    assert bool(policy.light_review(files, lines, cfg)) is skipped


# ── planned tasks are small, checkable and do not collide ───────────────────


def test_plan_drops_tasks_without_a_check_or_with_too_many_files(tmp_path):
    cfg = make_config(tmp_path)
    base = {"repo": "parent", "goal": "g", "validate": "true"}
    plan = {
        "tasks": [
            {**base, "title": "Fine", "scope": ["a.py"]},
            {**base, "title": "No check", "validate": ""},
            {
                **base,
                "title": "Too wide",
                "scope": [f"f{n}.py" for n in range(planner.MAX_SCOPE + 1)],
            },
        ]
    }
    assert [item["title"] for item in planner.proposals(plan, cfg, [], 5)] == ["Fine"]


def _scoped(number: int, label: str, *files: str) -> dict:
    listed = "\n".join(f"- `{name}`" for name in files)
    return issue(number, label, body=f"## Goal\n\nx\n\n## Files in scope\n\n{listed}\n")


def test_task_waits_while_an_open_pull_request_holds_its_files(line):
    sup, hub, started = line
    hub.issues = [
        _scoped(1, tasks.IN_PR, "r4/a.py", "r4/test_a.py"),
        _scoped(2, tasks.READY, "r4/b.py", "r4/test_a.py"),
        _scoped(3, tasks.READY, "r4/c.py"),
    ]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="")]
    sup.tick()
    assert [job.task.number for job in started] == [3]
    settle(sup)
    hub.issues, hub.prs["owner/parent"] = hub.issues[1:2], []
    sup.tick()
    assert [job.task.number for job in started] == [3, 2], "started once the other merged"


def test_task_in_the_pull_request_lane_without_one_goes_back_to_ready(line):
    sup, hub, started = line
    hub.issues = [
        _scoped(1, tasks.IN_PR, "r4/tests/"),
        _scoped(2, tasks.READY, "r4/tests/test_a.py"),
    ]
    sup.tick()
    settle(sup)
    assert started == [], "this tick still sees it holding r4/tests/"
    added = [call[call.index("--add-label") + 1] for call in hub.said("gh", "issue", "edit", "1")]
    assert added == [tasks.READY], "no pull request was ever recorded for it"
    hub.issues = [_scoped(1, tasks.READY, "r4/tests/"), hub.issues[1]]
    sup.tick()
    settle(sup)
    assert sorted(job.task.number for job in started) in ([1], [2]), "its files are free again"


def test_scope_is_read_from_the_issue_and_compared():
    body = "## Goal\n\nx\n\n## Files in scope\n\n- `r4/src/a.py`\n- docs/guide/ (new page)\n\n## Verify first\n\n- y\n"
    task = tasks.from_issue({"number": 1, "title": "t", "body": body}, "parent")
    assert task.scope == ("r4/src/a.py", "docs/guide/")
    assert tasks.overlaps(task.scope, ("docs/guide/intro.md",))
    assert tasks.overlaps(("r4/src/a.py",), task.scope)
    assert not tasks.overlaps(task.scope, ("r4/src/ab.py", "docs/guidelines.md"))
    assert not tasks.overlaps((), task.scope)


def test_task_waits_while_another_works_on_the_same_files(line):
    sup, hub, started = line
    held = threading.Event()

    def slow(_job):
        held.wait(10)
        return pipeline.Outcome(pipeline.FAILED, "gate_failed", "E501")

    sup._attempt = slow
    scope = "## Files in scope\n\n- src/a.py\n"
    hub.issues = [
        issue(1, tasks.READY, body=scope),
        issue(2, tasks.READY, body=scope),
        issue(3, tasks.READY),
    ]
    sup.tick()
    held.set()
    settle(sup)
    assert sorted(job.task.number for job in started) == [1, 3]


def test_agent_profile_reaches_the_worker_only_when_set(tmp_path):
    class Seen(Runner):
        env: dict = {}

        def run(self, argv, **kwargs):
            Seen.env = dict(kwargs.get("env") or {})
            return Result(1, " ".join(argv))

    for profile, expected in (("", None), ("terminal", "terminal")):
        cfg = dataclasses.replace(make_config(tmp_path), agent_profile=profile)
        cfg.state_dir.mkdir(parents=True, exist_ok=True)
        agents.Seats(cfg, Seen()).run(
            tmp_path, task_id="t", text="x", worktree=tmp_path, seat="work"
        )
        assert Seen.env.get("R4_AGENT_PROFILE") == expected


# ── the line restarts onto its new code, busy or not ────────────────────────


class Trees:
    """Stands in for git: the checkout's and the base branch's own-code tree."""

    def __init__(self, sup, here="A", there="A"):
        self.here, self.there, self.pulls = here, there, True
        sup.git.fetch = lambda *_: Result(0, "")
        sup.git.tree_id = lambda _c, _p, ref="HEAD": self.here if ref == "HEAD" else self.there
        sup.git.fast_forward = self._pull

    def _pull(self, *_):
        self.here = self.there if self.pulls else self.here
        return self.pulls


def test_line_restarts_when_idle_and_its_code_changed(line):
    sup, _hub, _ = line
    trees = Trees(sup)
    assert not sup.updated()
    trees.there = "B"
    sup.mem.last_update = 0
    assert sup.updated()


def test_line_restarts_after_someone_else_pulled_the_checkout(line):
    sup, _hub, _ = line
    trees = Trees(sup)
    assert not sup.updated()
    trees.here = trees.there = "B"
    sup.mem.last_update = 0
    assert sup.updated()


def _refreshes(sup, trees):
    moved = []
    sup.git.fast_forward = lambda *_a: moved.append(1) or True
    sup.git.rev = lambda *_a: "c0ffee1234"
    return moved


def test_the_runtime_is_refreshed_once_per_interval_without_a_restart(line, caplog):
    # 2026-12-21: a fix to r4's agent (#3316) reached the workers only by a
    # manual pull: the checkout moved only when tools/autodev changed.
    sup, _hub, _ = line
    trees = Trees(sup)
    moved = _refreshes(sup, trees)
    with caplog.at_level("INFO", logger="autodev"):
        sup.refresh_runtime()
        sup.refresh_runtime()
    assert moved == [1]
    assert "worker runtime refreshed to c0ffee123" in caplog.text
    assert not sup.updated()


def test_no_refresh_while_the_line_s_own_code_changed_on_the_base(line):
    sup, _hub, _ = line
    trees = Trees(sup)
    trees.there = "B"
    moved = _refreshes(sup, trees)
    sup.refresh_runtime()
    assert moved == []


def test_no_refresh_when_switched_off(line):
    sup, _hub, _ = line
    trees = Trees(sup)
    sup.cfg = dataclasses.replace(
        sup.cfg, limits=dataclasses.replace(sup.cfg.limits, runtime_refresh_min=0)
    )
    moved = _refreshes(sup, trees)
    sup.refresh_runtime()
    assert moved == []


def test_busy_line_starts_nothing_new_until_it_can_restart(line):
    sup, hub, started = line
    trees = Trees(sup)
    assert not sup.updated()
    trees.there = "B"
    sup.mem.last_update = 0
    sup.mem.plan = object()
    assert not sup.updated()
    hub.issues = [issue(1, tasks.READY)]
    sup.mem.plan = None
    sup.tick()
    assert started == []
    assert sup.updated()


def test_line_does_not_restart_in_a_loop_when_the_checkout_cannot_move(line):
    sup, _hub, _ = line
    trees = Trees(sup)
    assert not sup.updated()
    trees.there, trees.pulls = "B", False
    sup.mem.last_update = 0
    assert not sup.updated()


def test_dropped_connection_is_the_endpoints_failure_and_keeps_the_work(lab):
    cfg, runner, _remote = lab
    runner.work.update(status="error", tool_calls=9, summary="R4Error: Request failed: peer closed")
    outcome = attempt(cfg, runner)[0].run()
    assert (outcome.kind, outcome.code) == ("infra", "worker_not_run")
    assert len(list((cfg.state_dir / "carry").glob("*.patch"))) == 1


def test_a_rate_limit_refusal_is_the_endpoints_failure_and_keeps_the_work(lab):
    # 2026-12-21 (#3324): the endpoint key allows ten parallel requests.
    cfg, runner, _remote = lab
    said = (
        "RateLimitError: Rate limit exceeded: Limit type: max_parallel_requests. Current limit: 10"
    )
    runner.work.update(status="error", tool_calls=31, summary=said)
    outcome = attempt(cfg, runner)[0].run()
    assert (outcome.kind, outcome.code) == ("infra", "worker_not_run")
    assert len(list((cfg.state_dir / "carry").glob("*.patch"))) == 1


def test_other_turn_errors_after_work_began_use_an_attempt():
    report = {"status": "error", "tool_calls": 9, "claimed": {"summary": "R4Error: bad tool call"}}
    assert not agents.is_infra(report)


# ── red checks, a reviewer that did not finish, the check's environment ─────


def test_red_checks_are_run_once_more_before_a_fix(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="FAILURE", headRefOid="abc")]
    hub.runs = [
        {"databaseId": 78, "conclusion": "success"},
        {"databaseId": 77, "conclusion": "failure"},
    ]
    sup.tick()
    assert hub.said("gh", "run", "rerun", "77")[0][-1] == "--failed"
    assert started == []
    sup.tick()
    settle(sup)
    assert len(hub.said("gh", "run", "rerun")) == 1, "the same head is not run a third time"
    assert [job.fix for job in started] == [True]


def test_reviewer_that_ran_out_of_time_is_not_a_rejection(lab):
    cfg, runner, remote = lab
    runner.review, runner.review_status = None, "timeout"
    outcome = attempt(cfg, runner)[0].run()
    assert (outcome.kind, outcome.code) == ("infra", "reviewer_not_run")
    assert remote_branches(remote) == ["main"]
    assert len(list((cfg.state_dir / "carry").glob("*.patch"))) == 1, "the change is kept"


def test_task_check_is_run_by_the_line_not_by_the_worker(lab):
    cfg, runner, remote = lab
    run, job = attempt(cfg, runner)
    check = "test -f new.txt && bash scripts/gate.sh --files x && test ! -e CHECK_FAILS"
    run.job = dataclasses.replace(job, task=dataclasses.replace(job.task, validate=check))
    run.job = dataclasses.replace(
        run.job, repo=dataclasses.replace(job.repo, gate="bash scripts/gate.sh --files {files}")
    )
    runner.work["files"] = {"new.txt": "hello\n", "CHECK_FAILS": "x\n"}
    outcome = run.run()
    assert (outcome.kind, outcome.code) == ("failed", "validation_failed")
    assert not [c for c in runner.calls if c[:1] == ["r4"] and "--validate" in c]
    assert remote_branches(remote) == ["main"]
    assert "- The change is kept: the next attempt continues from it." in outcome.summary


@pytest.mark.parametrize(
    ("check", "expected"),
    [
        ("pytest -q a.py && bash scripts/ci-lint-local.sh --files a.py", "pytest -q a.py"),
        ("bash scripts/ci-lint-local.sh --files a.py", ""),
        ("pytest -q a.py", "pytest -q a.py"),
        ("", ""),
    ],
)
def test_planned_check_loses_the_gate(check, expected):
    gate = "bash scripts/ci-lint-local.sh --files {files}"
    assert pipeline.without_gate(check, gate) == expected


# ── labelled pull requests land; the line installs its own configuration ────


def labelled(number: int, **extra) -> dict:
    base = {"labels": [{"name": tasks.LAND}], "author": {"login": ME}}
    return pull(number, f"wave/line-{number}", **{**base, **extra})


def with_ops(sup, tmp_path, **extra):
    table = {"slug": "owner/ops", "checkout": str(tmp_path / "ops"), "apply": "true", **extra}
    sup.cfg = dataclasses.replace(sup.cfg, ops=config.OpsConfig(**table))


def test_labelled_pull_request_lands_when_green_even_while_paused(line):
    sup, hub, _ = line
    sup.pause("breaker")
    hub.prs["owner/parent"] = [labelled(21)]
    sup.land()
    assert hub.said("gh", "pr", "merge", "21")


@pytest.mark.parametrize(
    "extra",
    [
        {"checks": "FAILURE"},
        {"checks": ""},
        {"isDraft": True},
        {"mergeable": "CONFLICTING"},
        {"author": {"login": "someone"}},
        {"labels": []},
    ],
)
def test_labelled_pull_request_waits_or_is_left_alone(line, extra):
    sup, hub, _ = line
    hub.prs["owner/parent"] = [labelled(21, **extra)]
    sup.land()
    assert not hub.said("gh", "pr", "merge")


def test_umrs_pull_request_does_not_land_by_label(line):
    sup, hub, _ = line
    hub.prs["UMRS-org/umrs"] = [labelled(9)]
    sup.land()
    assert not hub.said("gh", "pr", "merge")
    with pytest.raises(config.ConfigError):
        config._ops({"slug": "UMRS-org/umrs", "checkout": "x", "apply": "true"})


def test_labelled_umrs_pull_request_lands_in_devel_and_never_in_main(line):
    sup, hub, _ = line
    devel = config._repo("umrs", {"slug": "UMRS-org/umrs", "merge": "auto", "base": "devel"})
    sup.cfg = dataclasses.replace(sup.cfg, repos={**sup.cfg.repos, "umrs": devel})
    hub.prs["UMRS-org/umrs"] = [labelled(9, baseRefName="main"), labelled(10, baseRefName="devel")]
    sup.land()
    assert len(hub.said("gh", "pr", "merge")) == 1
    assert hub.said("gh", "pr", "merge", "10")


def test_ops_pull_request_without_checks_lands_only_if_configured(line, tmp_path):
    sup, hub, _ = line
    hub.prs["owner/ops"] = [labelled(4, statusCheckRollup=[])]
    with_ops(sup, tmp_path)
    sup.land()
    assert not hub.said("gh", "pr", "merge")
    with_ops(sup, tmp_path, allow_no_checks=True)
    sup.mem.last_land = 0
    sup.land()
    assert hub.said("gh", "pr", "merge", "4")


# ── ready pull requests land into devel without the label (D-26) ────────────


def ready(number: int, *, checks: str = "SUCCESS", **extra) -> dict:
    base = {
        "author": {"login": ME},
        "baseRefName": "devel",
        "title": f"feat: change {number}",
        "changedFiles": 1,
        "files": [{"path": "src/umrs/x.py", "changeType": "MODIFIED"}],
        "statusCheckRollup": [
            run_of("UMRS CI", "ci-success", checks),
            run_of("UMRS CI", "lint", "SKIPPED"),
        ],
        "reviewDecision": "",
        "latestReviews": [],
        "reviews": [],
    }
    return pull(number, f"wave/session-{number}", **{**base, **extra})


def run_of(workflow: str, name: str, conclusion: str | None = "SUCCESS") -> dict:
    """A check run as ``gh pr list --json statusCheckRollup`` gives it."""
    return {
        "__typename": "CheckRun",
        "workflowName": workflow,
        "name": name,
        "conclusion": conclusion,
        "startedAt": "2026-12-18T04:23:00Z",
    }


#: UMRS's aggregate check, the one its main branch requires, by its workflow.
UMRS_CHECKS = ["UMRS CI / ci-success"]
#: Files UMRS's CI reads to decide pass or fail (test data: the real list is
#: in the operations configuration).
UMRS_LABEL_PATHS = ["ratchets/", "tests/allowed_skips*.txt", "*conftest.py", "CODEOWNERS"]


def land_ready_umrs(sup, **extra) -> None:
    table = {
        "slug": "UMRS-org/umrs",
        "merge": "auto",
        "base": "devel",
        "land_ready": True,
        "required_checks": UMRS_CHECKS,
        "label_paths": UMRS_LABEL_PATHS,
    }
    umrs = config._repo("umrs", {**table, **extra})
    sup.cfg = dataclasses.replace(sup.cfg, repos={**sup.cfg.repos, "umrs": umrs})


def test_ready_umrs_pull_request_lands_into_devel_pinned_to_its_head(line):
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(30)]
    sup.land()
    merged = hub.said("gh", "pr", "merge", "30")
    assert merged == [
        ["gh", "pr", "merge", "30", "--repo", "UMRS-org/umrs", "--merge",
         "--match-head-commit", "sha30"],
    ]  # fmt: skip


@pytest.mark.parametrize(
    "extra",
    [
        {"isDraft": True},
        {"author": {"login": "someone"}},
        {"baseRefName": "main"},
        {"headRefName": "wave/autodev-1816-a1-name-it"},
        {"title": "autodev: name the pipeline (task 1816)"},
        {"labels": [{"name": tasks.HOLD}]},
        {"labels": [{"name": tasks.CI_OK}]},
        {"files": [{"path": ".github/workflows/ci.yml", "changeType": "MODIFIED"}]},
        # GitHub names only the new path of a rename or copy: its old one may
        # lie under .github/ (found 2026-12-18).
        {"files": [{"path": "docs/old-ci.yml", "changeType": "RENAMED"}]},
        {"files": [{"path": "docs/ci-copy.yml", "changeType": "COPIED"}]},
        {"files": [{"path": "src/umrs/x.py"}]},
        # A path the line protects is a person's decision too.
        {"files": [{"path": "tools/autodev/policy.py", "changeType": "MODIFIED"}]},
        {"changedFiles": 120},
        # Green on what ran is not enough: the required check must be there
        # and pass (only security.yml ran, or ci.yml has not started).
        {"statusCheckRollup": [run_of("UMRS Security", "pip-audit")]},
        {"statusCheckRollup": [run_of("UMRS CI", "ci-success", "SKIPPED")]},
        {"statusCheckRollup": []},
        # The required check is pinned to a check run of its workflow: a
        # commit status, or a run of another workflow or app, of the same
        # name is not it (found 2026-12-18).
        {
            "statusCheckRollup": [
                {"__typename": "StatusContext", "context": "ci-success", "state": "SUCCESS"}
            ]
        },
        {
            "statusCheckRollup": [
                {
                    "__typename": "StatusContext",
                    "context": "UMRS CI / ci-success",
                    "state": "SUCCESS",
                }
            ]
        },
        {"statusCheckRollup": [run_of("Some Other Workflow", "ci-success")]},
        {"statusCheckRollup": [run_of("", "ci-success")]},
        # Files UMRS's CI reads to decide pass or fail, outside .github/: a
        # person's decision too (found 2026-12-18).
        {"files": [{"path": "ratchets/lint_baseline.json", "changeType": "MODIFIED"}]},
        {"files": [{"path": "tests/allowed_skips_r4_ext.txt", "changeType": "MODIFIED"}]},
        {"files": [{"path": "tests/knowledge/conftest.py", "changeType": "ADDED"}]},
        {"files": [{"path": "CODEOWNERS", "changeType": "ADDED"}]},
        {"checks": ""},
        {"checks": "FAILURE"},
        {"mergeable": "CONFLICTING"},
        {"headRefOid": ""},
    ],
)
def test_ready_pull_request_is_refused(line, extra):
    sup, hub, _ = line
    land_ready_umrs(sup, allow_no_checks=True)
    umrs = sup.cfg.repos["umrs"]
    assert policy.ready_refusal(ready(31), umrs, sup.cfg) == ""  # the same one, unchanged, lands
    hub.prs["UMRS-org/umrs"] = [ready(31, **extra)]
    sup.land()
    assert not hub.said("gh", "pr", "merge")
    assert policy.ready_refusal(ready(31, **extra), umrs, sup.cfg)


def test_ready_pull_request_is_left_alone_with_the_option_off(line):
    sup, hub, _ = line
    land_ready_umrs(sup, land_ready=False, required_checks=[], label_paths=[])
    hub.prs["UMRS-org/umrs"] = [ready(32)]
    sup.land()
    assert not hub.said("gh", "pr", "merge")


def test_github_change_lands_only_with_the_label_pinned(line):
    sup, hub, _ = line
    land_ready_umrs(sup)
    ci = {"files": [{"path": ".github/workflows/ci.yml", "changeType": "MODIFIED"}]}
    hub.prs["UMRS-org/umrs"] = [ready(33, labels=[{"name": tasks.LAND}], **ci)]
    sup.land()
    assert len(hub.said("gh", "pr", "merge")) == 1
    assert hub.said("gh", "pr", "merge", "33")[0][-2:] == ["--match-head-commit", "sha33"]


def test_land_ready_label_path_change_lands_only_with_the_label(line):
    sup, hub, _ = line
    land_ready_umrs(sup)
    gate = {"files": [{"path": "ratchets/complexity_baseline.py", "changeType": "MODIFIED"}]}
    hub.prs["UMRS-org/umrs"] = [ready(37, **gate), ready(38, labels=[{"name": tasks.LAND}], **gate)]
    sup.land()
    assert [call[3] for call in hub.said("gh", "pr", "merge")] == ["38"]
    assert "need the label" in policy.ready_refusal(
        ready(37, **gate), sup.cfg.repos["umrs"], sup.cfg
    )


def test_labelled_merge_is_pinned_and_refused_without_a_head(line):
    sup, hub, _ = line
    hub.prs["owner/parent"] = [labelled(21), labelled(22, headRefOid="")]
    sup.land()
    assert hub.said("gh", "pr", "merge") == [
        ["gh", "pr", "merge", "21", "--repo", "owner/parent", "--merge",
         "--match-head-commit", "sha21"],
    ]  # fmt: skip


def test_land_ready_is_off_by_default_and_only_where_the_line_may_merge():
    table = {"slug": "UMRS-org/umrs", "merge": "auto", "base": "devel"}
    assert not config._repo("umrs", table).land_ready
    assert not config.load(EXAMPLE).repos["parent"].land_ready
    on = {**table, "land_ready": True, "required_checks": UMRS_CHECKS, "label_paths": ["ratchets/"]}
    repo = config._repo("umrs", on)
    assert (repo.required_checks, repo.label_paths) == (("UMRS CI / ci-success",), ("ratchets/",))
    refused = [
        ({"base": "main", "merge": "never"}, "never merged"),
        ({"merge": "never"}, "needs merge"),
        ({"land_ready": "yes"}, "true or false"),
        ({"required_checks": []}, "required_checks"),
        ({"required_checks": "UMRS CI / ci-success"}, "required_checks"),
        ({"required_checks": [""]}, "required_checks"),
        # A check by name alone could come from anywhere: name its workflow.
        ({"required_checks": ["ci-success"]}, "WORKFLOW / CHECK"),
        ({"required_checks": [" / ci-success"]}, "WORKFLOW / CHECK"),
        ({"label_paths": []}, "label_paths"),
        ({"label_paths": "ratchets/"}, "label_paths"),
        ({"label_paths": ["/etc/"]}, "label_paths"),
        ({"label_paths": ["../x"]}, "label_paths"),
        # Keys that only mean something with land_ready are not taken silently.
        ({"land_ready": False}, "only with land_ready"),
        ({"land_ready": False, "label_paths": []}, "only with land_ready"),
        ({"land_ready": False, "required_checks": []}, "only with land_ready"),
    ]
    for extra, said in refused:
        with pytest.raises(config.ConfigError, match=said):
            config._repo("umrs", {**on, **extra})
    # Only into an integration branch: never a main, of any repository.
    parent = {"slug": "owner/parent", "merge": "auto", "land_ready": True}
    with pytest.raises(config.ConfigError, match="integration branch"):
        config._repo(
            "parent", {**parent, "required_checks": ["CI / CI Success"], "label_paths": ["x/"]}
        )


def test_retargeted_or_pushed_pull_request_is_not_merged(line):
    """The base and head are read again just before the merge: a pull request
    retargeted to main, or pushed to, since the list is left alone."""
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(34), ready(35), ready(36, labels=[{"name": tasks.LAND}])]
    hub.views["34"] = {"state": "OPEN", "baseRefName": "main", "headRefOid": "sha34"}
    hub.views["35"] = {"state": "OPEN", "baseRefName": "devel", "headRefOid": "pushed"}
    hub.views["36"] = {"state": "OPEN", "baseRefName": "main", "headRefOid": "sha36"}
    sup.land()
    assert not hub.said("gh", "pr", "merge")
    assert hub.said("gh", "pr", "view", "34", "--repo", "UMRS-org/umrs")


def review(login: str, state: str, when: str) -> dict:
    """A review as ``gh pr list --json reviews,latestReviews`` gives it."""
    return {"author": {"login": login}, "state": state, "submittedAt": when}


ASKED = review("maintainer", "CHANGES_REQUESTED", "2026-12-15T13:48:53Z")


@pytest.mark.parametrize(
    "extra",
    [
        {"latestReviews": [ASKED]},
        {"reviews": [ASKED]},
        # A comment after the change request changes nothing; GitHub may list
        # only the comment among the latest reviews.
        {
            "reviews": [ASKED, review("maintainer", "COMMENTED", "2026-12-16T00:00:00Z")],
            "latestReviews": [review("maintainer", "COMMENTED", "2026-12-16T00:00:00Z")],
        },
        # Another reviewer's approval does not answer this one's request.
        {"reviews": [ASKED, review("other", "APPROVED", "2026-12-16T00:00:00Z")]},
        {"reviewDecision": "CHANGES_REQUESTED"},
        {"reviewDecision": "REVIEW_REQUIRED"},
        # Reviews that were not read hold it too.
        {"reviews": None, "latestReviews": None},
    ],
)
def test_change_request_holds_a_ready_pull_request(line, extra):
    sup, hub, _ = line
    land_ready_umrs(sup)
    pr = ready(40, **extra)
    for key in [key for key, value in extra.items() if value is None]:
        del pr[key]
    hub.prs["UMRS-org/umrs"] = [pr]
    sup.land()
    assert not hub.said("gh", "pr", "merge")
    assert policy.ready_refusal(pr, sup.cfg.repos["umrs"], sup.cfg)


@pytest.mark.parametrize("answer", ["APPROVED", "DISMISSED"])
def test_answered_change_request_lets_a_ready_pull_request_land(line, answer):
    sup, hub, _ = line
    land_ready_umrs(sup)
    later = review("maintainer", answer, "2026-12-17T10:18:16Z")
    hub.prs["UMRS-org/umrs"] = [ready(41, reviews=[ASKED, later], latestReviews=[later])]
    sup.land()
    assert hub.said("gh", "pr", "merge", "41")


@pytest.mark.parametrize(
    "since",
    [
        {"labels": [{"name": tasks.HOLD}]},
        {"isDraft": True},
        {"latestReviews": [ASKED]},
        {"files": [{"path": ".github/workflows/ci.yml", "changeType": "MODIFIED"}]},
    ],
)
def test_ready_pull_request_changed_after_the_list_is_not_merged(line, since):
    """The ready rule runs again on the pull request read just before the
    merge: a hold, a draft flip or a change request since the list stops it."""
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(42)]
    hub.views["42"] = {"state": "OPEN", **ready(42, **since)}
    sup.land()
    assert not hub.said("gh", "pr", "merge")


def test_labelled_pull_request_changed_after_the_list_is_not_merged(line):
    sup, hub, _ = line
    hub.prs["owner/parent"] = [labelled(23)]
    hub.views["23"] = {"state": "OPEN", **labelled(23, isDraft=True)}
    sup.land()
    assert not hub.said("gh", "pr", "merge")


def test_checks_that_ran_before_a_retarget_do_not_land(line):
    """UMRS CI does not run again when a pull request is retargeted: its
    ci-success was computed against the old base (found 2026-12-18)."""
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(43), ready(44)]
    hub.base_changes[43] = "2026-12-18T05:00:00Z"  # after the checks started
    hub.base_changes[44] = "2026-12-18T04:00:00Z"  # before: they ran on devel
    sup.land()
    assert [call[3] for call in hub.said("gh", "pr", "merge")] == ["44"]
    pr = {**ready(43), "baseChangedAt": "2026-12-18T05:00:00Z"}
    assert "base changed" in policy.ready_refusal(pr, sup.cfg.repos["umrs"], sup.cfg)


@pytest.mark.parametrize("answer", ["[]", "{}", '{"data": {"repository": null}}', "not json"])
def test_unreadable_base_change_is_not_read_as_none(answer):
    class Says(Runner):
        def run(self, *_args, **_kwargs):
            return Result(0, answer)

    assert GitHub(Says()).base_changed_at("UMRS-org/umrs", 45) is None


def test_ready_pull_request_is_not_landed_when_its_base_changes_cannot_be_read(line):
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(46)]
    sup.gh.base_changed_at = lambda _slug, _number: None
    sup.land()
    assert not hub.said("gh", "pr", "merge")


def test_refused_merge_says_why_once_per_head(line, caplog):
    sup, hub, _ = line
    land_ready_umrs(sup)
    hub.prs["UMRS-org/umrs"] = [ready(47)]
    sup.gh.merge_pr = lambda *_args, **_kw: Result(1, "", "GraphQL: Base branch was modified")
    with caplog.at_level("DEBUG", logger="autodev"):
        for _ in range(3):
            sup.mem.last_land = 0.0
            sup.land()
    warned = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert warned == [
        "could not land https://github.com/owner/parent/pull/47 (ready): "
        "GraphQL: Base branch was modified"
    ]
    hub.prs["UMRS-org/umrs"] = [ready(47, headRefOid="pushed")]
    caplog.clear()
    with caplog.at_level("WARNING", logger="autodev"):
        sup.mem.last_land = 0.0
        sup.land()
    assert "Base branch was modified" in caplog.text, "a new head is said again"


class Labels(Hub):
    """Each repository has its own labels."""

    def __init__(self, have: dict[str, set[str]]) -> None:
        super().__init__()
        self.have = have

    def run(self, argv, **kwargs):
        argv = list(argv)
        if argv[1:3] == ["label", "list"]:
            names = sorted(self.have.get(argv[argv.index("--repo") + 1], set()))
            return Result(0, json.dumps([{"name": name} for name in names]))
        return super().run(argv, **kwargs)


def test_land_ready_repository_gets_the_hold_and_land_labels(tmp_path):
    """The documented per-pull-request hold must exist where the pull
    requests are, not only in the queue (found 2026-12-18)."""
    hub = Labels({"owner/parent": set(tasks.ALL_LABELS), "UMRS-org/umrs": {tasks.LAND}})
    sup = Supervisor(make_config(tmp_path), hub)
    sup.ensure_labels()
    assert not hub.said("gh", "label", "create")  # land_ready is off
    land_ready_umrs(sup)
    sup.ensure_labels()
    created = hub.said("gh", "label", "create")
    assert [(call[3], call[call.index("--repo") + 1]) for call in created] == [
        (tasks.HOLD, "UMRS-org/umrs")
    ]


class OpsTrees:
    def __init__(self, sup, here="A", there="B", moves=True):
        self.here, self.there, self.moves, self.applied = here, there, moves, []
        sup.git.fetch = lambda *_: Result(0, "")
        sup.git.tree_id = lambda _c, _p, ref="HEAD": self.here if ref == "HEAD" else self.there
        sup.git.fast_forward = self._pull
        sup.runner.run = lambda argv, **_kw: self.applied.append(argv) or Result(0, "")

    def _pull(self, *_):
        self.here = self.there if self.moves else self.here
        return self.moves


def test_new_configuration_is_installed_when_idle_then_the_line_restarts(line, tmp_path):
    sup, hub, started = line
    with_ops(sup, tmp_path, apply="bash setup.sh --enable")
    trees = OpsTrees(sup)
    sup.mem.plan = object()
    assert not sup.ops_updated()
    assert trees.applied == [], "nothing is installed while work runs"
    assert sup.mem.ops_stale, "and nothing new is started"
    sup.mem.plan = None
    assert sup.ops_updated()
    assert trees.applied == [["bash", "-c", "bash setup.sh --enable"]]


def test_ops_checkout_that_cannot_move_is_not_retried_forever(line, tmp_path):
    sup, _hub, _ = line
    with_ops(sup, tmp_path)
    trees = OpsTrees(sup, moves=False)
    assert not sup.ops_updated()
    sup.mem.last_ops = 0
    assert not sup.ops_updated()
    assert not sup.mem.ops_stale
    assert trees.applied == []


def test_line_without_an_ops_repository_leaves_it_alone(line):
    sup, _hub, _ = line
    assert not sup.ops_updated()


# ── a paused line still merges what is ready; a published change ends the pause


def test_paused_line_merges_a_ready_pull_request_and_starts_nothing(line):
    sup, hub, started = line
    sup.pause("breaker: 5 attempts in a row", 120)
    hub.issues = [issue(1, tasks.IN_PR), issue(2, tasks.READY)]
    hub.prs["owner/parent"] = [
        pull(11, "wave/autodev-1-a1-x"),
        pull(12, "wave/autodev-3-a1-y", checks="FAILURE"),
    ]
    sup.tick()
    settle(sup)
    assert hub.said("gh", "pr", "merge", "11")
    assert started == [], "no new attempt and no fix while paused"


def test_published_pull_request_ends_a_breaker_pause_from_before_a_restart(line):
    sup, hub, _ = line
    sup.pause("breaker: 5 attempts in a row", 120)
    hub.status = [{"number": 77}]
    assert sup.mem.trips == 0, "a new process does not remember the trips"
    sup._count(pipeline.Outcome(pipeline.PR, "published"))
    assert sup.paused() == ""
    assert hub.said("gh", "issue", "close", "77")


def test_published_pull_request_does_not_end_a_pause_a_person_set(line):
    sup, _hub, _ = line
    sup.pause("maintenance")
    sup._count(pipeline.Outcome(pipeline.PR, "published"))
    assert sup.paused() == "maintenance"


# ── ten attempts; blocked tasks come back by themselves; a moved base ───────


def test_a_task_gets_ten_attempts_by_default(tmp_path):
    assert make_config(tmp_path).limits.max_attempts == 10


def test_a_blocked_task_gets_its_attempts_back_when_the_line_starts_anew(line):
    sup, hub, _ = line
    hub.issues = [issue(5, tasks.BLOCKED)]
    hub.comments = [_said(f"{tasks.START_MARK} n={n} -->") for n in (1, 2, 3)]
    sup.reclaim()
    note = next(text for text in hub.texts if "auto-retry" in text)
    assert hub.said("gh", "issue", "edit", "5")
    done = [*hub.comments, _said(note)]
    assert tasks.attempts_used(tasks.since_retry(done, (ME,))) == 0, "attempts start again"
    assert not tasks.retry_pending(done, (ME,)), "its own note is not a person's request"


def test_a_task_waiting_to_be_written_again_is_not_retried_on_restart(line):
    sup, hub, _ = line
    hub.issues = [issue(5, tasks.BLOCKED, tasks.REWRITE)]
    sup.reclaim()
    assert not any("auto-retry" in text for text in hub.texts)
    assert not hub.said("gh", "issue", "edit", "5")


def test_failures_of_tasks_retried_after_a_restart_do_not_trip_the_breaker(line):
    # 2026-12-20: five attempts of blocked tasks retried after a restart
    # paused a working line.
    sup, hub, _ = line
    limits = dataclasses.replace(sup.cfg.limits, breaker_failures=5, breaker_tasks=3)
    sup.cfg = dataclasses.replace(sup.cfg, limits=limits)
    hub.issues = [issue(n, tasks.BLOCKED) for n in (1, 2, 3, 4)]
    sup.reclaim()
    for number in (1, 2, 3, 4, 1, 2):
        _fail(sup, number)
    assert sup.paused() == ""
    for number in (7, 8, 9, 7, 8):
        _fail(sup, number)
    assert "breaker" in sup.paused(), "other tasks still count"


def test_blocked_task_is_not_retried_by_the_line_forever(line):
    sup, hub, _ = line
    hub.issues = [issue(5, tasks.BLOCKED)]
    hub.comments = [_said(f"{tasks.AUTO_RETRY} -->\nagain") for _ in range(2)]
    sup.reclaim()
    assert not any("auto-retry" in text for text in hub.texts)


def test_moved_base_branch_voids_the_attempt_without_using_a_try(tmp_path):
    report = {"status": "completed", "issues": ["refs_changed"], "tool_calls": 5}
    moved = {**report, "refs_changed": ["refs/heads/main", "refs/remotes/origin/main"]}
    outcome = pipeline.work_failure(moved, tmp_path, "on", "wave/autodev-", base="main")
    assert (outcome.kind, outcome.code) == ("infra", "base_moved")
    other = {**report, "refs_changed": ["refs/heads/main", "refs/heads/elsewhere"]}
    outcome = pipeline.work_failure(other, tmp_path, "on", "wave/autodev-", base="main")
    assert (outcome.kind, outcome.code) == ("failed", "refs_changed")


def test_a_base_branch_updated_to_its_remote_keeps_the_attempt(tmp_path):
    # 2026-12-22: pulls of the line's checkout voided every running attempt.
    report = {"status": "completed", "issues": ["refs_changed"], "tool_calls": 5}
    report["modified_files"] = ["a.py"]
    moved = {**report, "refs_changed": ["refs/heads/main", "refs/remotes/origin/main"]}
    kept = pipeline.work_failure(moved, tmp_path, "on", "wave/autodev-", base="main", synced=True)
    assert kept is None
    other = {**moved, "refs_changed": ["refs/heads/main", "refs/heads/elsewhere"]}
    outcome = pipeline.work_failure(
        other, tmp_path, "on", "wave/autodev-", base="main", synced=True
    )
    assert (outcome.kind, outcome.code) == ("failed", "refs_changed")


# ── several work models: tasks spread over them, a retry and the review switch


def test_work_models_take_turns_and_the_other_one_reviews(tmp_path):
    cfg = dataclasses.replace(make_config(tmp_path), work_models=("kimi", "glm"))
    assert [cfg.seat_model("work", turn) for turn in (0, 1, 2)] == ["kimi", "glm", "kimi"]
    assert [cfg.seat_model("review", turn) for turn in (0, 1)] == ["glm", "kimi"]
    assert cfg.seat_model("plan", 1) == cfg.model
    named = dataclasses.replace(cfg, review_model="judge")
    assert named.seat_model("review", 0) == "judge"


def test_one_model_is_unchanged(tmp_path):
    cfg = make_config(tmp_path)
    assert {
        cfg.seat_model(seat, turn) for seat in ("work", "review", "plan") for turn in (0, 1)
    } == {cfg.model}


def test_attempt_runs_worker_and_reviewer_on_different_models(lab):
    cfg, runner, _remote = lab
    cfg = dataclasses.replace(cfg, work_models=("kimi", "glm"))
    run, job = attempt(cfg, runner)
    assert run.run().kind == "pr"
    used = [flag(call, "--model") for call in runner.said("r4", "worker", "run")]
    assert used == [cfg.seat_model("work", job.turn), cfg.seat_model("review", job.turn)]
    assert len(set(used)) == 2


def test_work_models_must_be_a_list_of_names(tmp_path):
    raw = {
        "checkout": "c",
        "state_dir": "s",
        "queue": "o/p",
        "source": "x",
        "trusted_authors": [ME],
    }
    raw["repos"] = {"parent": {"slug": "o/p"}}
    assert config.from_dict({**raw, "work_models": ["a", "b"]}).work_models == ("a", "b")
    with pytest.raises(config.ConfigError):
        config.from_dict({**raw, "work_models": "a"})


# ── the line reviews itself: a log of attempts, findings by rule, a standing issue


def logged(cfg, now=1_000_000.0, **entry):
    base = {"at": now, "task": 1, "kind": "failed", "code": "validation_failed", "model": "kimi"}
    base.update({"status": "completed", "seconds": 600.0, "calls": 30.0, "tokens": 1e6})
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    with (cfg.state_dir / retro.LOG_NAME).open("a") as handle:
        handle.write(json.dumps({**base, **entry}) + "\n")


def test_review_names_the_dominant_failure_the_stuck_task_and_the_slow_model(tmp_path):
    cfg = make_config(tmp_path)
    for _ in range(4):
        logged(cfg, task=7, seconds=1500.0)
    logged(cfg, task=8, kind="pr", code="published", model="glm", seconds=300.0)
    logged(cfg, task=9, at=1.0)
    (cfg.state_dir / retro.LOG_NAME).open("a").write("not json\n")
    summary = retro.summarize(cfg, now=1_000_100.0)
    assert (summary["attempts"], summary["published"]) == (5, 1), "old and broken rows are left out"
    said = "\n".join(retro.findings(summary, cfg))
    assert "`validation_failed` is 4 of 4" in said
    assert "Task #7 ended `validation_failed` 4 times" in said
    assert "`kimi` took 50.0 s per model call" in said and "`glm` took" not in said
    assert "| `glm` | 1 | 1 |" in retro.render(summary, cfg)
    assert retro.brief(summary, cfg).startswith("- ")


def test_review_of_a_quiet_day_says_so_and_tells_the_planner_nothing(tmp_path):
    cfg = make_config(tmp_path)
    summary = retro.summarize(cfg)
    assert "Nothing crossed a threshold." in retro.render(summary, cfg)
    assert retro.brief(summary, cfg) == ""
    assert agents.plan_text(cfg, [], 2, retro.brief(summary, cfg)) == agents.plan_text(cfg, [], 2)
    assert "- a finding" in agents.plan_text(cfg, [], 2, "- a finding")


def test_many_published_slivers_tell_the_planner_to_join_edits_of_one_kind(tmp_path):
    # 2026-12-21, maintainer on PR #3269 (one changed line): every task costs
    # a work turn, a review and CI runs, so slivers slow the line down.
    cfg = make_config(tmp_path)
    for _ in range(4):
        logged(cfg, kind="pr", code="published", lines=1.0, removed=1.0)
    logged(cfg, kind="pr", code="published", lines=90.0, removed=10.0)
    logged(cfg, kind="pr", code="published", lines=0.0, removed=200.0)
    summary = retro.summarize(cfg, now=1_000_100.0)
    said = retro.brief(summary, cfg)
    assert "4 of 6 published changes were at most 10 lines" in said
    assert "one task that covers every file of that kind" in said


def test_a_few_slivers_among_many_changes_are_not_a_finding(tmp_path):
    cfg = make_config(tmp_path)
    for _ in range(2):
        logged(cfg, kind="pr", code="published", lines=2.0, removed=0.0)
    for _ in range(10):
        logged(cfg, kind="pr", code="published", lines=60.0, removed=5.0)
    logged(cfg, kind="failed", code="validation_failed", lines=0.0, removed=0.0)
    said = retro.brief(retro.summarize(cfg, now=1_000_100.0), cfg)
    assert "at most 10 lines" not in said


def test_a_turn_records_the_lines_it_removed_as_well_as_added():
    facts = retro.turn_facts({"diff_stat": {"insertions": 3, "deletions": 40}})
    assert (facts["lines"], facts["removed"]) == (3.0, 40.0)


def test_time_limit_hits_are_named_with_the_setting(tmp_path):
    cfg = make_config(tmp_path)
    for status in ("timeout", "timeout", "completed"):
        logged(cfg, kind="pr", code="published", status=status, calls=0.0)
    said = "\n".join(retro.findings(retro.summarize(cfg, now=1_000_100.0), cfg))
    assert "2 of 3 work turns hit the time limit" in said and "worker_timeout_sec" in said


@pytest.mark.parametrize(
    ("kind", "code", "detail", "fix", "layer"),
    [
        ("pr", "published", "", False, ""),
        ("failed", "no_change", "", False, retro.PLANNING),
        ("failed", "no_change", "", True, retro.WORK),
        ("failed", "review_rejected", "- wrong", False, retro.WORK),
        ("failed", "review_rejected", f"- {tasks.CONTRADICTION} x", False, retro.PLANNING),
        ("failed", "gate_failed", "", False, retro.WORK),
        ("failed", "push_refused", "", False, retro.LINE),
        ("failed", "refs_changed", "", False, retro.LINE),
        ("infra", "host_full", "", False, retro.LINE),
    ],
)
def test_failed_attempt_is_filed_to_the_layer_that_has_to_change(kind, code, detail, fix, layer):
    assert retro.layer(kind, code, detail, fix=fix) == layer


def test_review_tells_the_planner_its_own_share_of_the_failures(tmp_path):
    cfg = make_config(tmp_path)
    for task in (1, 2, 3):
        logged(cfg, task=task, code="no_change")
    for task in (4, 5, 6, 7):
        logged(cfg, task=task, code="no_change", layer=retro.WORK)
    summary = retro.summarize(cfg, now=1_000_100.0)
    assert "3 of 7 failed attempts were planning faults" in retro.brief(summary, cfg)
    said = retro.render(summary, cfg)
    assert "- planning (" in said and "): 3" in said and "): 4" in said


def test_review_names_a_test_that_several_tasks_fail_on(tmp_path):
    cfg = make_config(tmp_path)
    for task in (1, 2):
        logged(cfg, task=task, tests=["t.py::a", f"t.py::only_{task}"])
    said = "\n".join(retro.findings(retro.summarize(cfg, now=1_000_100.0), cfg))
    assert "`t.py::a` failed in 2 different tasks" in said and "only_1" not in said


def test_every_finished_attempt_is_logged(line):
    sup, hub, _ = line
    hub.issues = [issue(1, tasks.READY)]
    sup.tick()
    settle(sup)
    found = retro.rows(sup.cfg, 1)
    assert [(row["task"], row["attempt"], row["code"]) for row in found] == [(1, 1, "gate_failed")]
    assert found[0]["model"] == sup.cfg.model
    assert found[0]["layer"] == retro.WORK


def test_review_is_posted_once_per_interval_on_one_standing_issue(line, monkeypatch):
    sup, hub, _ = line
    sup.review()
    sup.review()
    created = hub.said("gh", "issue", "create")
    assert len(created) == 1 and tasks.REPORT in created[0], (
        "the second call is inside the interval"
    )
    hub.reports = [{"number": 88}]
    later = time.time() + sup.cfg.limits.review_interval_min * 60 + 1
    monkeypatch.setattr(time, "time", lambda: later)
    sup.review()
    assert len(hub.said("gh", "issue", "create")) == 1
    assert hub.said("gh", "issue", "comment", "88") != []


def test_review_can_be_switched_off(tmp_path):
    hub = Hub()
    sup = Supervisor(make_config(tmp_path, review_interval_min=0), hub)
    sup.review()
    assert hub.calls == []


# ── the reviewer reads the change while the gate runs


def test_reviewer_reads_the_change_before_it_is_committed(lab):
    cfg, runner, remote = lab
    run, job = attempt(cfg, runner)
    assert run.run().kind == "pr"
    assert len(runner.reviewed) == 1, "the commit held what was reviewed: no second review"
    seen = runner.reviewed[0]
    assert seen["files"] == ["new.txt"]
    assert f"{job.branch} base" in seen["branches"], "the task's branch had no commit yet"
    assert _git(remote, "show", "--name-only", "--format=", job.branch).split() == ["new.txt"]


def test_failed_gate_is_named_even_when_the_reviewer_approved(lab):
    cfg, runner, _remote = lab
    runner.work = {**runner.work, "files": {"GATE_FAILS": "x\n"}}
    run, _job = attempt(cfg, runner)
    outcome = run.run()
    assert (outcome.kind, outcome.code) == (pipeline.FAILED, "gate_failed")
    assert run.stopped_at == "_gate" and len(runner.reviewed) == 1
    assert not runner.said("gh", "pr", "create")


def test_rejection_beside_a_green_gate_stops_before_the_commit(lab):
    cfg, runner, _remote = lab
    runner.review = {"verdict": "reject", "findings": ["new.txt:1 is wrong"]}
    run, job = attempt(cfg, runner)
    outcome = run.run()
    assert outcome.code == "review_rejected" and run.stopped_at == "_review"
    assert run.head == "", "nothing was committed"
    assert "passed: " in outcome.summary[-2] and "the repository gate" in outcome.summary[-2]


def test_commit_that_a_hook_changed_is_reviewed_again(lab):
    cfg, runner, _remote = lab
    hook = runner.repo / ".git" / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\necho added-by-hook >> new.txt\ngit add new.txt\n")
    hook.chmod(0o755)
    run, _job = attempt(cfg, runner)
    assert run.run().kind == "pr"
    ids = [flag(call, "--id") for call in runner.said("r4", "worker", "run")]
    assert ids == ["ad-5-1", "ad-5-1-r", "ad-5-1-c-r"]
    assert runner.reviewed[1]["files"] == ["new.txt"]


# ── a large piece of work as several tasks: side by side, or one after another


def test_task_waits_for_the_tasks_it_comes_after(line):
    sup, hub, started = line
    first = issue(7, tasks.IN_PR)
    later = issue(8, tasks.READY, body="Do it.\n```autodev\nafter: 7, 99\n```")
    hub.issues = [first, later, issue(9, tasks.READY)]
    sup.tick()
    settle(sup)
    assert [job.task.number for job in started] == [9], "7 is still open; 99 is not in the queue"
    hub.issues = [later]
    sup.tick()
    settle(sup)
    assert [job.task.number for job in started] == [9, 8]


def piece(title: str, **more) -> dict:
    return {"title": title, "repo": "parent", "goal": "g", "validate": "true", **more}


def test_plan_keeps_a_later_piece_only_with_the_piece_it_needs(tmp_path):
    cfg = make_config(tmp_path)
    plan = {
        "tasks": [
            piece("Add the parser"),
            piece("Use the parser", after=["Add the parser"]),
            piece("Orphan", after=["A task that is not in this plan"]),
            piece("Beside them"),
        ]
    }
    kept = planner.proposals(plan, cfg, [], 4)
    assert [item["title"] for item in kept] == ["Add the parser", "Use the parser", "Beside them"]
    assert planner.proposals(plan, cfg, ["add the parser"], 4)[0]["title"] == "Beside them"
    assert [item["title"] for item in planner.proposals(plan, cfg, [], 1)] == ["Add the parser"]


def test_filed_pieces_name_the_issue_they_come_after(line):
    sup, hub, _ = line
    plan = {"tasks": [piece("Add the parser"), piece("Use the parser", after=["Add the parser"])]}
    found = planner.proposals(plan, sup.cfg, [], 4)
    sup.mem.plan = sup.pool.submit(lambda: (found, ""))
    sup.mem.plan.result(timeout=10)
    sup._file_plan()
    bodies = [text for text in hub.texts if "```autodev" in text]
    assert "after:" not in bodies[0] and "after: 501\n" in bodies[1]
    assert tasks.from_issue({"number": 502, "body": bodies[1]}, "parent").after == (501,)


# ── decision records are a target of the line: not held, always reviewed


def test_decision_record_is_not_held_but_always_reviewed(tmp_path):
    cfg = make_config(tmp_path, review_skip_docs_lines=60)
    assert policy.hold_reasons(["docs/adr/128-x.md"], 30, cfg) == []
    assert policy.light_review(["docs/adr/128-x.md"], 5, cfg) == ""
    assert policy.hold_reasons(["AGENTS.md"], 3, cfg) != []
    assert policy.hold_reasons(["tools/autodev/policy.py"], 3, cfg) != []


# ── CI is a target of the line, behind a screen: nothing may be taken away

_CI = """name: ci
on:
  pull_request:
  push:
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: ruff check .
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pytest -q
"""
_MORE = _CI + "  types:\n    runs-on: ubuntu-latest\n    steps:\n      - run: mypy .\n"
_WF = ".github/workflows/ci.yaml"


@pytest.mark.parametrize(
    ("after", "said"),
    [
        (_MORE, ""),
        (_CI.replace("pytest -q", "pytest -q -n 4"), ""),
        (_CI[: _CI.index("  test:")], "loses the job test"),
        (_CI.replace("      - run: ruff check .\n", ""), "fewer steps"),
        (_CI.replace("  push:\n", ""), "no longer runs on push"),
        (_CI.replace("pytest -q", "pytest -q || true"), "adds `- run: pytest -q || true`"),
        (_MORE + "    continue-on-error: true\n", "continue-on-error"),
        (_CI.replace("pytest -q", "pytest -q --deselect tests/test_x.py"), "--deselect"),
        ("", "is removed"),
        (_MORE + "    env:\n      TOKEN: ${{ secrets.DEPLOY }}\n", "secrets.DEPLOY"),
        (_MORE + "    permissions:\n      contents: write\n", "contents: write"),
        (
            _CI.replace("  pull_request:", "  pull_request:\n  pull_request_target:"),
            "pull_request_target",
        ),
    ],
)
def test_ci_screen_passes_additions_and_names_what_is_taken_away(after, said):
    found = "; ".join(policy.ci_weakening({_WF: _CI}, {_WF: after}))
    assert (said in found) if said else (found == "")


def test_new_workflow_is_screened_for_failures_that_pass():
    assert policy.ci_weakening({}, {_WF: _CI}) == []
    assert policy.ci_weakening({}, {_WF: _CI.replace("pytest -q", "pytest -q || true")}) != []


def test_ci_change_merges_only_with_the_screen_label(tmp_path):
    cfg = make_config(tmp_path)
    repo = cfg.repos["parent"]
    free = pull(1, "wave/autodev-1-a1-x", files=[{"path": _WF}], labels=[{"name": tasks.CI_OK}])
    assert policy.merge_refusal(free, repo, cfg, 0) == ("", "")
    code, why = policy.merge_refusal(
        pull(2, "wave/autodev-2-a1-x", files=[{"path": _WF}]), repo, cfg, 0
    )
    assert code == "hold" and tasks.CI_OK in why
    assert policy.hold_reasons([".github/instructions/x.instructions.md"], 3, cfg) != []
    assert policy.hold_reasons([_WF], 3, cfg) == []
    assert policy.hold_reasons([".github/workflows/public-export.yaml"], 3, cfg) != []


def with_ci(runner, remote):
    path = runner.repo / _WF
    path.parent.mkdir(parents=True)
    path.write_text(_CI)
    _git(runner.repo, "add", _WF)
    _git(runner.repo, "commit", "-q", "-m", "ci")
    _git(runner.repo, "push", "-q", "origin", "HEAD:main")


def test_attempt_that_adds_to_ci_gets_the_label_and_no_hold(lab):
    cfg, runner, remote = lab
    with_ci(runner, remote)
    runner.work = {**runner.work, "files": {_WF: _MORE}}
    run, _job = attempt(cfg, runner)
    outcome = run.run()
    assert outcome.kind == "pr" and outcome.holds == ()
    assert runner.said("gh", "pr", "edit")[0][-1] == tasks.CI_OK


def test_attempt_that_takes_a_job_out_of_ci_is_held(lab):
    cfg, runner, remote = lab
    with_ci(runner, remote)
    runner.work = {**runner.work, "files": {_WF: _CI[: _CI.index("  test:")]}}
    run, _job = attempt(cfg, runner)
    outcome = run.run()
    assert outcome.kind == "pr" and "loses the job test" in outcome.holds[0]
    assert runner.said("gh", "pr", "edit")[0][-1] == tasks.HOLD


# ── a plan that ended while the line waits to restart does not hold the restart


def test_waiting_line_files_a_finished_plan_and_then_restarts(line, monkeypatch):
    sup, hub, _ = line
    monkeypatch.setattr(sup.git, "tree_id", lambda *_a, **_k: "new")
    monkeypatch.setattr(sup.git, "fast_forward", lambda *_a, **_k: True)
    sup.mem.own_tree, sup.mem.stale, sup.mem.last_update = "old", True, time.time()
    found = planner.proposals({"tasks": [piece("Add the parser")]}, sup.cfg, [], 4)
    sup.mem.plan = sup.pool.submit(lambda: (found, ""))
    sup.mem.plan.result(timeout=10)
    assert sup.updated() is False, "a plan is pending"
    sup.tick()
    assert sup.mem.plan is None and len(hub.said("gh", "issue", "create")) == 1
    assert sup.updated() is True


# ── a cancelled run is run again whole, not handed to a worker to fix


def test_cancelled_checks_are_run_again_whole_before_a_fix(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="FAILURE", headRefOid="abc")]
    hub.runs = [{"databaseId": 79, "conclusion": "cancelled"}]
    sup.tick()
    again = hub.said("gh", "run", "rerun", "79")
    assert again and "--failed" not in again[0]
    assert started == []


# ── a fix attempt is given the error, not the end of the log

_JOB_LOG = "\n".join(
    [
        "Type Check\tSet up job\t2026-12-15T16:12:20.1Z hello",
        "Type Check\tRun mypy\t2026-12-15T16:12:40.1Z   r4/a.py:arg-type:old one",
        "Type Check\tRun mypy\t2026-12-15T16:12:40.2Z ##[error]new mypy errors not in baseline: 1",
        "Type Check\tRun mypy\t2026-12-15T16:12:40.3Z   r4/progress.py:type-arg:Missing type arguments",
        "Type Check\tRun mypy\t2026-12-15T16:12:40.4Z ##[error]Process completed with exit code 1.",
        "Type Check\tPost checkout\t2026-12-15T16:12:46.5Z ##[error]The operation was canceled.",
        "CI Success\tCheck all jobs\t2026-12-15T16:13:09.1Z ##[error]One or more required jobs failed",
    ]
)


def test_error_lines_name_the_failed_test_far_above_the_summary():
    step = "VS Code Extension\tRun tests\t2026-12-17T01:08:18.1Z "
    rows = ["ok 1 - fine", "not ok 295 - PARITY.md is generated", "  error: stale"]
    rows += [f"ok {n} - fine" for n in range(300, 400)]
    rows += ["# fail 1", "##[error]Process completed with exit code 1."]
    said = github.error_lines("\n".join(step + row for row in rows))
    assert "not ok 295 - PARITY.md is generated\n  error: stale" in said
    assert "ok 350" not in said and said.endswith("exit code 1.")


def test_error_lines_keep_the_failed_step_and_drop_the_rest():
    said = github.error_lines(_JOB_LOG)
    assert said.startswith("== Type Check / Run mypy\n")
    assert "r4/progress.py:type-arg:Missing type arguments" in said and "2026-12-15T" not in said
    assert "canceled" not in said and "required jobs failed" not in said and "hello" not in said
    assert github.error_lines("") == ""


class Runs(Runner):
    """A run that a failing job cancelled: its conclusion is not "failure"."""

    def run(self, argv, **_kwargs):
        argv = list(argv)
        if argv[1] == "api" and "/commits?" in argv[2]:
            return Result(0, json.dumps(["abc"]))
        if argv[1] == "api" and "head_sha=abc" in argv[2]:
            return Result(
                0,
                json.dumps(
                    [
                        {
                            "databaseId": 9,
                            "conclusion": "cancelled",
                            "headBranch": "wave/autodev-1-a1-x",
                        }
                    ]
                ),
            )
        if argv[1] == "api":
            steps = [{"conclusion": "failure"}]
            jobs = [
                {"id": 5, "name": "Type Check", "steps": steps},
                {"id": 6, "name": "CI Success", "steps": steps},
            ]
            return Result(0, json.dumps(jobs))
        return Result(0, _JOB_LOG if "5" in argv else "")


def test_fix_attempt_gets_the_error_of_a_run_its_own_failure_cancelled():
    said = GitHub(Runs()).failed_log("owner/parent", "wave/autodev-1-a1-x")
    assert "r4/progress.py:type-arg" in said


# ── old temporary files are removed; a full host is not the task's fault


@pytest.fixture(autouse=True)
def roomy_host(monkeypatch):
    """The tests do not depend on how full this machine's /tmp is."""
    monkeypatch.setattr(cleanup, "inodes_used", lambda _path: 10)


@pytest.mark.parametrize(
    ("pattern", "ok"),
    [
        ("/tmp/venue-*", True),
        ("/tmp/r4-sandbox-*/*", True),
        ("/var/tmp/r4.*", True),
        ("STATE/tmp/*", True),
        ("/tmp/*", False),
        ("/tmp/", False),
        ("/home/someone/*", False),
        ("/tmp/../etc/*", False),
        ("venue-*", False),
    ],
)
def test_cleanup_patterns_stay_below_a_temporary_directory(tmp_path, pattern, ok):
    state = tmp_path / "state"
    assert cleanup.allowed(pattern.replace("STATE", str(state)), state) is ok


def tree(path: Path) -> Path:
    (path / "sub").mkdir(parents=True)
    (path / "sub" / "f").write_text("x")
    return path


def test_sweep_removes_what_is_old_and_mine_and_nothing_else(tmp_path):
    old, other = tree(tmp_path / "venue-old"), tree(tmp_path / "keep-old")
    later = time.time() + 7200
    assert cleanup.sweep((str(tmp_path / "venue-*"),), 3600, now=later) == 1
    assert not old.exists() and other.exists(), "nothing outside the patterns"


def test_sweep_keeps_what_is_young(tmp_path):
    tree(tmp_path / "venue-young")
    assert cleanup.sweep((str(tmp_path / "venue-*"),), 3600) == 0


def test_sweep_removes_a_link_and_not_what_it_points_at(tmp_path):
    kept = tree(tmp_path / "target")
    (tmp_path / "venue-link").symlink_to(kept)
    assert cleanup.sweep((str(tmp_path / "venue-*"),), 3600, now=time.time() + 7200) == 1
    assert (kept / "sub" / "f").exists() and not (tmp_path / "venue-link").is_symlink()


def test_config_refuses_a_cleanup_pattern_outside_temporary_directories(tmp_path):
    raw = {"checkout": "c", "state_dir": str(tmp_path / "s"), "queue": "o/p", "source": "x"}
    raw |= {"trusted_authors": [ME], "repos": {"parent": {"slug": "o/p"}}}
    made = config.from_dict(
        {**raw, "cleanup": {"patterns": ["/tmp/venue-*"], "older_than_hours": 4}}
    )
    assert made.cleanup.patterns == ("/tmp/venue-*",) and made.cleanup.older_than_hours == 4
    with pytest.raises(config.ConfigError):
        config.from_dict({**raw, "cleanup": {"patterns": ["/home/someone/*"]}})


def test_a_check_that_failed_because_the_host_is_full_is_not_the_tasks_fault():
    full = pipeline._stopped("gate_failed", "OSError: [Errno 28] No space left on device: '/tmp/x'")
    assert (full.kind, full.code) == (pipeline.INFRA, "host_full")
    real = pipeline._stopped("gate_failed", "E501 line too long")
    assert (real.kind, real.code) == (pipeline.FAILED, "gate_failed")


def test_line_sweeps_once_per_interval_and_reports_a_full_host(line, monkeypatch, tmp_path):
    sup, _hub, _ = line
    stale = sup.cfg.state_dir / "tmp" / "old"
    stale.mkdir(parents=True)
    conf = config.CleanupConfig(
        patterns=(str(stale.parent / "*"),), older_than_hours=0, swap_watch_percent=0
    )
    sup.cfg = dataclasses.replace(sup.cfg, cleanup=conf)
    sup.clean()
    assert sup.mem.cleaning.result(timeout=10) == 1 and not stale.exists()
    first = sup.mem.cleaning
    sup.clean()
    assert sup.mem.cleaning is first, "inside the interval nothing is started"
    monkeypatch.setattr(cleanup, "inodes_used", lambda _path: 96)
    said = "\n".join(retro.findings(retro.summarize(sup.cfg), sup.cfg))
    assert "96% of its inodes" in said


def _fake_proc(root, *rows):
    """A /proc with a meminfo at 90 % swap and one status file per row:
    (pid, uid, name, state, swap MB)."""
    (root / "meminfo").write_text(
        "MemAvailable: 40000000 kB\nSwapTotal: 1000000 kB\nSwapFree: 100000 kB\n"
    )
    for pid, uid, name, state, mb in rows:
        (root / str(pid)).mkdir()
        (root / str(pid) / "status").write_text(
            f"Name:\t{name}\nState:\t{state}\nUid:\t{uid}\t{uid}\t{uid}\t{uid}\nVmSwap:\t{mb * 1024} kB\n"
        )
    return str(root / "meminfo"), str(root)


def test_swap_watch_names_the_largest_holders_of_this_account(tmp_path):
    me, other = os.getuid(), os.getuid() + 1
    meminfo, proc = _fake_proc(
        tmp_path,
        (11, me, "opencode", "S (sleeping)", 3798),
        (12, me, "opencode", "T (stopped)", 601),
        (13, other, "postgres", "S (sleeping)", 9000),
        (14, me, "bash", "S (sleeping)", 0),
    )
    said = cleanup.swap_finding(80, meminfo, proc)
    assert said.startswith("Swap is 90% full")
    assert "`opencode` 3798 MB (pid 11)" in said and "`opencode` 601 MB (pid 12, suspended)" in said
    assert "postgres" not in said and "bash" not in said, "only this account's holders"
    assert cleanup.swap_finding(95, meminfo, proc) == "", "under the threshold"
    assert cleanup.swap_finding(0, meminfo, proc) == "", "0 turns it off"
    assert cleanup.swap_holders(str(tmp_path / "no-proc")) == [], "no /proc: nothing, no error"


def test_swap_is_reported_in_the_review_and_without_cleanup_patterns(line, monkeypatch):
    sup, _hub, _ = line
    monkeypatch.setattr(
        cleanup, "swap_finding", lambda percent: "Swap is 90% full" if percent else ""
    )
    sup.cfg = dataclasses.replace(sup.cfg, cleanup=config.CleanupConfig(swap_watch_percent=80))
    said = "\n".join(retro.findings(retro.summarize(sup.cfg), sup.cfg))
    assert "Swap is 90% full" in said and "does not touch them" in said
    warned = []
    monkeypatch.setattr(supervisor.LOG, "warning", lambda *args: warned.append(args[0] % args[1:]))
    sup.cfg = dataclasses.replace(sup.cfg, cleanup=config.CleanupConfig(patterns=()))
    sup.clean()
    assert warned == ["Swap is 90% full"] and sup.mem.cleaning is None


# ── a task that cannot pass is written again; the breaker counts tasks


def _ended(*codes: str) -> list[dict]:
    """The line's own comments of attempts that ended like ``codes``."""
    said = []
    for n, code in enumerate(codes, 1):
        said.append(_said(f"{tasks.START_MARK} n={n} id=ad-1-{n} -->"))
        said.append(_said(f"{tasks.RESULT_MARK} n={n} outcome={code} -->\nAttempt {n}"))
    return said


@pytest.mark.parametrize(
    ("codes", "lost"),
    [
        (("no_change", "no_change"), True),
        (("validation_failed", "review_rejected", "validation_failed", "review_rejected"), True),
        (("gate_failed", "review_rejected", "validation_failed", "review_rejected"), False),
        (("no_change", "validation_failed"), False),
        (("no_change", tasks.INFRA, "no_change"), True),
        (("review_rejected", "review_rejected", "validation_failed", "validation_failed"), False),
        (("validation_failed",), False),
    ],
)
def test_unwinnable_is_a_premise_that_fails_twice_or_a_tug_between_check_and_reviewer(codes, lost):
    assert bool(tasks.unwinnable(_ended(*codes))) is lost


@pytest.mark.parametrize(
    ("codes", "too_large"),
    [
        (("timeout", "exhausted", "timeout"), True),
        (("exhausted", "exhausted", "exhausted"), True),
        (("timeout", "exhausted"), False),
        (("timeout", "timeout", "validation_failed"), False),
        (("validation_failed", "timeout", "exhausted"), False),
        (("exhausted", tasks.INFRA, "timeout", "timeout"), True),
    ],
)
def test_three_attempts_in_a_row_out_of_time_or_rounds_send_the_task_to_be_split(codes, too_large):
    # 2026-12-21: #2945 timed out at 90 minutes, then ran out of tool rounds
    # and was taken for a false premise; it needed splitting. 2026-12-22: three,
    # not two, since an attempt goes on where the one before it stopped.
    said = tasks.unwinnable(_ended(*codes))
    assert ("too large for one task" in said) is too_large


def test_task_that_cannot_pass_is_stopped_early_and_marked_to_be_written_again(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    hub.comments = _ended("no_change", "no_change")
    sup.tick()
    assert not started, "no third attempt"
    edits = hub.said("gh", "issue", "edit", "1")
    assert any(tasks.BLOCKED in call for call in edits)
    assert any(tasks.REWRITE in call for call in edits)


def test_first_no_change_is_rewritten_without_a_second_attempt(line, monkeypatch):
    sup, hub, started = line
    task = tasks.from_issue(issue(1, tasks.READY), "parent")
    hub.comments = _ended("no_change")

    assert sup._job(task, None) is None
    assert started == [], "the first no_change does not start another worker"
    edits = hub.said("gh", "issue", "edit", "1")
    assert (tasks.BLOCKED in edits[0], tasks.REWRITE in edits[1]) == (True, True)
    reason = "\n".join(hub.texts)
    assert "changed nothing" in reason

    prompts = []

    def fake_plan(cfg, _git, _seats, queued, count, again, _runner, _held):
        prompts.append(agents.plan_text(cfg, queued, count, again=again))
        return [], ""

    monkeypatch.setattr(supervisor.planner, "run", fake_plan)
    rewritten = tasks.from_issue(issue(1, tasks.BLOCKED, tasks.REWRITE), "parent")
    snap = Snapshot(tasks={1: rewritten}, prs={"parent": [], "umrs": []})
    sup.plan(snap)
    sup.mem.plan.result(timeout=10)
    assert len(prompts) == 1
    assert "To write again" in prompts[0]
    assert "- 1: Task 1" in prompts[0]
    assert "gh issue view <number> --repo owner/parent --comments" in prompts[0]


def _failing(*attempts: tuple[str, str]) -> list[dict]:
    """Attempts that ended with a code and an output, as the line writes them."""
    said = _ended(*(code for code, _ in attempts))
    for entry, (_, output) in zip(said[1::2], attempts, strict=True):
        entry["body"] += f"\n\n- Changed: 2 files\n\n```\n{output}\n```"
    return said


_ONE, _TWO = "FAILED t/test_a.py::test_one - x\n", "FAILED t/test_a.py::test_two - y\n"


@pytest.mark.parametrize(
    ("attempts", "stuck"),
    [
        ((("gate_failed", _ONE + "1 failed in 3.1s"), ("gate_failed", _ONE + "in 9.9s")), True),
        ((("gate_failed", _ONE + _TWO), ("gate_failed", _ONE)), False),
        ((("gate_failed", _ONE), ("validation_failed", _ONE)), False),
        ((("gate_failed", _ONE), ("review_rejected", "- no"), ("gate_failed", _ONE)), False),
        ((("gate_failed", _ONE), (tasks.INFRA, "down"), ("gate_failed", _ONE)), True),
        ((("review_rejected", "- no"), ("review_rejected", "- no")), False),
        ((("gate_failed", "1 CHECKS FAILED"), ("gate_failed", "1 CHECKS FAILED")), False),
        ((("gate_failed", ""), ("gate_failed", "")), False),
    ],
)
def test_task_is_stuck_on_the_same_tests_not_on_the_same_kind_of_failure(attempts, stuck):
    assert bool(tasks.stuck_tests(_failing(*attempts))) is stuck


_STUCK = (("validation_failed", _ONE), ("validation_failed", _ONE))


def _added(hub, number: int = 1) -> set[str]:
    """The labels the line put on an issue."""
    calls = hub.said("gh", "issue", "edit", str(number))
    return {call[n + 1] for call in calls for n, word in enumerate(call) if word == "--add-label"}


def test_stuck_task_goes_to_the_planner_with_the_tests_it_stopped_on(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    hub.comments = _failing(*_STUCK)
    sup.tick()
    assert not started, "no third attempt"
    assert {tasks.BLOCKED, tasks.REWRITE} <= _added(hub)
    assert "t/test_a.py::test_one" in "".join(hub.texts)


def test_task_stuck_on_tests_other_tasks_fail_too_waits_and_is_not_written_again(line):
    sup, hub, started = line
    logged(sup.cfg, now=time.time(), task=9, tests=["t/test_a.py::test_one"])
    hub.issues = [issue(1, tasks.READY)]
    hub.comments = _failing(*_STUCK)
    sup.tick()
    assert not started
    assert tasks.BLOCKED in _added(hub) and tasks.REWRITE not in _added(hub)
    assert "#9 failed on them too" in "".join(hub.texts)


def test_repair_of_a_red_base_is_never_written_again(line):
    sup, hub, _ = line
    task = tasks.from_issue(
        {**issue(1, tasks.READY), "title": repair.title("main", "AI CI")}, "parent"
    )
    hub.comments = _failing(*_STUCK)
    assert sup._job(task, None) is not None and not _added(hub), "it goes on"
    hub.comments = _ended("no_change", "no_change")
    assert sup._job(task, None) is None, "only a person can repair it: said after two turns"
    assert tasks.BLOCKED in _added(hub) and tasks.REWRITE not in _added(hub)


def test_task_with_an_open_pull_request_is_not_written_again_after_a_retry(line):
    sup, hub, _ = line
    task = tasks.from_issue(issue(1, tasks.READY), "parent")
    hub.comments = [*_ended("published"), _said("/autodev retry", own=False), *_failing(*_STUCK)]
    assert sup._job(task, None) is None
    assert tasks.BLOCKED in _added(hub) and tasks.REWRITE not in _added(hub)


def test_plan_that_was_refused_whole_is_followed_by_one_more_turn_at_once(line):
    sup, _, _ = line
    sup.cfg.state_dir.mkdir(parents=True, exist_ok=True)
    (sup.cfg.state_dir / planner.REFUSED_FILE).write_text('{"Split it": "its check passes"}')
    after = []
    for _ in range(2):
        sup.mem.last_plan = time.time()
        sup.mem.plan = sup.pool.submit(lambda: ([], ""))
        sup.mem.plan.result()
        sup._file_plan()
        after.append(sup.mem.last_plan == 0.0)
    assert after == [True, False]


def test_retry_by_a_person_gives_such_a_task_its_attempts_back(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    hub.comments = [*_ended("no_change", "no_change"), _said("/autodev retry", own=False)]
    sup.tick()
    assert [job.task.number for job in started] == [1]


def test_planning_turn_is_shown_the_tasks_to_write_again(tmp_path):
    cfg = make_config(tmp_path)
    text = agents.plan_text(cfg, [], 4, "", {1189: "Extract iteration decisions"})
    assert "To write again" in text and "- 1189: Extract iteration decisions" in text
    assert "gh issue view" not in agents.plan_text(cfg, [], 4)


def test_rewritten_task_closes_only_the_original_with_a_created_replacement(line):
    sup, hub, _ = line
    plan = {"tasks": [{**piece("Split the decision"), "replaces": 7}]}
    found = planner.proposals(plan, sup.cfg, [], 4)
    sup.mem.plan_rewrites = (7, 8)
    sup.mem.plan = sup.pool.submit(lambda: (found, ""))
    sup.mem.plan.result(timeout=10)
    sup._file_plan()
    assert any(
        "Written again as #501" in " ".join(call) for call in hub.said("gh", "issue", "close", "7")
    )
    assert len(hub.said("gh", "issue", "close")) == 1
    assert hub.said("gh", "issue", "comment", "8") == []
    assert sup.mem.plan_rewrites == () and sup.mem.last_plan == 0.0, (
        "work found: plan again at once"
    )


@pytest.mark.parametrize("unrelated", [False, True], ids=["declined", "omitted"])
def test_planning_turn_without_a_replacement_keeps_original_open_and_quiet(line, unrelated):
    sup, hub, _ = line
    found = planner.proposals({"tasks": [piece("Other work")]}, sup.cfg, [], 4) if unrelated else []
    for _ in range(2):
        sup.mem.plan_rewrites = (7,)
        sup.mem.plan = sup.pool.submit(lambda: (found, ""))
        sup.mem.plan.result(timeout=10)
        sup._file_plan()
        assert sup.mem.plan_rewrites == ()
    assert hub.said("gh", "issue", "close", "7") == []
    assert hub.said("gh", "issue", "comment", "7") == []


def test_planning_turn_with_failed_replacement_creation_keeps_original_open(line, monkeypatch):
    sup, hub, _ = line
    found = planner.proposals(
        {"tasks": [{**piece("Split the decision"), "replaces": 7}]}, sup.cfg, [], 4
    )
    monkeypatch.setattr(sup.gh, "create_issue", lambda *_args: Result(1, "", "unavailable"))
    sup.mem.plan_rewrites = (7,)
    sup.mem.plan = sup.pool.submit(lambda: (found, ""))
    sup.mem.plan.result(timeout=10)
    sup._file_plan()
    assert hub.said("gh", "issue", "close", "7") == []
    assert hub.said("gh", "issue", "comment", "7") == []
    assert sup.mem.plan_rewrites == ()


def test_planning_turn_that_failed_closes_nothing_and_an_empty_one_waits(line):
    sup, hub, _ = line
    sup.mem.plan_rewrites, sup.mem.last_plan = (7,), 123.0
    sup.mem.plan = sup.pool.submit(lambda: ([], "endpoint down"))
    sup.mem.plan.result(timeout=10)
    sup._file_plan()
    assert hub.said("gh", "issue", "close", "7") == []
    sup.mem.plan_rewrites, sup.mem.last_plan = (), 123.0
    sup.mem.plan = sup.pool.submit(lambda: ([], ""))
    sup.mem.plan.result(timeout=10)
    sup._file_plan()
    assert sup.mem.last_plan == 123.0


def _fail(sup, number: int) -> None:
    sup._count(pipeline.Outcome(pipeline.FAILED, "review_rejected", ""), number)


def test_two_bad_tasks_do_not_pause_a_working_line_but_many_do(line):
    sup, _hub, _ = line
    limits = dataclasses.replace(sup.cfg.limits, breaker_failures=5, breaker_tasks=3)
    sup.cfg = dataclasses.replace(sup.cfg, limits=limits)
    for number in (1254, 1261, 1254, 1261, 1254, 1261):
        _fail(sup, number)
    assert sup.paused() == "", "six failures of two tasks: the tasks are bad, not the line"
    _fail(sup, 7)
    assert "breaker" in sup.paused(), "a third task fails too: now it is the line"


def test_one_bad_task_does_not_pause_a_working_line(line):
    sup, _hub, _ = line
    _fail(sup, 9)
    _fail(sup, 9)
    assert sup.paused() == ""


def test_an_attempt_failing_during_a_breaker_pause_does_not_trip_it_again(line, monkeypatch):
    sup, _hub, _ = line
    calls = []
    stuck = sup.stuck

    def watched(why, detail=""):
        calls.append((why, detail))
        stuck(why, detail)

    monkeypatch.setattr(sup, "stuck", watched)
    task = tasks.from_issue(issue(4, tasks.READY), "parent")
    assert sup.start(task)
    for number in (1, 2):
        _fail(sup, number)
    assert sup.mem.trips == 1 and len(calls) == 1
    pause = sup.cfg.pause_file
    before = pause.read_text()
    events = health.events(sup.cfg, 10)

    settle(sup)

    assert sup.mem.trips == 1
    assert len(calls) == 1
    assert pause.read_text() == before
    assert health.events(sup.cfg, 10) == events


def test_one_task_failing_long_enough_still_trips_the_breaker(line):
    sup, _hub, _ = line
    limits = dataclasses.replace(sup.cfg.limits, breaker_failures=5, breaker_tasks=3)
    sup.cfg = dataclasses.replace(sup.cfg, limits=limits)
    for _ in range(14):
        _fail(sup, 9)
    assert sup.paused() == ""
    _fail(sup, 9)
    assert "breaker" in sup.paused()


# ── a proposed check is run on the unchanged base before the task is filed


class Trial:
    """A runner that answers each check from a table of exit codes."""

    def __init__(self, codes: dict[str, int]) -> None:
        self.codes, self.ran = codes, []

    def run(self, argv, **_kwargs):
        if argv[0] == "git":
            return Result(0)
        command = argv[-1]
        self.ran.append(command)
        code = next((c for word, c in self.codes.items() if word in command), 0)
        return Result(code, "", f"said by {command[:20]}")


def _tried(tmp_path, codes: dict[str, int], *items: dict) -> tuple[list[dict], dict, Trial]:
    cfg = make_config(tmp_path)
    found = planner.proposals({"tasks": list(items)}, cfg, [], 9)
    runner = Trial(codes)
    return *planner.tried(runner, planner.home_repo(cfg), tmp_path, found), runner


def test_task_whose_check_cannot_start_or_end_is_not_filed(tmp_path):
    items = [
        {**piece("No runner"), "validate": "bun test x"},
        {**piece("Never ends"), "validate": "slow x"},
        {**piece("Fine"), "validate": "pytest x", "passes_because": "it fails now"},
    ]
    kept, dropped, _ = _tried(tmp_path, {"bun": 127, "slow": 124, "pytest": 1}, *items)
    assert [item["title"] for item in kept] == ["Fine"]
    assert "cannot start" in dropped["No runner"] and "did not end" in dropped["Never ends"]
    assert "exit code 1" in kept[0]["base"] and "said by" in kept[0]["base"]
    assert "no check can fail first" not in planner.issue_body(kept[0], "m")
    assert kept[0]["base"] in planner.issue_body(kept[0], "m")


def test_pieces_after_a_dropped_task_are_dropped_with_it(tmp_path):
    first = {**piece("Add the parser"), "validate": "bun test x"}
    second = {**piece("Use the parser", after=["Add the parser"]), "validate": "pytest y"}
    beside = {**piece("Beside them"), "validate": "pytest z"}
    kept, dropped, _ = _tried(tmp_path, {"bun": 126, "pytest": 1}, first, second, beside)
    assert [item["title"] for item in kept] == ["Beside them"]
    assert "comes after a task that was not filed" in dropped["Use the parser"]


def test_check_that_passes_before_the_work_needs_a_stated_reason(tmp_path):
    item = {**piece("Split it"), "validate": "pytest z"}
    kept, dropped, runner = _tried(tmp_path, {}, item)
    assert kept == [] and "passes before any change" in dropped["Split it"]
    assert any("git clean" in command for command in runner.ran), "each check starts clean"
    assert _tried(tmp_path, {}, {**item, "passes_because": None})[0] == [], "null is no reason"
    kept, dropped, _ = _tried(tmp_path, {}, {**item, "passes_because": "It only moves code."})
    assert dropped == {} and "passes before any change" in kept[0]["base"]
    assert "It only moves code." in planner.issue_body(kept[0], "m")


def test_next_planning_turn_is_told_what_was_not_filed_and_why(tmp_path):
    cfg = make_config(tmp_path)
    repo = planner.home_repo(cfg)
    assert planner.last_refused(cfg) == {}
    found = planner.proposals({"tasks": [piece("Split it")]}, cfg, [], 9)
    assert planner._tried_and_noted(cfg, Trial({}), repo, tmp_path, found) == []
    said = agents.plan_text(cfg, [], 4, refused=planner.last_refused(cfg))
    assert "- Split it: its check passes before any change" in said
    planner._tried_and_noted(cfg, Trial({"true": 1}), repo, tmp_path, found)
    assert planner.last_refused(cfg) == {}, "said once"
    assert "Not filed from the last plan" not in agents.plan_text(cfg, [], 4).split("# ")[-1]


def test_tree_that_cannot_be_prepared_tries_nothing(tmp_path):
    cfg = make_config(tmp_path)
    repo = dataclasses.replace(planner.home_repo(cfg), prepare="prepare-it")
    found = planner.proposals({"tasks": [piece("Fine")]}, cfg, [], 9)
    runner = Trial({"prepare-it": 1})
    assert planner.tried(runner, repo, tmp_path, found) == (found, {})
    assert len(runner.ran) == 1


def test_trial_runs_on_fresh_base(lab):
    cfg, runner, _remote = lab
    repo = planner.home_repo(cfg)
    git = Git(runner)
    tree = cfg.state_dir / "plan-tree"
    assert git.worktree_add(runner.repo, tree, "autodev/test-plan", "origin/main").ok

    (runner.repo / "fresh.txt").write_text("landed after planning\n")
    _git(runner.repo, "add", "fresh.txt")
    _git(runner.repo, "commit", "-q", "-m", "land during planning")
    _git(runner.repo, "push", "-q", "origin", "HEAD:main")
    assert not (tree / "fresh.txt").exists()

    item = piece("Check the new base", scope=["fresh.txt"], validate="test -f fresh.txt")
    found = planner.proposals({"tasks": [item]}, cfg, [], 1)
    kept, dropped = planner.tried(runner, repo, tree, found)

    assert kept == []
    assert dropped == {
        "Check the new base": "its check passes before any change, and `passes_because` does not say why"
    }
    assert (tree / "fresh.txt").read_text() == "landed after planning\n"
    assert ["git", "fetch", "-q", "origin", "main"] in runner.calls
    assert ["git", "checkout", "-q", "--detach", "FETCH_HEAD"] in runner.calls


def test_trial_refuses_check_with_shell_syntax_error(tmp_path):
    (tmp_path / "docs/user-manual").mkdir(parents=True)
    (tmp_path / "docs/user-manual/appendix-a-troubleshooting.md").write_text(
        "| Mini-RiVault | `r4 endpoint logs <id>` |\n"
        "| vLLM | Inside Mini-RiVault container |\n"
        "| LiteLLM | Inside Mini-RiVault container |\n",
        encoding="utf-8",
    )
    check = (
        'python3 -B -c "from pathlib import Path; '
        "text = Path('docs/user-manual/appendix-a-troubleshooting.md').read_text(); "
        "assert '| mini-RiVault | `r4 endpoint logs <id>` |' in text; "
        "assert text.count('mini-RiVault') == 3\""
    )
    cfg = make_config(tmp_path)
    found = planner.proposals(
        {
            "tasks": [
                piece(
                    "Use canonical spelling",
                    scope=["docs/user-manual/appendix-a-troubleshooting.md"],
                    validate=check,
                ),
                piece("Keep an ordinary failure", validate="python3 -B -c 'assert False'"),
            ]
        },
        cfg,
        [],
        2,
    )

    kept, dropped = planner.tried(Runner(), planner.home_repo(cfg), tmp_path, found)

    assert [item["title"] for item in kept] == ["Keep an ordinary failure"]
    assert dropped["Use canonical spelling"].startswith(
        "its check has a shell error: bash: command substitution: line 1: syntax error"
    )


def test_trial_notes_lint_findings_in_scope(tmp_path):
    (tmp_path / "dirty.py").write_text("import os\n", encoding="utf-8")
    (tmp_path / "clean.py").write_text('"""A clean module."""\n', encoding="utf-8")
    cfg = make_config(tmp_path)
    found = planner.proposals(
        {
            "tasks": [
                {
                    **piece(
                        "Dirty scope",
                        scope=["dirty.py"],
                        validate="true",
                        passes_because="The check is a no-op.",
                    )
                },
                {
                    **piece(
                        "Clean scope",
                        scope=["clean.py"],
                        validate="true",
                        passes_because="The check is a no-op.",
                    )
                },
            ]
        },
        cfg,
        [],
        2,
    )

    kept, dropped = planner.tried(Runner(), planner.home_repo(cfg), tmp_path, found)

    assert dropped == {}
    heading = "## Lint findings in scope (fix them in this task: the gate lints every touched file)"
    dirty = planner.issue_body(kept[0], "m")
    clean = planner.issue_body(kept[1], "m")
    assert heading in dirty
    assert "F401" in dirty and "`os` imported but unused" in dirty
    assert heading not in clean


def test_reviewer_naming_a_contradiction_stops_the_task_at_once():
    said = _ended("review_rejected")
    assert tasks.unwinnable(said) == ""
    said[-1]["body"] += f"\n- {tasks.CONTRADICTION} the check rewrites a field the text forbids."
    assert "forbids what its check needs" in tasks.unwinnable(said)


def test_reviewer_is_told_what_a_check_needs_is_in_scope():
    text = agents.prompt("reviewer")
    assert tasks.CONTRADICTION in text and "do not reject it" in text


# ── the labels the line moves tasks with exist


class Strict(Hub):
    """Like GitHub: an edit that names a label it does not have is refused."""

    def __init__(self, names) -> None:
        super().__init__()
        self.names = set(names)

    def run(self, argv, **kwargs):
        argv = list(argv)
        if argv[1:3] == ["label", "list"]:
            return Result(0, json.dumps([{"name": name} for name in sorted(self.names)]))
        if argv[1:3] == ["label", "create"]:
            self.names.add(argv[3])
        if argv[1:3] == ["issue", "edit"]:
            named = {argv[i + 1] for i, word in enumerate(argv) if word.endswith("-label")}
            if named - self.names:
                return Result(1, "", f"not found: {sorted(named - self.names)}")
        return super().run(argv, **kwargs)


def test_missing_label_is_created_at_start_so_that_tasks_move(tmp_path, caplog):
    hub = Strict(set(tasks.ALL_LABELS) - {tasks.REWRITE})
    sup = Supervisor(make_config(tmp_path), hub)
    with caplog.at_level("WARNING", logger="autodev"):
        sup._move(1, tasks.IN_PR)
    assert "not moved" in caplog.text, "a refused move is said"
    caplog.clear()
    sup.ensure_labels()
    assert [call[3] for call in hub.said("gh", "label", "create")] == [tasks.REWRITE]
    sup._move(1, tasks.IN_PR)
    assert caplog.text == "" and hub.said("gh", "issue", "edit", "1")


def test_labels_are_made_before_the_loop_touches_a_task(line, monkeypatch):
    sup, _hub, _ = line
    order = []
    monkeypatch.setattr(sup, "ensure_labels", lambda: order.append("labels"))
    monkeypatch.setattr(sup, "reclaim", lambda: order.append("reclaim"))
    for name in ("fit", "land", "review", "clean"):
        monkeypatch.setattr(sup, name, lambda: None)
    monkeypatch.setattr(sup, "ops_updated", lambda: True)
    sup.run_forever()
    assert order == ["labels", "reclaim"]


# ── a red pull request whose base is red, or whose red says nothing


def _red(hub, **more) -> None:
    hub.issues = [issue(1, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="FAILURE", **more)]
    hub.runs = [{"databaseId": 77, "conclusion": "failure", "workflowName": "CI"}]


def _base_run(conclusion: str = "failure", name: str = "CI", **more) -> dict:
    run = {"databaseId": 90, "conclusion": conclusion, "workflowName": name, "attempt": 1}
    return {**run, "status": "completed", "url": "https://github.com/o/p/actions/runs/90", **more}


def test_red_pull_request_waits_for_a_red_base_then_takes_the_repaired_one(line):
    sup, hub, started = line
    _red(hub, headRefOid="abc")
    hub.base_runs = [_base_run(name="Website"), _base_run("cancelled"), _base_run()]
    sup.tick()
    sup.tick()
    assert started == [] and not hub.said("gh", "run", "rerun", "77")
    assert not hub.said("gh", "pr", "update-branch")
    hub.base_runs[2]["conclusion"], hub.behind = "success", True
    sup.tick()
    assert len(hub.said("gh", "pr", "update-branch", "11")) == 1 and started == []


def test_red_base_is_run_again_once_then_its_repair_is_filed_once(line):
    sup, hub, _ = line
    _red(hub)
    hub.base_runs = [_base_run()]
    sup.tick()
    assert len(hub.said("gh", "run", "rerun", "90")) == 1
    assert not hub.said("gh", "issue", "create"), "a failure by chance needs no one"
    hub.base_runs[0] |= {"status": "in_progress", "conclusion": "", "attempt": 2}
    sup.tick()
    assert not hub.said("gh", "issue", "create") and not hub.said("gh", "pr", "update-branch")
    hub.base_runs[0] |= {"status": "completed", "conclusion": "failure"}
    sup.tick()
    sup.tick()
    filed = hub.said("gh", "issue", "create")
    assert len(filed) == 1 and repair.title("main", "CI") in filed[0]
    assert tasks.PRIORITY in filed[0] and tasks.READY in filed[0]


def _watching(sup, *workflows: str) -> None:
    parent = dataclasses.replace(sup.cfg.repos["parent"], watch_workflows=workflows)
    sup.cfg = dataclasses.replace(sup.cfg, repos={**sup.cfg.repos, "parent": parent})


def test_line_watches_its_base_without_a_red_pull_request(line):
    sup, hub, _ = line
    _watching(sup, "CI")
    hub.base_runs = [_base_run()]
    sup.tick()
    assert len(hub.said("gh", "run", "rerun", "90")) == 1, "found with no pull request open"
    sup.tick()
    assert len(hub.said("gh", "run", "rerun", "90")) == 1, "looked at once per interval"


def test_unwatched_base_is_left_to_the_red_pull_requests(line):
    sup, hub, _ = line
    _watching(sup, "Website")
    hub.base_runs = [_base_run()]
    sup.tick()
    assert not hub.said("gh", "run", "rerun") and not hub.said("gh", "issue", "create")


def test_base_run_cancelled_by_its_own_failed_job_is_red(line):
    sup, hub, _ = line
    _watching(sup, "CI")
    hub.base_runs = [_base_run("cancelled")]
    hub.jobs[90] = [{"name": "Test r4", "steps": [{"name": "Run tests", "conclusion": "failure"}]}]
    sup.tick()
    assert len(hub.said("gh", "run", "rerun", "90")) == 1


def test_base_run_cancelled_without_a_failed_step_says_nothing(line):
    sup, hub, _ = line
    _watching(sup, "CI")
    hub.base_runs = [_base_run("cancelled")]
    hub.jobs[90] = [
        {"name": "Test r4", "steps": [{"name": "Run tests", "conclusion": "cancelled"}]}
    ]
    sup.tick()
    assert not hub.said("gh", "run", "rerun") and not hub.said("gh", "issue", "create")


def test_base_red_on_two_runs_is_repaired_without_running_it_again(line):
    sup, hub, _ = line
    _watching(sup, "CI")
    older = _base_run(databaseId=89, url="https://github.com/o/p/actions/runs/89")
    hub.base_runs = [_base_run(), older]
    sup.tick()
    assert not hub.said("gh", "run", "rerun"), "a failure that repeats is not chance"
    filed = hub.said("gh", "issue", "create")
    assert len(filed) == 1 and repair.title("main", "CI") in filed[0]
    assert tasks.PRIORITY in filed[0]


def test_watch_workflows_must_name_workflows(tmp_path):
    ok = make_config(tmp_path)
    assert ok.repos["parent"].watch_workflows == ()
    table = {
        "checkout": str(tmp_path / "c"),
        "state_dir": str(tmp_path / "s"),
        "queue": "owner/parent",
        "source": "site",
        "trusted_authors": [ME],
        "repos": {"parent": {"slug": "owner/parent", "watch_workflows": ["AI Platform CI"]}},
    }
    assert config.from_dict(table).repos["parent"].watch_workflows == ("AI Platform CI",)
    table["repos"]["parent"]["watch_workflows"] = "AI Platform CI"
    with pytest.raises(config.ConfigError, match="watch_workflows"):
        config.from_dict(table)


def test_repair_is_not_filed_twice_for_the_next_red_run(line):
    sup, hub, _ = line
    _red(hub)
    hub.issues = [issue(1, tasks.IN_PR), issue(2, tasks.BLOCKED)]
    hub.issues[1]["title"] = repair.title("main", "CI")
    hub.base_runs = [_base_run()]
    for _ in range(3):
        sup.tick()
    assert not hub.said("gh", "issue", "create")


def _repair_issue(hub, *labels) -> None:
    hub.issues = [issue(2, *labels)]
    hub.issues[0]["title"] = repair.title("main", "CI")


def test_repair_starts_although_the_waiting_pull_requests_fill_the_line(line):
    sup, hub, started = line
    _repair_issue(hub, tasks.READY)
    hub.base_runs = [_base_run()]
    hub.prs["owner/parent"] = [pull(n, f"wave/autodev-{n}-a1-x") for n in range(20, 24)]
    assert len(hub.prs["owner/parent"]) > sup.cfg.limits.max_open_prs
    sup.tick()
    assert [job.task.number for job in started] == [2]


def test_repair_nobody_needs_any_more_is_closed_unstarted(line):
    sup, hub, started = line
    _repair_issue(hub, tasks.READY)
    hub.base_runs = [_base_run("success")]
    sup.tick()
    assert started == [] and hub.said("gh", "issue", "close", "2")


def test_red_repair_is_fixed_and_does_not_wait_for_the_base_it_repairs(line):
    sup, hub, started = line
    _red(hub)
    _repair_issue(hub, tasks.IN_PR)
    hub.prs["owner/parent"][0]["headRefName"] = "wave/autodev-2-a1-x"
    hub.base_runs = [_base_run()]
    sup.tick()
    settle(sup)
    assert [job.fix for job in started] == [True]


def test_job_that_never_started_is_reported_with_githubs_reason():
    class Refused(Runner):
        def run(self, argv, **_kwargs):
            where = " ".join(argv)
            if "annotations" in where:
                return Result(0, json.dumps([{"message": "The job was not started because ..."}]))
            jobs = [
                {"id": 1, "name": "CI Success", "conclusion": "failure", "steps": []},
                {"id": 2, "name": "Test 3.10", "conclusion": "failure", "steps": []},
            ]
            return Result(0, json.dumps(jobs) if "/jobs" in where else "")

    said = github.GitHub(Refused()).run_errors("o/p", 7)
    assert "Test 3.10: never started" in said and "was not started because" in said
    assert "CI Success" not in said


def test_failed_step_is_named_when_github_kept_no_log_of_the_job():
    class NoLog(Runner):
        def run(self, argv, **_kwargs):
            steps = [
                {"name": "Set up", "conclusion": "success"},
                {"name": "Docs validators", "conclusion": "failure"},
            ]
            jobs = [{"id": 1, "name": "Lint", "conclusion": "cancelled", "steps": steps}]
            return Result(0, json.dumps(jobs) if "/jobs" in " ".join(argv) else "")

    assert github.GitHub(NoLog()).run_errors("o/p", 7) == '== Lint: failed at "Docs validators"'


def test_repair_task_is_accepted_and_forbids_loosening(tmp_path):
    text = repair.body("parent", "main", "AI CI", "https://x", "")
    task = tasks.from_issue({**issue(3, tasks.READY), "body": text}, "parent")
    assert tasks.refusal(task, make_config(tmp_path)) == "" and task.repo == "parent"
    assert "loosened" in text and "no error line was found" in text
    assert repair.workflow_of(repair.title("main", "AI CI")) == "AI CI"
    assert repair.workflow_of("Repair the parser") == ""


def test_day_is_counted_without_asking_for_every_detail(line):
    sup, hub, _ = line
    sup.tick()
    asked = [call for call in hub.said("gh", "pr", "list") if "all" in call]
    assert asked and not [call for call in asked if "statusCheckRollup" in " ".join(call)]


def test_failed_read_says_what_github_answered(caplog):
    class Timeout(Runner):
        def run(self, _argv, **_kwargs):
            return Result(1, "", "HTTP 504: 504 Gateway Timeout")

    assert GitHub(Timeout()).prs("o/p") is None
    assert "504 Gateway Timeout" in caplog.text


@pytest.mark.parametrize("paused", [False, True])
def test_red_pull_request_takes_the_repaired_base_while_the_line_waits_to_restart(line, paused):
    sup, hub, started = line
    _red(hub)
    hub.base_runs, hub.behind = [_base_run("success")], True
    sup.mem.stale = True
    if paused:
        sup.cfg.pause_file.write_text(json.dumps({"reason": "by hand"}))
    sup.tick()
    assert len(hub.said("gh", "pr", "update-branch", "11")) == (0 if paused else 1)
    assert started == [], "a fix attempt would hold up the restart"


def test_runs_are_asked_by_commit_since_the_list_leaves_out_days(line):
    sup, hub, _ = line
    _red(hub)
    merged = _base_run("success", headBranch="wave/autodev-9-a1-x")
    hub.base_runs = [merged, _base_run()]
    assert sup.gh.fails_on_base("owner/parent", "wave/autodev-1-a1-x", "main")
    assert not hub.said("gh", "run", "list")
    assert any("commits?sha=wave%2Fautodev-1-a1-x&" in call[2] for call in hub.said("gh", "api"))


def test_another_workflow_red_on_the_base_is_no_reason_to_wait(line):
    sup, hub, started = line
    _red(hub, headRefOid="abc")
    hub.base_runs = [
        {"conclusion": "failure", "workflowName": "Website"},
        {"conclusion": "success", "workflowName": "CI"},
    ]
    sup.tick()
    assert hub.said("gh", "run", "rerun", "77")
    sup.tick()
    settle(sup)
    assert [job.fix for job in started] == [True]


def test_published_task_is_not_written_again_when_its_fixes_change_nothing(line):
    sup, hub, started = line
    _red(hub)
    hub.runs = []
    hub.comments = _ended("published", "no_change", "no_change")
    sup.tick()
    edits = hub.said("gh", "issue", "edit", "1")
    added = [call[call.index("--add-label") + 1] for call in edits]
    assert not started and added == [tasks.BLOCKED]


def test_rate_limited_preview_is_not_a_red_check_but_a_failed_one_is():
    passed = {"conclusion": "SUCCESS"}
    limited = {"state": "FAILURE", "targetUrl": "https://v.example/x?upgradeToPro=build-rate-limit"}
    failed = {"state": "FAILURE", "targetUrl": "https://v.example/x/build1"}
    assert policy.checks_state([passed, limited]) == "green"
    assert policy.checks_state([passed, failed]) == "red"
    assert policy.checks_state([limited]) == "none", "alone it passes nothing"


# ── no pull request is left over


def test_ready_task_with_an_open_pull_request_never_gets_a_second_one(line):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.READY)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks="PENDING")]
    sup.tick()
    assert started == []
    added = [call[call.index("--add-label") + 1] for call in hub.said("gh", "issue", "edit", "1")]
    assert added == [tasks.IN_PR]


@pytest.mark.parametrize(("checks", "moved"), [("SUCCESS", True), ("PENDING", False)])
def test_blocked_task_whose_pull_request_passes_goes_on(line, checks, moved):
    sup, hub, started = line
    hub.issues = [issue(1, tasks.BLOCKED)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x", checks=checks)]
    sup.tick()
    assert bool(hub.said("gh", "issue", "edit", "1")) is moved
    assert started == [] and not hub.said("gh", "pr", "merge"), "merged by the next look, as usual"


def test_blocked_task_with_a_red_pull_request_is_refreshed_but_gets_no_worker(line):
    sup, hub, started = line
    _red(hub)
    hub.issues, hub.behind = [issue(1, tasks.BLOCKED)], True
    for _ in range(4):
        sup.tick()
    assert len(hub.said("gh", "pr", "update-branch", "11")) == 1
    assert started == [] and not hub.said("gh", "issue", "edit", "1")


def _published(number: int) -> dict:
    url = f"https://github.com/owner/parent/pull/{number}"
    return _said(f"{tasks.RESULT_MARK} n=1 outcome=published -->\nAttempt: {url}")


def test_second_version_of_merged_work_is_closed_and_only_that(line):
    sup, hub, _ = line
    hub.prs["owner/parent"] = [pull(12, "wave/autodev-1-a2-x")]
    hub.comments = [_published(11), _published(12)]
    sup.tick()
    assert not hub.said("gh", "pr", "close"), "nothing of the task was merged: a person decides"
    hub.views["https://github.com/owner/parent/pull/11"] = {"mergedAt": "2026-12-16T08:00:00Z"}
    sup.tick()
    assert not hub.said("gh", "pr", "close"), "not asked again at every tick"
    sup.mem.looked.clear()
    sup.tick()
    assert len(hub.said("gh", "pr", "close", "12")) == 1
    assert not hub.said("gh", "pr", "merge")


# ── the line's health (ADR-132) ─────────────────────────────────────────────


def _facts(**over) -> health.Facts:
    base = {"day": [], "published": 0, "open_prs": 0, "max_open_prs": 28, "ready": 0}
    return health.Facts(**{**base, "running": 0, "max_parallel": 14, "now": 10_000.0, **over})


def _ev(kind: str, at: float = 9_000.0, **data) -> dict:
    return {"at": at, "kind": kind, **data}


def test_each_health_rule_names_its_symptom_and_a_quiet_line_has_none():
    reds = [_ev("train_end", train=n, why="red; tested in halves") for n in (1, 2, 3)]
    loud = _facts(
        day=[*reds, _ev("breaker", why="x"), _ev("breaker", why="y"), *[_ev("start")] * 12],
        published=9,
        open_prs=28,
        ready=5,
        running=2,
        failed_units=("r4-watchdog-ci-backyard.service",),
        host=("Swap is 93% full.",),
    )
    keys = [
        "red-trains",
        "landing-behind",
        "open-pr-cap",
        "breaker",
        "restarts",
        "host-units",
        "host",
    ]
    assert list(health.symptoms(loud)) == keys
    green = [*reds[:2], _ev("train_end", train=4, why="green; 4 of 4 merged")]
    assert health.symptoms(_facts(day=green, published=3, open_prs=10, ready=5)) == {}


def test_a_task_blocked_for_a_day_is_a_symptom_that_names_who_it_waits_for():
    # 2026-12-20: two tasks to be written again had waited since the day
    # before; nothing said so until a person looked.
    day_ago = 10_000.0 - health.BLOCKED_SEC
    facts = _facts(blocked=((7, day_ago, True), (8, day_ago, False), (9, 9_000.0, True)))
    said = health.symptoms(facts)["blocked"]
    assert ("#7 (to be written again), #8." in said, "#9" in said) == (True, False)
    assert "blocked" not in health.symptoms(_facts(blocked=((9, 9_000.0, True),)))


def test_the_line_keeps_since_when_each_task_is_blocked_across_restarts(tmp_path):
    cfg = make_config(tmp_path)
    assert health.blocked_since(cfg, {5: True}, now=100.0) == ((5, 100.0, True),)
    both = health.blocked_since(cfg, {5: True, 6: False}, now=200.0)
    assert both == ((5, 100.0, True), (6, 200.0, False))
    assert health.blocked_since(cfg, {6: False}, now=300.0) == ((6, 200.0, False),)
    assert health.blocked_since(cfg, {5: True}, now=400.0) == ((5, 400.0, True),)


def test_the_health_check_reports_a_task_blocked_since_yesterday(line, monkeypatch):
    sup, hub, _ = line
    monkeypatch.setattr(retro, "host_findings", lambda _cfg: [])
    hub.issues = [issue(5, tasks.BLOCKED, tasks.REWRITE)]
    health.blocked_since(sup.cfg, {5: True}, now=time.time() - health.BLOCKED_SEC - 60)
    _check(sup)
    _check(sup)
    created = hub.said("gh", "issue", "create")
    assert len(created) == 1 and "#5 (to be written again)" in "\n".join(hub.texts)


def test_failed_units_are_read_from_systemd_and_none_without_it():
    out = "r4-watchdog-ci-backyard.service loaded failed failed r4-watchdog\n"
    assert health.failed_units(lambda _argv: Result(0, out)) == ("r4-watchdog-ci-backyard.service",)
    assert health.failed_units(lambda _argv: Result(127, "", "no systemctl")) == ()


def _health_line(line, monkeypatch):
    sup, hub, _ = line
    monkeypatch.setattr(retro, "host_findings", lambda _cfg: [])
    for number in (1, 2, 3):
        health.note(sup.cfg, "train_end", train=number, why="red; tested in halves")
    return sup, hub


def _check(sup) -> None:
    sup.mem.last_health = 0.0
    sup.health()


def test_a_symptom_is_reported_at_its_second_check_and_the_issue_closed_when_gone(
    line, monkeypatch
):
    # 2026-12-20: red trains, a breaker pause and a failed host service were
    # found by a person reading GitHub and the journal.
    sup, hub = _health_line(line, monkeypatch)
    _check(sup)
    assert not hub.said("gh", "issue", "create"), "one sighting is not yet a symptom"
    _check(sup)
    created = hub.said("gh", "issue", "create")
    assert len(created) == 1 and health.LABEL in created[0] and tasks.LABEL not in created[0]
    hub.health = [{"number": 90, "body": "red-trains"}]
    _check(sup)
    assert not hub.said("gh", "issue", "comment", "90"), "the same text is not posted again"
    health.note(sup.cfg, "train_end", train=4, why="green; 4 of 4 merged")
    _check(sup)
    assert hub.said("gh", "issue", "close", "90")


def test_the_line_records_train_endings_merges_and_breaker_pauses(line):
    sup, hub = _train_line(line)
    sup.tick()
    _green(hub)
    sup.tick()
    sup.stuck("anything")
    kinds = [(e["kind"], e.get("pr")) for e in health.events(sup.cfg, 1)]
    assert kinds == [("merged", 11), ("merged", 12), ("train_end", None), ("breaker", None)]


_REPAIR = {
    "title": "Clear the train suspects when a member is red alone",
    "repo": "parent",
    "validate": "pytest tests/test_autodev.py::test_x",
    "body": "## Goal\n\nFix it.",
    "replaces": "",
    "passes_because": "",
    "after": "",
}


def _diagnosing(sup, monkeypatch, *answers):
    """Scripted diagnosing turns: each call returns the next answer."""
    asked, left = [], list(answers)

    def diagnose(_cfg, _git, _seats, symptom, _queued, _held, _runner):
        asked.append(symptom)
        return left.pop(0)

    monkeypatch.setattr(planner, "diagnose", diagnose)
    monkeypatch.setattr(health, "DIAGNOSE_AFTER_SEC", 0)
    return asked


def _wait_for_the_doctor(sup) -> None:
    if sup.mem.doctor is not None:
        sup.mem.doctor.result(timeout=10)


def _repair_number(hub) -> int:
    """The number the repair task was filed under; it went first."""
    creates = hub.said("gh", "issue", "create")
    made = [i for i, call in enumerate(creates) if _REPAIR["title"] in call]
    assert len(made) == 1 and tasks.PRIORITY in creates[made[0]], "the repair goes first"
    return 501 + made[0]  # the fake numbers each create after counting it


def test_a_lasting_symptom_is_diagnosed_once_a_day_and_its_repair_filed_first(line, monkeypatch):
    sup, hub = _health_line(line, monkeypatch)
    cause = {
        "cause": "A green first member ended solo mode.",
        "remedy": "code",
        "evidence": ["j:1"],
    }
    asked = _diagnosing(sup, monkeypatch, (cause, [_REPAIR], ""))
    _check(sup)
    _check(sup)
    hub.health = [{"number": 90, "body": "red-trains"}]
    _wait_for_the_doctor(sup)
    _check(sup)
    assert [key for key, _, _ in asked] == ["red-trains"]
    assert "Events of the last day" in asked[0][2]
    number = _repair_number(hub)
    report = next(text for text in hub.texts if "Diagnosis of `red-trains`" in text)
    assert hub.said("gh", "issue", "comment", "90") and f"#{number}" in report
    _check(sup)
    _wait_for_the_doctor(sup)
    assert len(asked) == 1, "one diagnosis a day per symptom"


def test_a_diagnosis_that_did_not_run_is_tried_at_the_next_check(line, monkeypatch):
    sup, hub = _health_line(line, monkeypatch)
    asked = _diagnosing(sup, monkeypatch, ({}, [], "fetch failed"), ({}, [], "fetch failed"))
    for _ in range(3):
        _check(sup)
        _wait_for_the_doctor(sup)
    assert len(asked) == 2


def test_a_host_remedy_is_the_maintainers_command_and_files_no_task():
    host = {"cause": "The watchdog reads a repository without issues.", "remedy": "host"}
    text = health.report("host-units", {**host, "command": "systemctl --user restart x"}, [])
    assert "```\nsystemctl --user restart x\n```" in text and "never runs it" in text
    assert "no usable cause" in health.report("breaker", {"remedy": "maybe"}, [])
    assert "#7, #8" in health.report("red-trains", {"cause": "c", "remedy": "code"}, [7, 8])


def test_a_symptom_that_stays_after_its_diagnosis_is_given_the_earlier_cause(tmp_path):
    cfg = make_config(tmp_path)
    health.diagnosed(cfg, "breaker", "Retried tasks count for the breaker.")
    assert "Retried tasks count for the breaker." in health.evidence(cfg, "breaker", "")
    assert health.due(cfg, {"breaker": "x"}) == "", "not again within a day"


def test_the_diagnosing_turn_files_tasks_only_for_a_code_remedy(tmp_path, monkeypatch):
    cfg = make_config(tmp_path)
    repo = cfg.repos["parent"]
    task = {**_REPAIR, "scope": ["tools/autodev/supervisor.py"], "goal": "Fix it."}
    seen = []

    def turn(_cfg, _git, _seats, prefix, text, then):
        seen.append((prefix, text))
        return then({"diagnosis": plan, "tasks": [task]}, repo, tmp_path), ""

    monkeypatch.setattr(planner, "_turn", turn)
    for plan, count in (
        ({"cause": "c", "remedy": "code"}, 1),
        ({"cause": "c", "remedy": "host"}, 0),
    ):
        diagnosis, items, why = planner.diagnose(cfg, None, None, ("breaker", "b", "ev"), [])
        assert (diagnosis["remedy"], len(items), why) == (plan["remedy"], count, "")
    assert seen[0][0] == "ad-doctor-" and "`breaker`: b" in seen[0][1] and "ev" in seen[0][1]


# ── the merge train (ADR-130) ──────────────────────────────────────────────


def _train_line(line, size=4):
    sup, hub, started = line
    parent = dataclasses.replace(sup.cfg.repos["parent"], train_size=size)
    sup.cfg = dataclasses.replace(sup.cfg, repos={**sup.cfg.repos, "parent": parent})
    hub.live = True
    hub.issues = [issue(1, tasks.IN_PR), issue(2, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x"), pull(12, "wave/autodev-2-a1-y")]
    sup._train_tree = lambda _repo, members, _base, _branch: [
        (int(pr["number"]), str(pr["headRefOid"])) for pr in members
    ]
    return sup, hub


def _the_train(hub) -> dict:
    found = [pr for pr in hub.prs["owner/parent"] if pr["headRefName"].startswith(train.BRANCH)]
    assert len(found) == 1, found
    return found[0]


def _members(hub) -> tuple:
    run = train.parse(_the_train(hub), "pending")
    return run.members if run else ()


def _pins(hub) -> list[str]:
    return [call[call.index("--match-head-commit") + 1] for call in hub.said("gh", "pr", "merge")]


def _trains_open(hub) -> list[dict]:
    return [pr for pr in hub.prs["owner/parent"] if pr["headRefName"].startswith(train.BRANCH)]


def test_train_merges_its_members_only_after_they_pass_together(line):
    sup, hub = _train_line(line)
    sup.tick()
    assert not hub.merged, "nothing merges before the train passes"
    made = hub.said("gh", "pr", "create")[0]
    assert "--draft" in made
    assert made[made.index("--head") + 1].startswith(train.BRANCH)
    assert made[made.index("--title") + 1] == "autodev train (test only, do not merge): #11 #12"
    assert _members(hub) == ((11, "sha11"), (12, "sha12"))
    _the_train(hub)["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "SUCCESS"}]
    sup.tick()
    assert hub.merged == ["11", "12"]
    assert _pins(hub) == ["sha11", "sha12"], "each member lands at the head the train tested"
    assert not _trains_open(hub)


def test_red_train_goes_one_at_a_time_and_a_member_red_alone_is_brought_up_to_date(line):
    sup, hub = _train_line(line)
    hub.behind = True
    sup.tick()
    _the_train(hub)["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "FAILURE"}]
    sup.tick()
    assert not hub.merged
    sup.tick()
    assert _members(hub) == ((11, "sha11"),), "after a red train, one member at a time"
    _the_train(hub)["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "FAILURE"}]
    sup.tick()
    assert hub.said("gh", "pr", "update-branch", "11") and not hub.merged


def _green(hub) -> None:
    _the_train(hub)["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "SUCCESS"}]


def _train_red(hub) -> None:
    _the_train(hub)["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "FAILURE"}]


def _more_ready(hub, *tasks_numbers: int) -> None:
    for n in tasks_numbers:
        hub.issues.append(issue(n, tasks.IN_PR))
        hub.prs["owner/parent"].append(pull(10 + n, f"wave/autodev-{n}-a1-z{n}"))


def _after(sup, hub, verdict) -> list[int]:
    """Ends the open train with ``verdict``; the members of the next one."""
    verdict(hub)
    sup.tick()
    sup.tick()
    return [n for n, _ in _members(hub)]


def test_a_red_train_is_halved_until_the_culprit_is_alone_then_trains_are_full(line):
    # 2026-12-20: trains of one until a green one let the culprit ride the
    # next train of four three times; one at a time was slow for a train of 8.
    sup, hub = _train_line(line)
    _more_ready(hub, 3, 4, 5)
    sup.tick()
    assert [n for n, _ in _members(hub)] == [11, 12, 13, 14]
    # Half of the suspects and nothing new; then 13 and 14 left: one each.
    steps = [_after(sup, hub, verdict) for verdict in (_train_red, _green, _green)]
    assert steps == [[11, 12], [13], [14]]
    _train_red(hub)
    sup.tick()
    assert hub.said("gh", "pr", "update-branch", "14")
    assert not sup.mem.train_suspects
    sup.tick()
    assert [n for n, _ in _members(hub)][:1] == [15], "the culprit found: full trains again"


def test_train_on_a_base_that_moved_is_built_again_and_merges_nothing(line):
    sup, hub = _train_line(line)
    sup.tick()
    first_train = _the_train(hub)
    first = first_train["number"]
    first_train["statusCheckRollup"] = [{"name": "CI Success", "conclusion": "SUCCESS"}]
    hub.base_sha = "base2"
    sup.tick()
    assert not hub.merged and hub.said("gh", "pr", "close", str(first))
    sup.tick()
    assert train.parse(_the_train(hub), "pending").base == "base2"


def test_pull_request_tested_on_the_current_base_merges_without_a_train(line):
    sup, hub = _train_line(line)
    hub.holds_base = {"sha12"}
    sup.tick()
    assert hub.merged == ["12"] and not hub.said("gh", "pr", "create")
    merge = hub.said("gh", "pr", "merge")[0]
    assert merge[merge.index("--match-head-commit") + 1] == "sha12"


def test_no_train_is_built_on_a_red_base(line):
    sup, hub = _train_line(line)
    _watching(sup, "CI")
    hub.base_runs = [_base_run()]
    sup.tick()
    assert not hub.said("gh", "pr", "create") and not hub.merged


def test_without_a_train_the_line_merges_pinned_to_the_checked_head(line):
    sup, hub, _ = line
    hub.issues = [issue(1, tasks.IN_PR)]
    hub.prs["owner/parent"] = [pull(11, "wave/autodev-1-a1-x")]
    sup.tick()
    merge = hub.said("gh", "pr", "merge", "11")[0]
    assert merge[merge.index("--match-head-commit") + 1] == "sha11"


def test_train_record_is_read_back_and_foreign_pull_requests_are_not_trains():
    pr = {
        "number": 7,
        "headRefName": f"{train.BRANCH}1",
        "body": train.body("abc1234", [(3, "def5678")]),
    }
    run = train.parse(pr, "green")
    assert run == train.Train(7, "abc1234", ((3, "def5678"),), "green")
    assert train.parse({**pr, "headRefName": "wave/autodev-3-a1-x"}, "green") is None
    assert train.parse({**pr, "body": "no record"}, "green") is None
    assert train.moved(run, "abc1234", {3: "def5678"}) == ""
    assert train.moved(run, "other", {3: "def5678"}) == "the base moved"
    assert "#3" in train.moved(run, "abc1234", {})


def test_train_size_is_bounded(tmp_path):
    table = {
        "checkout": str(tmp_path / "c"), "state_dir": str(tmp_path / "s"), "queue": "owner/parent",
        "source": "site", "trusted_authors": [ME],
        "repos": {"parent": {"slug": "owner/parent", "train_size": 4}},
    }  # fmt: skip
    assert config.from_dict(table).repos["parent"].train_size == 4
    table["repos"]["parent"]["train_size"] = 99
    with pytest.raises(config.ConfigError, match="train_size"):
        config.from_dict(table)


def _git(cwd: Path, *args: str) -> str:
    done = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True)
    return done.stdout.strip()


def _commit_on(clone: Path, branch: str, start: str, name: str, text: str) -> str:
    _git(clone, "checkout", "-q", *(["-B", branch, start] if start else ["-b", branch]))
    (clone / name).write_text(text)
    _git(clone, "add", name)
    _git(clone, "commit", "-q", "-m", branch)
    return _git(clone, "rev-parse", "HEAD")


def test_train_tree_merges_the_members_that_fit_and_pushes_them(tmp_path, monkeypatch):
    for key, value in {
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.invalid",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.invalid",
    }.items():
        monkeypatch.setenv(key, value)  # fmt: skip
    remote, clone = tmp_path / "remote.git", tmp_path / "checkout"
    _git(tmp_path, "init", "-q", "--bare", "-b", "main", str(remote))
    _git(tmp_path, "clone", "-q", str(remote), str(clone))
    base = _commit_on(clone, "main", "", "f.txt", "one\n")
    _git(clone, "push", "-q", "origin", "main")
    heads = {
        1: _commit_on(clone, "a", base, "f.txt", "from a\n"),
        2: _commit_on(clone, "b", base, "b.txt", "b\n"),
        3: _commit_on(clone, "c", base, "f.txt", "from c\n"),
    }
    for number, head in heads.items():
        _git(clone, "push", "-q", "origin", f"{head}:refs/pull/{number}/head")
    _git(clone, "checkout", "-q", "main")
    cfg = make_config(tmp_path)
    cfg = dataclasses.replace(cfg, checkout=clone)
    sup = Supervisor(cfg, Hub())
    sup.git = Git(Runner())
    members = [{"number": n, "headRefOid": heads[n]} for n in (1, 3, 2)]
    kept = sup._train_tree(cfg.repos["parent"], members, base, "autodev-train/1")
    assert kept == [(1, heads[1]), (2, heads[2])], "#3 conflicts with #1 and waits"
    _git(clone, "fetch", "-q", "origin")
    assert _git(clone, "show", "origin/autodev-train/1:f.txt") == "from a"
    assert "b.txt" in _git(clone, "ls-tree", "--name-only", "origin/autodev-train/1").split()
    assert not (cfg.state_dir / "trains" / "parent").exists(), "the work tree is removed"


# ── progress toward the alpha (2026-12-20) ──────────────────────────────────

_GAP = """# Gap analysis

## 1. Summary

| D-99 | not a row: §1 is the summary | x | **Implemented** | y |

## 2. Transport

| ID | Design requirement | Today | Status | What closes it |
|---|---|---|---|---|
| D-01 | One gateway | `a | b` in the tree | **Implemented** | — |
| D-02 | Versioned protocol | some of it,
continued on the next line | **Partial** (2026-12-01) | more |

## 3. Storage

| D-03 | Buckets | nothing | **Absent** | build it |
| D-01 | listed again in a second section | x | **Partial** | y |

## 9. Open questions

| D-04 | not a row: §9 is not a gap section | x | **Absent** | y |
"""


def test_progress_reads_each_gap_row_once_with_its_status():
    found = progress.rows(_GAP)
    assert [(row.id, row.section, row.status) for row in found] == [
        ("D-01", "Transport", "Implemented"),
        ("D-02", "Transport", "Partial"),
        ("D-03", "Storage", "Absent"),
    ], "a pipe inside a cell, a continued row and a second listing are read right"
    assert progress.score(found) == 0.5
    assert progress.bar(0.5) == "██████████░░░░░░░░░░ 50 %"


def test_progress_report_has_bars_a_summary_and_what_moved():
    found = progress.rows(_GAP)
    activity = progress.Activity(merged=7, closed=5, queue={"ready": 2}, waiting=[(9, "a key")])
    first = progress.render(found, {}, "", activity, "abc123def456")
    assert "**Overall** `██████████░░░░░░░░░░ 50 %`" in first
    assert "| Transport | `███████████████░░░░░ 75 %` | 1 | 1 | 0 |" in first
    assert "first report" in first and "#9 a key" in first and "D-03 (Absent): Buckets" in first
    before = progress.previous(first)
    assert before == {"D-01": "Implemented", "D-02": "Partial", "D-03": "Absent"}
    moved = progress.rows(_GAP.replace("**Absent** | build it", "**Partial** | more"))
    later = progress.render(moved, before, "2026-12-20 00:00 UTC", activity, "abc")
    assert (
        "1 row(s) changed since the last report (2026-12-20 00:00 UTC): D-03 Absent → Partial"
        in later
    )


def test_progress_is_posted_as_a_new_issue_and_closes_the_one_before(line):
    sup, hub, _ = line
    hub.issues = [issue(77, progress.LABEL, body="old report")]
    sup.progress_report = lambda _before: "report body"
    sup.progress()
    made = hub.said("gh", "issue", "create")
    assert len(made) == 1 and progress.LABEL in made[0]
    assert hub.said("gh", "issue", "close", "77"), "the previous report is closed"
    sup.progress()
    assert len(hub.said("gh", "issue", "create")) == 1, "not again before the interval"


def test_progress_is_not_posted_without_the_gap_rows(line):
    sup, hub, _ = line
    sup.progress()
    assert not hub.said("gh", "issue", "create"), "the fixture's checkout has no gap rows"
