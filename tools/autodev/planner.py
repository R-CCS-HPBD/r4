"""The planning seat: turns the maintainer's standing objectives into tasks."""

from __future__ import annotations

import json
import logging
import re
import time
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import agents, course, retro
from .config import Config, RepoConfig
from .gitops import Git
from .shell import EXIT_TIMEOUT, Runner
from .tasks import (
    BLOCKED,
    GRAPH_HOLD,
    HOLD,
    IN_PR,
    LABEL,
    PRIORITY,
    READY,
    REWRITE,
    RUNNING,
    overlaps,
    scope_of,
)

LOG = logging.getLogger("autodev")

_FIELDS = ("title", "repo", "validate", "body", "replaces", "passes_because")
#: The work seat's implementation lanes. The review seat stays independent;
#: an owner is an engineering assignment, never an approver or another agent.
OWNERS = ("client", "server", "contracts", "verification", "documentation", "tooling")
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


def _render_graph(open_tasks: Iterable[Any]) -> str:
    rows = []
    for task in sorted(open_tasks, key=lambda found: found.number):
        order = (BLOCKED, RUNNING, IN_PR, READY, PRIORITY, LABEL)
        state = next((name for name in order if name in task.labels), "open")
        rows.append(
            f"- #{task.number} {task.title}: state={state}; repo={task.repo}; "
            f"owner={task.owner or 'unassigned'}; after={','.join(map(str, task.after)) or '-'}"
        )
    return "\n".join(rows)


@dataclass(frozen=True)
class WorkGraph:
    """The current queue's reference map and edges, with its compact prompt."""

    refs: dict[str, int]
    after: dict[int, tuple[int, ...]]
    text: str = ""
    roots: dict[int, tuple[int, ...]] = field(default_factory=dict)
    replaceable: set[int] = field(default_factory=set)


def current_graph(open_tasks: Iterable[Any], replaceable: Iterable[int] = ()) -> WorkGraph:
    """Compile open issues into the graph the planner extends. No titles or
    histories are invented: this is the state the supervisor already read."""
    nodes = list(open_tasks)
    refs = {str(task.number): task.number for task in nodes}
    names = Counter(normal(task.title) for task in nodes)
    for task in nodes:
        title = normal(task.title)
        if title and title not in refs and names[title] == 1:
            refs[title] = task.number
    roots = {task.number: task.ancestry() for task in nodes}
    edges = {task.number: task.after for task in nodes}
    return WorkGraph(refs, edges, graph_text(nodes), roots, set(replaceable))


def graph_refs(graph: WorkGraph | None) -> set[str]:
    return set(graph.refs) if graph else set()


def graph_text(open_tasks: Iterable[Any]) -> str:
    return _render_graph(open_tasks)


#: The parts of a task the planning agent gives apart, and the heading each
#: gets on the issue. One paragraph of everything was hard to read (maintainer,
#: 2026-12-15).
SECTIONS = (
    ("goal", "Goal"),
    ("slice", "Alpha slice"),
    ("defect", "Who hits it today"),
    ("scope", "Files in scope"),
    ("verify", "Verify first"),
    ("keep", "Must not change"),
    ("acceptance", "Acceptance"),
    ("unsure", "The planner is unsure about"),
)


#: A task that names more files than this is not one bounded change. Two of
#: the first five planned tasks ran past the time limit; one reached 549 lines.
MAX_SCOPE = 6
#: A task estimated above this many changed lines is cut into steps first
#: (ADR-126 D-29: of the tasks that ended above it, fewer than half published
#: at the first try; #3587 was planned as four files and grew to 890 lines).
MAX_LINES = 300
#: Parts of the system that are deployed apart. One task changes the code of
#: one of them, unless it is as small as a rename.
COMPONENTS = ("gateway", "r4", "umrs")
SMALL_LINES = 60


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


