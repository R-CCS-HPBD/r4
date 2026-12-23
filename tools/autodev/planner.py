"""The planning seat: turns the maintainer's standing objectives into tasks."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from . import agents, retro
from .config import Config, RepoConfig
from .gitops import Git
from .shell import EXIT_TIMEOUT, Runner
from .tasks import LABEL, PRIORITY, READY, overlaps, scope_of

LOG = logging.getLogger("autodev")

_FIELDS = ("title", "repo", "validate", "body", "replaces", "passes_because")
#: Repair tasks a diagnosing turn may file at once (ADR-132 D-4).
DOCTOR_TASKS = 2
#: The proposals of the last turn that were not filed, with the reason.
REFUSED_FILE = "plan-refused.json"


def home_repo(cfg: Config) -> RepoConfig:
    """The repository the planner reads: the one that holds the queue."""
    for repo in cfg.repos.values():
        if repo.slug == cfg.queue:
            return repo
    return next(iter(cfg.repos.values()))


def normal(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


#: The parts of a task the planning agent gives apart, and the heading each
#: gets on the issue. One paragraph of everything was hard to read (maintainer,
#: 2026-12-15).
SECTIONS = (
    ("goal", "Goal"),
    ("scope", "Files in scope"),
    ("verify", "Verify first"),
    ("keep", "Must not change"),
    ("acceptance", "Acceptance"),
)


#: A task that names more files than this is not one bounded change. Two of
#: the first five planned tasks ran past the time limit; one reached 549 lines.
MAX_SCOPE = 6


def _lines(value: Any) -> list[str]:
    """A field as lines: a list as given, a text as its non-empty lines."""
    parts = value if isinstance(value, list) else str(value or "").splitlines()
    return [str(part).strip().lstrip("-* ").strip() for part in parts if str(part).strip()]


def _section(key: str, heading: str, value: Any) -> str:
    lines = _lines(value)
    if not lines:
        return ""
    text = " ".join(lines) if key == "goal" else "\n".join(f"- {line}" for line in lines)
    return f"## {heading}\n\n{text}"


def task_text(item: dict[str, Any]) -> str:
    """The task as Markdown: one section per part given, then any free text."""
    parts = [_section(key, heading, item.get(key)) for key, heading in SECTIONS]
    parts.append(str(item.get("body") or "").strip())
    return "\n\n".join(part for part in parts if part)


def _usable(item: Any, cfg: Config) -> bool:
    if not isinstance(item, dict):
        return False
    title = str(item.get("title") or "").strip()
    sized = len(_lines(item.get("scope"))) <= MAX_SCOPE and bool(
        str(item.get("validate") or "").strip()
    )
    named = bool(title and task_text(item)) and len(title) <= 120
    return named and sized and item.get("repo") in cfg.repos


def _items(data: Any) -> list[Any]:
    found = data.get("tasks") if isinstance(data, dict) else None
    return found if isinstance(found, list) else []


def after_of(item: dict[str, Any]) -> list[str]:
    """The titles of the tasks this one comes after, in their compared form."""
    return [normal(title) for title in _lines(item.get("after"))]


def _kept_fields(item: dict[str, Any]) -> dict[str, str]:
    """A proposal as the line files it. A field given as null is an empty one."""
    fields = {key: str(item.get(key) or "").strip() for key in _FIELDS}
    return {**fields, "body": task_text(item), "after": "\n".join(after_of(item))}


def _held_by(item: dict[str, Any], held: Sequence[tuple[int, tuple[str, ...]]]) -> str:
    """The open task holding one of this proposal's files, if there is one."""
    scope = scope_of(task_text(item))
    # The plan file may give the number as 2011 or "2011"; it is filed as text.
    replaces = str(item.get("replaces") or "").strip()
    for number, other in held:
        if str(number) != replaces and overlaps(scope, other):
            return f"its files are held by task {number}"
    return ""


def _record_refusal(refused: dict[str, str] | None, item: dict[str, Any], reason: str) -> None:
    if refused is not None:
        refused[str(item["title"])] = reason