def _assigned_owner(item: dict[str, Any], cfg: Config) -> str:
    given = str(item.get("owner") or "").strip().lower()
    if given:
        return given
    if item.get("repo") != home_repo(cfg).name:
        return "server"
    tooling = any(path.startswith("tools/") for path in scope_of(task_text(item)))
    return "tooling" if tooling else "client"


def _ancestry(item: dict[str, Any], graph: WorkGraph | None) -> str:
    replaced = int(item.get("replaces") or 0)
    inherited = graph.roots.get(replaced, ()) if graph else ()
    return ",".join(map(str, sorted({replaced, *inherited} - {0})))


def _kept_fields(item: dict[str, Any], cfg: Config, graph: WorkGraph | None) -> dict[str, str]:
    """One graph node as the line files it, including external issue edges."""
    fields = {key: str(item.get(key) or "").strip() for key in _FIELDS}
    before = [graph.refs[ref] for ref in after_of(item) if graph and ref in graph.refs]
    return {
        **fields,
        "body": task_text(item),
        "after": "\n".join(after_of(item)),
        "lines": str(estimate_of(item) or ""),
        "owner": _assigned_owner(item, cfg),
        "before": ",".join(map(str, sorted(set(before)))),
        "roots": _ancestry(item, graph),
    }


def estimate_of(item: dict[str, Any]) -> int:
    """The changed lines the planner expects; 0 when it gave no number."""
    said = str(item.get("lines") or "").strip()
    return int(said) if said.isascii() and said.isdigit() else 0


def _components(scope: Sequence[str]) -> list[str]:
    """The components whose code the files belong to; tests and documents of
    another one do not count."""
    code = [path for path in scope if "tests/" not in path and not path.endswith(".md")]
    return [name for name in COMPONENTS if any(path.startswith(f"{name}/") for path in code)]


def _too_big(item: dict[str, Any]) -> str:
    """Why a proposal has to be cut into steps first; "" when it has not."""
    lines, parts = estimate_of(item), _components(scope_of(task_text(item)))
    if lines > MAX_LINES:
        return (
            f"it is estimated at {lines} lines (at most {MAX_LINES}): cut it into steps, "
            "each with its own check, in order with `after`"
        )
    if len(parts) > 1 and not 0 < lines <= SMALL_LINES:
        return f"it changes the code of {' and '.join(parts)}: one step for each, with `after`"
    return ""


def _directory_too_big(item: dict[str, Any], cfg: Config) -> str:
    """A directory scope is bounded by the files it contains, recursively."""
    tree = cfg.repo_dir(cfg.repos[item["repo"]])
    for name in scope_of(task_text(item)):
        directory = tree / name
        if directory.is_dir():
            files = sum(1 for path in directory.rglob("*") if path.is_file())
            if files > MAX_SCOPE:
                return (
                    f"scope directory {name} holds more than {MAX_SCOPE} files; "
                    "name the files instead"
                )
    return ""


def _wrong_root(item: dict[str, Any], cfg: Config) -> str:
    """A path that starts at the parent repository in a task of another one.
    2026-12-24: eight ``umrs`` tasks had checks like ``cd umrs && pytest`` or
    ``pytest umrs/tests/…``; 57 attempts failed on them, whatever they wrote,
    and the breaker stopped the line nine times in a day."""
    name = str(item.get("repo"))
    if name == home_repo(cfg).name:
        return ""
    repo_path = rf"(?:\./|/(?:[^\s]*/)?)?{re.escape(name)}"
    inside = re.compile(rf"(?:^|[\s:=\"'(]){repo_path}/|\bcd\s+{repo_path}\b")
    said = [str(item.get("validate") or ""), *scope_of(task_text(item))]
    if not any(inside.search(text) for text in said):
        return ""
    return (
        f"its check or its files start with `{name}/`: the task's work tree is the repository "
        f"`{name}` itself, so write `tests/…` and `src/…`, without `cd {name}`"
    )


def _wrong_owner(item: dict[str, Any]) -> str:
    given = str(item.get("owner") or "").strip().lower()
    if not given or given in OWNERS:
        return ""
    return f"owner {given!r} is not an implementation lane ({', '.join(OWNERS)})"


def _wrong_replaces(item: dict[str, Any], graph: WorkGraph | None) -> str:
    said = _replaced(item)
    if not said:
        return ""
    if not said.isascii() or not said.isdigit() or int(said) <= 0:
        return "replaces must be the positive issue number of one existing node"
    if graph is not None and int(said) not in graph.replaceable:
        return "replaces was not offered for replacement in this planning turn"
    return ""


def _unfit(
    item: dict[str, Any],
    cfg: Config,
    held: Sequence[tuple[int, tuple[str, ...]]],
    graph: WorkGraph | None,
) -> str:
    """Why the line does not file a proposal as it is, said to the planner."""
    parts = (
        _wrong_root(item, cfg),
        _directory_too_big(item, cfg),
        _wrong_replaces(item, graph),
        _wrong_owner(item),
        _too_big(item),
    )
    return next((part for part in parts if part), "") or _held_by(item, held, graph)


def _no_place(
    item: dict[str, Any], kept: list[dict[str, str]], count: int, graph: WorkGraph | None
) -> bool:
    """A queue-cap overflow or an edge that reaches neither an earlier new
    node nor a node in the current open graph."""
    full = not _replaced(item) and sum(not task["replaces"] for task in kept) >= count
    current = graph_refs(graph)
    before = {normal(task["title"]) for task in kept}
    return full or not set(after_of(item)) <= before | current


def _replaced(item: dict[str, Any]) -> str:
    return str(item.get("replaces") or "").strip()


def whole_splits(
    proposed: Sequence[dict[str, Any]],
    kept: list[dict[str, str]],
    refused: dict[str, str],
    graph: WorkGraph | None = None,
) -> list[dict[str, str]]:
    """``kept`` without the pieces of a split that lost one: the task they
    replace would be closed with a part of its work in no other task."""
    want, have = Counter(map(_replaced, proposed)), Counter(map(_replaced, kept))
    broken = {number for number in have if number and have[number] < want[number]}
    for item in kept:
        if _replaced(item) in broken:
            refused[item["title"]] = f"another piece of task {_replaced(item)} was not filed"
    return _in_order(
        [item for item in kept if _replaced(item) not in broken],
        graph_refs(graph),
    )


def _held_by(
    item: dict[str, Any],
    held: Sequence[tuple[int, tuple[str, ...]]],
    graph: WorkGraph | None = None,
) -> str:
    """The open task holding one of this proposal's files, if there is one.
    Not the task it replaces, nor one that waits for it: that one cannot
    start before the replacement is merged (2026-12-28, #4709: both planning
    turns were refused by its own successors #4711 and #4714)."""
    scope = scope_of(task_text(item))
    # The plan file may give the number as 2011 or "2011"; it is filed as text.
    replaces = _replaced(item)
    for number, other in held:
        if str(number) == replaces or _waits_for(number, replaces, graph):
            continue
        if overlaps(scope, other):
            return f"its files are held by task {number}"
    return ""


def _waits_for(number: int, replaces: str, graph: WorkGraph | None) -> bool:
    """True when task ``number`` comes after the task ``replaces`` in the graph."""
    if graph is None or not replaces.isdigit():
        return False
    return any(
        _reaches_replacement(before, {int(replaces)}, graph)
        for before in graph.after.get(number, ())
    )


def _record_refusal(refused: dict[str, str] | None, item: dict[str, Any], reason: str) -> None:
    if refused is not None:
        refused[str(item["title"])] = reason


def _reaches_replacement(start: int, replaced: set[int], graph: WorkGraph) -> bool:
    pending, seen = [start], set()
    while pending:
        number = pending.pop()
        if number in replaced:
            return True
        if number not in seen:
            seen.add(number)
            pending.extend(graph.after.get(number, ()))
    return False