def proposals(
    data: Any,
    cfg: Config,
    queued: list[str],
    count: int,
    held: Sequence[tuple[int, tuple[str, ...]]] = (),
    refused: dict[str, str] | None = None,
) -> list[dict[str, str]]:
    """The usable, new tasks of a plan file, at most ``count``. A task that
    comes ``after`` another is kept only when that one is kept before it:
    the pieces of one change are filed in order or not at all. A proposal
    naming a file held by an open task is refused and, when supplied, noted
    in ``refused`` for the next planning turn."""
    seen = {normal(title) for title in queued}
    kept: list[dict[str, str]] = []
    for item in [found for found in _items(data) if _usable(found, cfg)]:
        mine = {normal(task["title"]) for task in kept[:count]}
        if normal(item["title"]) in seen or not set(after_of(item)) <= mine:
            continue
        reason = _held_by(item, held)
        if reason:
            _record_refusal(refused, item, reason)
            LOG.info("planning: %r refused: %s", item["title"], reason)
            continue
        seen.add(normal(item["title"]))
        kept.append(_kept_fields(item))
    return kept[:count]


#: A proposed check gets this long on the unchanged base.
TRIAL_SEC = 600
#: The heading is also the instruction to the worker: these findings are not
#: optional when the worker touches the files.
_LINT_HEADING = "Lint findings in scope (fix them in this task: the gate lints every touched file)"
#: Exit codes of a command the shell could not start.
_NOT_RUNNABLE = (126, 127)


def refused(code: int, reason: str, output: str) -> str:
    """Why a proposal is not filed, from what its check did on the unchanged
    base; "" when it is. A check that passes before the work cannot show
    that the work was done (2026-12-18: 187 of 207 tasks had one), so it
    needs a stated ``reason``: a change that must not alter behaviour."""
    for line in output.splitlines():
        if line.startswith("bash: ") and any(
            word in line for word in ("syntax error", "unexpected EOF")
        ):
            return f"its check has a shell error: {line}"
    if code in _NOT_RUNNABLE:
        return "its check cannot start on this host"
    if code == EXIT_TIMEOUT:
        return f"its check did not end within {TRIAL_SEC} s"
    if code == 0 and not reason:
        return "its check passes before any change, and `passes_because` does not say why"
    return ""


def base_note(code: int, tail: str) -> str:
    """What the check did before any change, for the task's text.
    2026-12-16: tasks 1254 and 1261 had checks that failed on the unchanged
    tree for a reason their own files could not remove, and took 16 attempts
    between them."""
    if code == 0:
        return (
            "It passes before any change: it shows that nothing broke, not that the task "
            "is done. The acceptance conditions decide that."
        )
    return (
        f"Before any change it ends with exit code {code}; its last lines are below. That "
        "is expected when they name what the task adds. When they name something else, "
        f"the task has to deal with that too.\n\n```\n{tail[-800:].strip()}\n```"
    )


def _in_order(items: list[dict[str, str]]) -> list[dict[str, str]]:
    """Without the pieces whose earlier piece is no longer there."""
    kept: list[dict[str, str]] = []
    for item in items:
        if set(after_of(item)) <= {normal(found["title"]) for found in kept}:
            kept.append(item)
    return kept


def _lint_findings(runner: Runner, tree: Path, item: dict[str, str]) -> str:
    """Lint the existing Python files in a kept proposal's scope.

    This is deliberately informational: a finding must not refuse a proposal,
    but the worker needs to know that the gate will lint the whole touched file.
    """
    files = [
        name for name in scope_of(item["body"]) if name.endswith(".py") and (tree / name).is_file()
    ]
    if not files:
        return ""
    findings = [
        finding
        for finding in (
            _lint_command(runner, tree, "ruff check", ["ruff", "check", *files]),
            _lint_command(
                runner, tree, "ruff format --check", ["ruff", "format", "--check", *files]
            ),
        )
        if finding
    ]
    if not findings:
        return ""
    return (
        f"## {_LINT_HEADING}\n\n"
        "The planner ran the pinned ruff checks on the existing Python files in scope. "
        "Fix these findings in this task.\n\n" + "\n\n".join(findings)
    )