def _without_cycles(
    kept: list[dict[str, str]], graph: WorkGraph | None, refused: dict[str, str] | None
) -> list[dict[str, str]]:
    """No new node may depend on an old node's downstream successor: closing
    the replaced node makes that successor depend on the replacement graph."""
    replaced = (
        {int(number) for item in kept for number in item["roots"].split(",") if number}
        if graph
        else set()
    )

    def cyclic(item: dict[str, str]) -> bool:
        refs = (graph.refs.get(ref) for ref in after_of(item)) if graph else ()
        return any(number and _reaches_replacement(number, replaced, graph) for number in refs)

    clean = []
    for item in kept:
        if cyclic(item):
            _record_refusal(refused, item, "its dependency would make a replacement cycle")
        else:
            clean.append(item)
    return _in_order(clean, graph_refs(graph))


def proposals(
    data: Any,
    cfg: Config,
    queued: list[str],
    count: int,
    held: Sequence[tuple[int, tuple[str, ...]]] = (),
    refused: dict[str, str] | None = None,
    graph: WorkGraph | None = None,
) -> list[dict[str, str]]:
    """The usable, new tasks of a plan file, at most ``count`` besides those
    that replace a stopped task (a split is filed whole). A task that
    comes ``after`` another is kept only when that one is kept before it:
    the pieces of one change are filed in order or not at all. A proposal
    naming a file held by an open task is refused and, when supplied, noted
    in ``refused`` for the next planning turn."""
    seen = {normal(title) for title in queued}
    kept: list[dict[str, str]] = []
    for item in [found for found in _items(data) if _usable(found, cfg)]:
        if _no_place(item, kept, count, graph) or normal(item["title"]) in seen:
            continue
        reason = _unfit(item, cfg, held, graph)
        if reason:
            _record_refusal(refused, item, reason)
            LOG.info("planning: %r refused: %s", item["title"], reason)
            continue
        seen.add(normal(item["title"]))
        kept.append(_kept_fields(item, cfg, graph))
    return _without_cycles(kept, graph, refused)


#: A proposed check gets this long on the unchanged base.
TRIAL_SEC = 600
#: The heading is also the instruction to the worker: these findings are not
#: optional when the worker touches the files.
_LINT_HEADING = "Lint findings in scope (fix them in this task: the gate lints every touched file)"
#: Exit codes of a command the shell could not start.
_NOT_RUNNABLE = (126, 127)
#: A failed ``cd`` has the command's own ordinary status, not 126 or 127.
_CD_NOT_RUNNABLE = re.compile(r"^bash: (?:line \d+: )?cd: .*: No such file or directory$")


def _shell_refusal(code: int, output: str) -> str:
    """A shell diagnostic that means the check did not run its test."""
    for line in output.splitlines():
        if line.startswith("bash: ") and any(
            word in line for word in ("syntax error", "unexpected EOF")
        ):
            return f"its check has a shell error: {line}"
    diagnostic = output.strip()
    if code == 1 and _CD_NOT_RUNNABLE.fullmatch(diagnostic):
        return f"its check cannot start on this host: {diagnostic}"
    return ""


def refused(code: int, reason: str, output: str) -> str:
    """Why a proposal is not filed, from what its check did on the unchanged
    base; "" when it is. A check that passes before the work cannot show
    that the work was done (2026-12-18: 187 of 207 tasks had one), so it
    needs a stated ``reason``: a change that must not alter behaviour."""
    shell_refusal = _shell_refusal(code, output)
    if shell_refusal:
        return shell_refusal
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


def _in_order(
    items: list[dict[str, str]], external: set[str] | None = None
) -> list[dict[str, str]]:
    """Without nodes whose earlier new or existing node is no longer there."""
    kept: list[dict[str, str]] = []
    for item in items:
        before = {normal(found["title"]) for found in kept} | (external or set())
        if set(after_of(item)) <= before:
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
    runner: Runner,
    repo: RepoConfig,
    tree: Path,
    items: list[dict[str, str]],
    graph: WorkGraph | None = None,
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
    filed = _in_order(kept, graph_refs(graph))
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


@dataclass(frozen=True)
class Area:
    """What one planning seat plans (ADR-126 D-31c). The first seat plans
    every repository but those in ``leave``, which have a seat of their own;
    such a seat plans ``only`` its repository and writes no task again."""

    only: str = ""
    leave: tuple[str, ...] = ()

    @property
    def refused_file(self) -> str:
        return f"plan-refused-{self.only}.json" if self.only else REFUSED_FILE

    @property
    def prefix(self) -> str:
        return f"ad-plan-{self.only}-" if self.only else "ad-plan-"

    def text(self) -> str:
        if self.only:
            return (
                f"Propose only tasks whose `repo` is `{self.only}`: another planning turn plans "
                "the rest at the same time, and a task for another repository is dropped."
            )
        if not self.leave:
            return ""
        names = ", ".join(f"`{name}`" for name in self.leave)
        return (
            f"Propose no new task whose `repo` is {names}: a planning turn of its own plans "
            "there at the same time. A task you are asked to write again stays yours, whatever "
            "its repository."
        )

    def outside(self, item: dict[str, Any]) -> str:
        """Why a proposal is not this seat's to make; "" when it is."""
        repo = str(item.get("repo") or "")
        if self.only and repo != self.only:
            return f"this planning turn plans only `{self.only}`"
        if repo in self.leave and not _replaced(item):
            return f"a planning turn of its own plans `{repo}`"
        return ""


def _in_area(plan: Any, area: Area, refused: dict[str, str]) -> Any:
    """The plan file without the proposals of another seat's area: two turns
    that run side by side must not propose the same files."""
    if not isinstance(plan, dict) or not (area.only or area.leave):
        return plan
    kept = []
    for item in _items(plan):
        why = area.outside(item) if isinstance(item, dict) else ""
        if why:
            refused[str(item.get("title"))] = why
            LOG.info("planning: %r refused: %s", item.get("title"), why)
        else:
            kept.append(item)
    return {**plan, "tasks": kept}


def last_refused(cfg: Config, area: Area | None = None) -> dict[str, str]:
    """What the turn before this one proposed and the line did not file."""
    found = agents.read_json(cfg.state_dir / (area or Area()).refused_file)
    return {str(k): str(v) for k, v in found.items()} if isinstance(found, dict) else {}


def _tried_and_noted(
    cfg: Config,
    runner: Runner,
    repo: RepoConfig,
    tree: Path,
    items: list[dict[str, str]],
    refused: dict[str, str] | None = None,
    graph: WorkGraph | None = None,
    area: Area | None = None,
) -> list[dict[str, str]]:
    """``tried``, with the refusals kept for the next turn to read."""
    kept, dropped = tried(runner, repo, tree, items, graph)
    kept = whole_splits(items, kept, dropped, graph)
    dropped = {**(refused or {}), **dropped}
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    kept_in = cfg.state_dir / (area or Area()).refused_file
    kept_in.write_text(json.dumps(dropped), encoding="utf-8")
    return kept


def _after_check(item: dict[str, str]) -> str:
    """The lint findings in scope and, for a task written again, where its
    worker finds what was done before."""
    said = f"\n\n{item['lint']}" if item.get("lint") else ""
    if not item.get("replaces"):
        return said
    return (
        f"{said}\n\n## Before this task\n\nIt replaces #{item['replaces']}, or is one step of "
        "it. The record of that issue (its last review and, when there was one, the change so "
        "far) is given to you with this task; you cannot read the issue yourself. Take over what "
        "fits this step, and mind each fault the review names."
    )


def _issue_check(item: dict[str, str]) -> str:
    check = f"\n\n## Check\n\n```sh\n{item['validate']}\n```" if item["validate"] else ""
    check += f"\n\n{item['base']}" if item.get("base") else ""
    why = item.get("passes_because")
    check += f"\n\nWhy no check can fail first (the planning agent): {why}" if why else ""
    return check + _after_check(item)