def _lint_command(runner: Runner, tree: Path, label: str, argv: list[str]) -> str:
    """One lint command's first output lines, or empty when it is clean."""
    done = runner.run(argv, cwd=tree, timeout=TRIAL_SEC)
    if done.ok:
        return ""
    output = "\n".join(part.strip() for part in (done.out, done.err) if part.strip())
    first_lines = "\n".join(output.splitlines()[:20])[:2000] or "(no output)"
    return f"### `{label}` (exit code {done.code})\n\n```\n{first_lines}\n```"


def tried(
    runner: Runner, repo: RepoConfig, tree: Path, items: list[dict[str, str]]
) -> tuple[list[dict[str, str]], dict[str, str]]:
    """Run each proposal's check on the unchanged base, in the planning
    turn's work tree, the way the line runs it after the work turn. The
    tasks to file, each with what its check said, and the others by title
    with the reason; the pieces after a refused task go with it."""
    from .pipeline import without_gate  # the attempt's own reading of a check

    _fresh_base(runner, repo, tree)

    def bash(command: str, seconds: float):
        return runner.run(["bash", "-c", command], cwd=tree, timeout=seconds)

    if repo.prepare and not bash(repo.prepare, 1800).ok:
        return items, {}  # no tree like an attempt's: nothing can be said
    kept, dropped = [], {}
    for item in items:
        check = without_gate(item["validate"], repo.gate)
        if item["repo"] != repo.name or not check:
            kept.append(item)
            continue
        bash("git checkout -q -- . && git clean -fdq", 120)  # what the check before left
        done = bash(repo.with_sources(tree, check), TRIAL_SEC)
        why = refused(done.code, item["passes_because"], done.tail())
        if why:
            dropped[item["title"]] = why
            LOG.warning("planning: %r dropped, %s: %s", item["title"], why, done.tail(300))
        else:
            kept.append(
                {
                    **_noted(item, done.code, done.tail()),
                    "lint": _lint_findings(runner, tree, item),
                }
            )
    filed = _in_order(kept)
    lost = [item["title"] for item in kept if item not in filed]
    return filed, {**dropped, **dict.fromkeys(lost, "it comes after a task that was not filed")}


def _fresh_base(runner: Runner, repo: RepoConfig, tree: Path) -> None:
    """Move the trial tree to the base now on the remote, when it can be read."""
    git = Git(runner)
    fetched = git.run(tree, "fetch", "-q", repo.remote, repo.base)
    if fetched.ok:
        git.run(tree, "checkout", "-q", "--detach", "FETCH_HEAD")


def _noted(item: dict[str, str], code: int, tail: str) -> dict[str, str]:
    """The proposal with what its check said. The reason for a check that
    passes before the work is kept only when the check does."""
    reason = item["passes_because"] if code == 0 else ""
    return {**item, "base": base_note(code, tail), "passes_because": reason}


def last_refused(cfg: Config) -> dict[str, str]:
    """What the turn before this one proposed and the line did not file."""
    found = agents.read_json(cfg.state_dir / REFUSED_FILE)
    return {str(k): str(v) for k, v in found.items()} if isinstance(found, dict) else {}


def _tried_and_noted(
    cfg: Config,
    runner: Runner,
    repo: RepoConfig,
    tree: Path,
    items: list[dict[str, str]],
    refused: dict[str, str] | None = None,
) -> list[dict[str, str]]:
    """``tried``, with the refusals kept for the next turn to read."""
    kept, dropped = tried(runner, repo, tree, items)
    dropped = {**(refused or {}), **dropped}
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    (cfg.state_dir / REFUSED_FILE).write_text(json.dumps(dropped), encoding="utf-8")
    return kept


def issue_body(item: dict[str, str], model: str, after: list[int] | None = None) -> str:
    validate = f"validate: {item['validate']}\n" if item["validate"] else ""
    if after:
        validate += "after: " + ", ".join(str(number) for number in after) + "\n"
    check = f"\n\n## Check\n\n```sh\n{item['validate']}\n```" if item["validate"] else ""
    check += f"\n\n{item['base']}" if item.get("base") else ""
    why = item.get("passes_because")
    check += f"\n\nWhy no check can fail first (the planning agent): {why}" if why else ""
    check += f"\n\n{item['lint']}" if item.get("lint") else ""
    return (
        f"{item['body']}{check}\n\n---\n\n"
        f"*Proposed by the planning agent (`{model}`, ADR-126). Its premises are "
        "unverified: the implementing agent checks them first.*\n\n"
        "<details><summary>Settings the line reads</summary>\n\n"
        f"```autodev\nrepo: {item['repo']}\n{validate}```\n\n</details>"
    )