def issue_body(item: dict[str, str], model: str, after: list[int] | None = None) -> str:
    given = [key for key in ("validate", "lines", "owner", "replaces", "roots") if item.get(key)]
    validate = "".join(f"{key}: {item[key]}\n" for key in given)
    if after:
        validate += "after: " + ", ".join(str(number) for number in after) + "\n"
    check = _issue_check(item)
    lane = item.get("owner") or "unassigned"
    assignment = (
        f"\n\n## Assigned lane\n\n`{lane}`: the work seat implements this node; "
        "the independent review seat reviews its change."
    )
    return (
        f"{item['body']}{assignment}{check}\n\n---\n\n"
        f"*Proposed by the planning agent (`{model}`, ADR-126). Its premises are "
        "unverified: the implementing agent checks them first.*\n\n"
        "<details><summary>Settings the line reads</summary>\n\n"
        f"```autodev\nrepo: {item['repo']}\n{validate}```\n\n</details>"
    )


def issue_labels(urgent: bool = False, pending: bool = False) -> list[str]:
    """Replacement graph members are quarantined until every target closes."""
    if pending:
        return [LABEL, BLOCKED, REWRITE, HOLD, GRAPH_HOLD]
    return [LABEL, READY, PRIORITY] if urgent else [LABEL, READY]


HELD_RE = re.compile(r"its files are held by task (\d+)")


def holders(refused: dict[str, str]) -> dict[int, int]:
    """How many refused proposals each open task's hold cost."""
    found = (HELD_RE.search(why) for why in refused.values())
    counted: dict[int, int] = {}
    for match in found:
        if match:
            counted[int(match.group(1))] = counted.get(int(match.group(1)), 0) + 1
    return counted


def _held_for(
    held: Sequence[tuple[int, tuple[str, ...]]], again: dict[int, str]
) -> list[tuple[int, tuple[str, ...]]]:
    """The holds a planning turn is told about: not those of the tasks it is
    asked to write again, whose files their replacements take over."""
    return [(number, scope) for number, scope in held if number not in again]


def run(
    cfg: Config,
    git: Git,
    seats: agents.Seats,
    queued: list[str],
    count: int,
    again: dict[int, str] | None = None,
    runner: Runner | None = None,
    held: Sequence[tuple[int, tuple[str, ...]]] = (),
    graph: WorkGraph | None = None,
    area: Area | None = None,
    records: dict[int, str] | None = None,
) -> tuple[list[dict[str, str]], str]:
    """One planning turn in a throwaway work tree: the proposals it left, and
    why the turn did not run ("" when it did). An empty plan is not an error."""
    area = area or Area()
    text = agents.plan_text(
        cfg,
        queued,
        count,
        retro.brief(retro.summarize(cfg), cfg),
        again or {},
        last_refused(cfg, area),
        graph.text if graph else "",
        _held_for(held, again or {}),
        area.text(),
        records,
        course.text(course.read(cfg.repo_dir(home_repo(cfg))), area.only),
    )

    def filed(plan: Any, repo: RepoConfig, tree: Path) -> list[dict[str, str]]:
        refused: dict[str, str] = {}
        plan = course.keep(_in_area(plan, area, refused), course.read(tree), refused)
        found = proposals(plan, cfg, queued, count, held, refused, graph)
        asked = [item for item in _items(plan) if isinstance(item, dict)]
        found = whole_splits(asked, found, refused, graph)
        if not runner:
            return found
        return _tried_and_noted(cfg, runner, repo, tree, found, refused, graph, area)

    done, why = _turn(cfg, git, seats, area.prefix, text, filed)
    return (done or []), why


def _fetch_others(cfg: Config, git: Git, home: RepoConfig) -> None:
    """The other repositories as they are now, for the turn to read. One that
    cannot be fetched does not stop the turn: its last state is still there."""
    for repo in cfg.repos.values():
        if repo.name != home.name and not git.fetch(cfg.repo_dir(repo), repo.remote).ok:
            LOG.warning("planning: %s could not be fetched; its last state is read", repo.name)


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
    _fetch_others(cfg, git, repo)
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