def issue_labels(urgent: bool = False) -> list[str]:
    """A repair the diagnosing turn found goes first (ADR-132 D-4)."""
    return [LABEL, READY, PRIORITY] if urgent else [LABEL, READY]


def run(
    cfg: Config,
    git: Git,
    seats: agents.Seats,
    queued: list[str],
    count: int,
    again: dict[int, str] | None = None,
    runner: Runner | None = None,
    held: Sequence[tuple[int, tuple[str, ...]]] = (),
) -> tuple[list[dict[str, str]], str]:
    """One planning turn in a throwaway work tree: the proposals it left, and
    why the turn did not run ("" when it did). An empty plan is not an error."""
    text = agents.plan_text(
        cfg, queued, count, retro.brief(retro.summarize(cfg), cfg), again or {}, last_refused(cfg)
    )

    def filed(plan: Any, repo: RepoConfig, tree: Path) -> list[dict[str, str]]:
        refused: dict[str, str] = {}
        found = proposals(plan, cfg, queued, count, held, refused)
        return _tried_and_noted(cfg, runner, repo, tree, found, refused) if runner else found

    done, why = _turn(cfg, git, seats, "ad-plan-", text, filed)
    return (done or []), why


def _turn(
    cfg: Config,
    git: Git,
    seats: agents.Seats,
    prefix: str,
    text: str,
    then: Callable[[Any, RepoConfig, Path], Any],
) -> tuple[Any, str]:
    """One read-only turn of the planning seat in a throwaway work tree:
    ``then`` of the plan file it left, and why the turn did not run ("" when
    it did)."""
    repo = home_repo(cfg)
    repo_dir = cfg.repo_dir(repo)
    plan_id = prefix + time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    tree, branch = cfg.state_dir / "worktrees" / repo.name / plan_id, f"autodev/{plan_id}"
    fetched = git.fetch(repo_dir, repo.remote)
    if not fetched.ok:
        return None, "fetch failed: " + fetched.tail(600)
    added = git.worktree_add(repo_dir, tree, branch, f"{repo.remote}/{repo.base}")
    if not added.ok:
        return None, "work tree failed: " + added.tail(600)
    try:
        report = seats.run(repo_dir, task_id=plan_id, text=text, worktree=tree, seat="plan")
        if agents.is_infra(report):
            return None, str(report.get("claimed", {}).get("summary", "the turn did not run"))
        plan = agents.read_json(tree / agents.PLAN_FILE)
        if plan is None:
            return None, f"the turn ended ({report.get('status')}) and left no plan file"
        return then(plan, repo, tree), ""
    finally:
        git.worktree_remove(repo_dir, tree, branch)


def diagnose(
    cfg: Config,
    git: Git,
    seats: agents.Seats,
    symptom: tuple[str, str, str],
    queued: list[str],
    held: Sequence[tuple[int, tuple[str, ...]]] = (),
    runner: Runner | None = None,
) -> tuple[dict[str, Any], list[dict[str, str]], str]:
    """One diagnosing turn for a lasting symptom (ADR-132 D-3): its
    diagnosis, the repair tasks to file (only for a ``code`` remedy, tried on
    the unchanged base like a plan's), and why the turn did not run."""
    key, said, evidence = symptom
    text = agents.doctor_text(cfg, key, said, evidence)

    def read(plan: Any, repo: RepoConfig, tree: Path) -> tuple[dict[str, Any], list]:
        found = plan.get("diagnosis") if isinstance(plan, dict) else None
        diagnosis = found if isinstance(found, dict) else {}
        if diagnosis.get("remedy") != "code":
            return diagnosis, []
        items = proposals(plan, cfg, queued, DOCTOR_TASKS, held)
        return diagnosis, (tried(runner, repo, tree, items)[0] if runner else items)

    done, why = _turn(cfg, git, seats, "ad-doctor-", text, read)
    diagnosis, items = done or ({}, [])
    return diagnosis, items, why
