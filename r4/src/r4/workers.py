"""``r4 worker``: one bounded task, one headless session turn, a measured report (ADR-120).

An orchestrator (a person, another agent) hands R4 one task. R4 runs it as
one headless companion turn in an ADR-108 worktree and writes a record the
orchestrator reads. The command has no commit, merge or push verb, and the
worker is told not to use git's and (best effort) stopped from it; its diff
is untrusted until a reviewer has read it. Only the sandbox closes the git
directory and the network: with ``--sandbox off`` a push cannot be ruled out.

- **Engine (D-1).** The turn is ``r4 -p``'s
  (:func:`r4.companion.ui.run_headless_turn`); the worktree is the session's
  own ``WorktreeController``. This module adds no engine, scheduler or store.
- **Record (D-2).** ``<main repo>/.r4/workers/<task_id>/``:

  - ``task.json``: the inputs, created exclusively, never rewritten
  - ``task.md``: a copy of the task file
  - ``report.json``: the report (``validation`` and ``issues`` replaced by a
    later ``validate``)
  - ``patch.diff``: ``git diff <base_commit>`` of the worktree
  - ``answer.txt``, ``activity.log``: the answer, one line per tool event
  - ``validate-task.log``, ``validate-gate.log``: command output

  The schemas are ``contracts/worker/v1/``. Every report field is measured
  here (git, session events, the usage summary, exit codes) except
  ``claimed`` (``summary`` and ``handoff``), the model's own words.
- **Trust (D-3).** Autopilot with deny rules for the git verbs that move
  history (:func:`deny_rules`, read from each command's words), the sandbox
  on unless ``--sandbox off``, ``requires_review`` always true. Two measured
  backstops: ``commits_ahead`` (the worktree's own branch) and
  ``refs_changed`` (every other ref, compared before and after the turn).
  A measurement git could not take is the issue ``measure_failed``, never an
  empty change. The record is written without following a symbolic link, and
  ``--worktree`` is refused where the record would lie inside the work tree.
- **Teamwork (ADR-134).** The turn hears its time limit and messages from
  outside (``inbox.jsonl``, :mod:`r4.worker_control`), ends with a handoff
  (``claimed.handoff``, :mod:`r4.worker_handoff`), and leaves its messages in
  ``conversation.json``, from which ``--continue`` starts a later task.
- **Validation (D-4).** The task's command, then the repository's gate read
  from the base commit (``.r4/worker.json``), both through the sandbox.

Session code is imported inside functions only: ``r4 worker report`` and
``list`` read files and git, nothing else.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shlex
import signal
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from . import worker_control, worker_handoff, worktrees
from .companion.tool_selection import CODING_TOOLS
from .teams.plan.workspace import (
    _GIT_SAFE,
    GIT_TIMEOUT_SEC,
    WorkspaceError,
    _git_env,
    _git_toplevel,
)
from .teams.plan.workspace import _git as _plan_git

SCHEMA_VERSION = 1
WORKERS_DIR = Path(".r4") / "workers"
GATE_FILE = ".r4/worker.json"
WORKTREE_PREFIX = "w-"

DEFAULT_TIMEOUT_SEC = 900
HARD_DEADLINE_SEC = 30.0
#: How long the turn's leftover helpers get to stop before it is measured.
HELPER_STOP_SEC = 10.0
TASK_VALIDATE_TIMEOUT_SEC = 600
GATE_TIMEOUT_SEC = 1800
SUMMARY_CHARS = 1200

EXIT_OK = 0
EXIT_ERROR = 1
EXIT_REFUSED = 2
EXIT_VALIDATION = 3
EXIT_TIMEOUT = 124

#: ``exhausted``: the turn ended because its tool rounds ran out (2026-12-21):
#: the work is unfinished, not done and not wrong. So does a handoff that says
#: work remains. ``stopped``: ``r4 worker stop`` ended it (ADR-134).
STATUSES = ("completed", "error", "timeout", "exhausted", "stopped")

INBOX_FILE = "inbox.jsonl"
CONVERSATION_FILE = "conversation.json"
#: Written when the turn is over: from then on nobody reads the inbox.
TURN_ENDED_FILE = "turn-ended"
PROGRESS_LINES = 5

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$")
_EXIT_CODE_RE = re.compile(r"\[exit code: (-?\d+)\]")
_CONTRACT_RE = re.compile(r"\[tool_contract:\w+ ")

#: Appended to every task (ADR-120 D-5).
RULES = (
    "Rules for this task: work only inside the current directory (a git worktree of "
    "the repository). Do not commit, push, or switch branches. Do not install "
    "packages.\n\n"
    "Helpers: async_agent_spawn starts one with an empty context, so give it a complete "
    "brief. Type `explore` finds and reads things and reports back; type `review` checks "
    "your change against this task before you finish. Use one to keep bulky reading out "
    "of your own context, or for a second look at a change that is not trivial; do small "
    "work yourself. A helper works in the same directory: do not edit the files it is "
    "checking. Its result reaches you by itself, and your turn stays open while it runs, "
    "within your time.\n\n"
    "When you are done, finish with one short paragraph saying what you "
    "changed and what you checked.\n\n" + worker_handoff.INSTRUCTIONS
)

#: The tools ``RULES`` relies on: every request of a worker carries them, also
#: when the task names none of them (it seldom says "shell").
RULES_TOOLS = CODING_TOOLS | {
    "async_agent_spawn",
    "async_agent_status",
    "async_agent_message",
    "async_agent_cancel",
}

#: Before the task text of a run that continues an earlier one (ADR-134).
CONTINUED = (
    "This continues your earlier work above. The current directory is now the one to "
    "work in, and its files may have changed since: read a file again before you edit "
    "it. What to do now:"
)

#: Early, named refusals (D-3). The measurements are the backstop: a commit the
#: rules did not catch still shows as ``commits_ahead`` and ``worker_committed``,
#: any other moved ref as ``refs_changed``.
DENIED_GIT_VERBS = (
    "commit",
    "push",
    "merge",
    "rebase",
    "reset",
    "checkout",
    "switch",
    "worktree",
    "stash",
    "update-ref",
    "cherry-pick",
    "revert",
    "am",
    "pull",
    "send-pack",
)
#: Refused only in the forms that write a ref (``git branch`` alone lists).
GUARDED_GIT_VERBS = ("branch", "tag")
DENIED_TOOLS = ("worktree_enter", "worktree_exit")
RULE_SOURCE = "worker"


class WorkerError(Exception):
    """A worker command that cannot proceed; ``code`` names why, ``exit_code``
    is what the command exits with (2, "not started", unless given)."""

    def __init__(self, code: str, detail: str, exit_code: int = EXIT_REFUSED) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail
        self.exit_code = exit_code


# ── ids and the record directory ───────────────────────────────────────────


def check_id(task_id: str) -> str:
    if not _ID_RE.match(task_id or ""):
        raise WorkerError(
            "bad_id", "a task id is 1-60 letters, digits, '.', '_' or '-', not starting with one"
        )
    return task_id


def new_id(now: Optional[datetime] = None) -> str:
    """``<UTC yyyymmdd-hhmmss>-<4 hex>``."""
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d-%H%M%S")
    return f"{stamp}-{secrets.token_hex(2)}"


def repo_of(start: str | os.PathLike[str]) -> Path:
    """The main repository of ``start``; WorkerError when it is in none."""
    try:
        return worktrees.main_repo(start)
    except WorkspaceError as exc:
        raise WorkerError("not_a_git_repo", f"{start} is not in a git repository") from exc


def workers_home(repo: Path) -> Path:
    return repo / WORKERS_DIR


def record_dir(repo: Path, task_id: str) -> Path:
    return workers_home(repo) / check_id(task_id)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _dump(document: dict[str, Any]) -> str:
    return json.dumps(document, indent=1, ensure_ascii=False) + "\n"


_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_DIRECTORY = getattr(os, "O_DIRECTORY", 0)


def _open_in_record(directory: Path, name: str, flags: int) -> int:
    """A descriptor for ``name`` in the record directory. A symbolic link at
    the directory or at the name is an error (ELOOP / ENOTDIR), never
    followed: the turn's process may have planted one where it could write."""
    dir_fd = os.open(directory, os.O_RDONLY | _DIRECTORY | _NOFOLLOW)
    try:
        return os.open(name, flags | _NOFOLLOW, 0o644, dir_fd=dir_fd)
    finally:
        os.close(dir_fd)


def write_record(directory: Path, name: str, text: str) -> None:
    """Write ``name`` in the record as a NEW file put in place by a rename:
    whatever was at that name (a symbolic or hard link to a file elsewhere)
    is replaced, not written through."""
    tmp = f".{name}.tmp"
    try:
        (directory / tmp).unlink(missing_ok=True)
        fd = _open_in_record(directory, tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        # "replace": half a surrogate pair in what a tool printed must not cost
        # the report (2026-12-22).
        with os.fdopen(fd, "w", encoding="utf-8", errors="replace") as handle:
            handle.write(text)
        os.replace(directory / tmp, directory / name)
    except OSError as exc:
        raise WorkerError(
            "record_unwritable", f"{directory / name} cannot be written: {exc}", EXIT_ERROR
        ) from exc


def _record_text(directory: Path, name: str) -> str:
    """``name`` in the record, "" when absent; a link is not followed."""
    try:
        fd = _open_in_record(directory, name, os.O_RDONLY)
    except OSError:
        return ""
    with os.fdopen(fd, "r", encoding="utf-8", errors="replace", newline="") as handle:
        return handle.read()


def append_handle(directory: Path, name: str) -> Any:
    """``name`` in the record, opened for appending bytes (see
    :func:`_open_in_record`)."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND
    return os.fdopen(_open_in_record(directory, name, flags), "ab")


def create_record(repo: Path, task: dict[str, Any], task_text: str) -> Path:
    """Make ``.r4/workers/<id>/`` with ``task.json`` and ``task.md``.

    Both the directory and ``task.json`` are created exclusively: an id that
    exists is refused, a record is never overwritten (D-2)."""
    directory = record_dir(repo, task["task_id"])
    worktrees._ignore_home(repo)
    directory.parent.mkdir(parents=True, exist_ok=True)
    try:
        directory.mkdir(mode=0o700)  # it holds what the agent read
        fd = os.open(directory / "task.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError as exc:
        raise WorkerError(
            "exists", f"task {task['task_id']} exists; a re-run takes a new id"
        ) from exc
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(_dump(task))
    write_record(directory, "task.md", task_text)
    return directory


def _read(path: Path, what: str) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise WorkerError("unreadable", f"{what} cannot be read: {exc}") from exc
    if not isinstance(document, dict):
        raise WorkerError("unreadable", f"{what} is not a JSON object")
    version = document.get("schema_version")
    if version != SCHEMA_VERSION:
        raise WorkerError(
            "unknown_schema_version",
            f"{what} has schema_version {version!r}; this r4 reads {SCHEMA_VERSION}",
        )
    return document


def load_task(repo: Path, task_id: str) -> dict[str, Any]:
    directory = record_dir(repo, task_id)
    if not (directory / "task.json").is_file():
        raise WorkerError("unknown", f"no worker task {task_id}")
    return _read(directory / "task.json", f"task {task_id}")


def load_report(repo: Path, task_id: str) -> Optional[dict[str, Any]]:
    """The stored report, None while the task has none."""
    path = record_dir(repo, task_id) / "report.json"
    return _read(path, f"report {task_id}") if path.is_file() else None


def write_report(directory: Path, report: dict[str, Any]) -> None:
    write_record(directory, "report.json", _dump(report))


def pid_alive(pid: Any) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    return True


def state_of(task: dict[str, Any], report: Optional[dict[str, Any]]) -> str:
    """The report's status, else ``running`` while the recorded process is
    alive, else ``interrupted``. Derived, never stored (D-2)."""
    if report is not None:
        return str(report.get("status") or "error")
    return "running" if pid_alive(task.get("pid")) else "interrupted"


def _row(repo: Path, task_id: str) -> dict[str, Any]:
    try:
        task = load_task(repo, task_id)
        report = load_report(repo, task_id)
    except WorkerError as exc:
        return {"task_id": task_id, "state": "unreadable", "detail": exc.detail}
    done = report or {}
    return {
        "task_id": task_id,
        "state": state_of(task, report),
        "created_at": task.get("created_at"),
        "model": done.get("model") or task.get("model"),
        "seconds": done.get("seconds"),
        "modified_files": len(done.get("modified_files") or []),
        "issues": list(done.get("issues") or []),
    }


def list_tasks(repo: Path) -> list[dict[str, Any]]:
    """One row per record, oldest first."""
    home = workers_home(repo)
    if not home.is_dir():
        return []
    ids = sorted(p.name for p in home.iterdir() if (p / "task.json").is_file())
    rows = [_row(repo, task_id) for task_id in ids]
    return sorted(rows, key=lambda row: str(row.get("created_at") or ""))


# ── the task ───────────────────────────────────────────────────────────────


@dataclass
class RunOptions:
    """What ``r4 worker run`` was asked."""

    task_id: str
    task_file: str
    task_text: str
    model: Optional[str] = None
    source: Optional[str] = None
    # Asked (--effort); settled by settle_effort: the value sent, "" for none.
    effort: Optional[str] = None
    # "asked": --effort, here or in a continued task; "default": configured.
    effort_from: str = "default"
    base: str = "head"
    timeout_sec: float = DEFAULT_TIMEOUT_SEC
    validate: Optional[str] = None
    no_validate: bool = False
    sandbox: str = "on"
    worktree: Optional[str] = None
    continues: Optional[str] = None


def task_document(opts: RunOptions) -> dict[str, Any]:
    from . import __version__

    return {
        "schema_version": SCHEMA_VERSION,
        "task_id": opts.task_id,
        "created_at": _now(),
        "task_file": opts.task_file,
        "task_sha256": hashlib.sha256(opts.task_text.encode("utf-8")).hexdigest(),
        "model": opts.model,
        "source": opts.source,
        "effort": opts.effort or None,
        "effort_from": opts.effort_from,
        "base": opts.base,
        "timeout_sec": opts.timeout_sec,
        "validate": opts.validate,
        "sandbox": opts.sandbox,
        "worktree": {"path": opts.worktree, "managed": opts.worktree is None},
        "continues": opts.continues,
        "pid": os.getpid(),
        "r4_version": __version__,
    }


def _limit_text(seconds: float) -> str:
    if seconds < 60:
        return f"{seconds:g} seconds"
    return f"about {round(seconds / 60)} minutes"


def build_prompt(opts: RunOptions) -> str:
    head = f"{CONTINUED}\n\n" if opts.continues else ""
    limit = (
        f"This turn is cut off after {_limit_text(opts.timeout_sec)}: work left "
        "unfinished without a handoff is hard to pick up."
    )
    return f"{head}{opts.task_text.rstrip()}\n\n{limit}\n\n{RULES}"


def refuse_unstartable(repo: Path, opts: RunOptions) -> None:
    """Raise before anything is written: an id that exists, a base that names
    no commit, a ``--worktree`` that cannot be used (:func:`refuse_work_tree`),
    a leftover worktree (exit 2, "not started")."""
    if record_dir(repo, opts.task_id).exists():
        raise WorkerError("exists", f"task {opts.task_id} exists; a re-run takes a new id")
    prior = load_prior(repo, opts)
    if opts.worktree is not None:
        refuse_work_tree(repo, opts.worktree)
        return
    if prior is not None:
        return
    name = WORKTREE_PREFIX + opts.task_id
    if worktrees.find(repo, name) is not None:
        raise WorkerError("worktree_exists", f"worktree {name} exists (r4 worktree remove {name})")
    if opts.base not in ("head", "default"):
        try:
            worktrees.resolve_commit(repo, opts.base)
        except WorkspaceError as exc:
            raise WorkerError("bad_base", exc.detail) from exc


def _work_tree_top(path: str) -> Path:
    if not Path(path).is_dir():
        raise WorkerError("bad_worktree", f"{path} is not a directory")
    try:
        return _git_toplevel(Path(path))
    except WorkspaceError as exc:
        raise WorkerError("bad_worktree", f"{path} is not a git work tree") from exc


def _within(path: Path, root: Path) -> bool:
    real, real_root = Path(os.path.realpath(path)), Path(os.path.realpath(root))
    return real == real_root or real_root in real.parents


def refuse_work_tree(repo: Path, path: str) -> Path:
    """The top of ``--worktree PATH``, or WorkerError when it is

    - no git work tree, or one of another repository (the record would be
      written to the repository of the current directory);
    - a tree that holds the record home, i.e. the main checkout: the turn
      could then write ``.r4/workers`` (links for the command to write
      through, other tasks' reports);
    - a tree with uncommitted changes: the base is its HEAD, so they would be
      measured as the worker's own."""
    top = _work_tree_top(path)
    if os.path.realpath(repo_of(top)) != os.path.realpath(repo):
        raise WorkerError("bad_worktree", f"{path} is a work tree of another repository")
    if _within(workers_home(repo), top):
        raise WorkerError(
            "bad_worktree",
            f"{path} holds the worker records ({WORKERS_DIR}); give a linked work tree "
            "(git worktree add), or omit --worktree",
        )
    if _git(top, "status", "--porcelain").strip():
        raise WorkerError(
            "dirty_worktree",
            f"{path} has uncommitted changes, which would be counted as the worker's; "
            "commit them, or omit --worktree (the managed worktree starts from your state)",
        )
    return top


# ── continuing an earlier task (ADR-134) ───────────────────────────────────


@dataclass(frozen=True)
class Prior:
    """The task a run continues: its messages and its worktree."""

    messages: list[dict[str, Any]]
    worktree: dict[str, Any]
    #: Commits that task's own turn made: they stay the worker's.
    commits: int = 0


def conversation(session: Any, answer: str) -> list[dict[str, Any]]:
    """The turn's messages without the system prompt, closed by its answer.
    A tool call cut off in the middle gets an error result, so that the
    messages can be sent again."""
    from .companion.agent import _repair_tool_pairing

    rounds = list(getattr(getattr(session, "agent", None), "round_messages", None) or [])
    kept, _repairs = _repair_tool_pairing([m for m in rounds if m.get("role") != "system"])
    if not kept:
        return []
    return [*kept, {"role": "assistant", "content": answer or "(the turn was cut off here)"}]


def write_conversation(directory: Path, messages: list[dict[str, Any]]) -> None:
    """Best effort: a conversation that cannot be written costs the next
    attempt some reading, never this one its report."""
    document = {"schema_version": SCHEMA_VERSION, "messages": messages}
    try:
        write_record(directory, CONVERSATION_FILE, json.dumps(document, default=str) + "\n")
    except (WorkerError, ValueError, RecursionError):
        return


def _own_tree(repo: Path, task_id: str) -> tuple[str, str]:
    """``(worktree, task it continues)`` as the task's own record says; the
    worktree is "" while a run without ``--worktree`` has no report yet. A
    record that is gone says nothing."""
    try:
        task, report = load_task(repo, task_id), load_report(repo, task_id) or {}
    except WorkerError:
        return "", ""
    trees = (task.get("worktree") or {}, report.get("worktree") or {})
    path = next((str(tree["path"]) for tree in trees if tree.get("path")), "")
    return path, str(task.get("continues") or "")


def _tree_of(repo: Path, task_id: str) -> str:
    """The worktree a task works in: the one its record names, or the one made
    for the first task of its chain."""
    seen: set[str] = set()
    while True:
        path, before = _own_tree(repo, task_id)
        seen.add(task_id)
        if path or not before or before in seen:
            made = repo / worktrees.WORKTREES_DIR / f"{WORKTREE_PREFIX}{task_id}"
            return os.path.realpath(path or made)
        task_id = before


def _refuse_busy(repo: Path, task_id: str, tree: str) -> None:
    """Neither the task nor any run in the worktree ``tree`` may be running."""
    for row in list_tasks(repo):
        if row.get("state") != "running":
            continue
        if row["task_id"] == task_id or _tree_of(repo, row["task_id"]) == tree:
            raise WorkerError("running", f"task {row['task_id']} is still running")


def read_conversation(repo: Path, task_id: str) -> list[dict[str, Any]]:
    try:
        stored = json.loads(_record_text(record_dir(repo, task_id), CONVERSATION_FILE) or "{}")
    except (ValueError, RecursionError) as exc:
        raise WorkerError("unreadable", f"conversation {task_id} cannot be read") from exc
    messages = [m for m in stored.get("messages") or [] if isinstance(m, dict)]
    if not messages:
        raise WorkerError("no_conversation", f"task {task_id} left nothing to continue from")
    return messages


def _reachable(repo: Path, tree: dict[str, Any]) -> bool:
    """The worktree is there, or was removed because nothing had changed in
    it: then it is made again from its base, unless git has pruned that (a
    snapshot of uncommitted work goes with its worktree)."""
    if Path(str(tree.get("path") or "-")).is_dir():
        return True
    if not (tree.get("managed") and tree.get("removed")):
        return False
    try:
        return bool(worktrees.resolve_commit(repo, str(tree.get("base_commit") or "-")))
    except WorkspaceError:
        return False


def load_prior(repo: Path, opts: RunOptions) -> Optional[Prior]:
    """What ``--continue`` starts from; None without it. Refused: a task that
    runs, one that left no conversation, and (without ``--worktree``) one
    whose worktree is gone."""
    if opts.continues is None:
        return None
    task_id = check_id(opts.continues)
    load_task(repo, task_id)
    given = os.path.realpath(opts.worktree) if opts.worktree else ""
    _refuse_busy(repo, task_id, given or _tree_of(repo, task_id))
    messages = read_conversation(repo, task_id)
    report = load_report(repo, task_id) or {}
    tree = dict(report.get("worktree") or {})
    if opts.worktree is None and not _reachable(repo, tree):
        raise WorkerError("worktree_gone", f"the worktree of task {task_id} is gone")
    return Prior(messages, tree, int(report.get("commits_ahead") or 0))


def _continued_task(repo: Path, opts: RunOptions) -> dict[str, Any]:
    """The ``task.json`` of ``--continue``; {} without it."""
    return load_task(repo, check_id(opts.continues)) if opts.continues else {}


def _asked_effort(opts: RunOptions, continued: dict[str, Any]) -> Optional[str]:
    """``--effort``, else what the ``continued`` task was asked ("" for none);
    None when neither was asked."""
    if opts.effort is None and continued.get("effort_from") == "asked":
        return continued.get("effort") or ""
    return opts.effort


def _no_effort(asked: Optional[str], continued: dict[str, Any]) -> bool:
    """True when nothing asked, configured or recorded names an effort."""
    from .model_effort import sends_nothing

    return sends_nothing(asked) and (asked is not None or not continued.get("effort"))


def _kept_default(
    repo: Path, opts: RunOptions, continued: dict[str, Any], model: Optional[str]
) -> Optional[str]:
    """The default the ``continued`` task recorded ("" for none), when this
    turn runs on the same model and source; else None."""
    if "effort" not in continued:
        return None
    ran = load_report(repo, str(opts.continues)) or {}
    if (ran.get("model"), ran.get("source")) != (model, active_source()):
        return None
    return continued["effort"] or ""


def settle_effort(client: Any, repo: Path, opts: RunOptions) -> RunOptions:
    """``opts`` with the reasoning effort the turn will send, checked against
    the route and the model's catalog entry; refused before anything is written
    (ADR-129 D-3, D-5, D-7)."""
    from . import model_effort
    from .companion.model_resolution import resolve_initial_model
    from .errors import R4Error

    continued = _continued_task(repo, opts)
    asked = _asked_effort(opts, continued)
    opts = replace(opts, effort_from="default" if asked is None else "asked")
    if _no_effort(asked, continued):
        return replace(opts, effort="")
    try:
        model = resolve_initial_model(client, explicit=opts.model, saved=None)
        kept_default = _kept_default(repo, opts, continued, model)
        effort, notice = model_effort.effective(
            client, model or client.config.model, asked, kept_default
        )
    except (model_effort.EffortRefused, R4Error) as exc:
        kept = asked is not None and opts.effort is None
        hint = f" (kept from task {opts.continues}; give --effort)" if kept else ""
        raise WorkerError("bad_effort", f"{exc}{hint}") from exc
    if notice:
        print(f"effort: {notice}", file=sys.stderr)
    return replace(opts, effort=effort)


# ── reaching a running task (ADR-134) ──────────────────────────────────────


def read_inbox(directory: Path) -> list[dict[str, str]]:
    text = _record_text(directory, INBOX_FILE)
    # A line still being written has no newline yet: it is read next time.
    return worker_control.parse_inbox(text[: text.rfind("\n") + 1])


def send(repo: Path, task_id: str, kind: str, text: str) -> None:
    """Put one message in a running task's inbox."""
    state = state_of(load_task(repo, task_id), load_report(repo, task_id))
    if state == "running" and (record_dir(repo, task_id) / TURN_ENDED_FILE).exists():
        state = "its turn has ended, its checks run"
    if state != "running":
        raise WorkerError("not_running", f"task {task_id} is not running ({state})")
    if len(text) > worker_control.MESSAGE_CHARS:
        limit = worker_control.MESSAGE_CHARS
        raise WorkerError("too_long", f"a message is at most {limit} characters")
    line = json.dumps({"at": _now(), "kind": kind, "text": text}, ensure_ascii=False)
    with append_handle(record_dir(repo, task_id), INBOX_FILE) as handle:
        handle.write((line + "\n").encode("utf-8"))


def _age(stamp: Any) -> float:
    try:
        began = datetime.fromisoformat(str(stamp))
    except ValueError:
        return 0.0
    return max(0.0, (datetime.now(timezone.utc) - began).total_seconds())


def progress(repo: Path, task: dict[str, Any]) -> dict[str, Any]:
    """How far a running task is: its age, its limit, the time since its last
    tool event and the last events."""
    log = record_dir(repo, task["task_id"]) / "activity.log"
    age = _age(task.get("created_at"))
    try:
        lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
        idle = max(0.0, time.time() - log.stat().st_mtime)
    except OSError:
        lines, idle = [], age
    return {
        "phase": "checks" if log.with_name(TURN_ENDED_FILE).exists() else "turn",
        "seconds": round(age),
        "timeout_sec": task.get("timeout_sec"),
        "idle_sec": round(idle),
        "last": lines[-PROGRESS_LINES:],
    }


# ── measurements (git) ─────────────────────────────────────────────────────


def _git(cwd: Path, *args: str) -> str:
    return _plan_git(cwd, *args, code="git_failed")


def head_commit(path: Path) -> str:
    return _git(path, "rev-parse", "--verify", "HEAD^{commit}").strip()


def _branch(path: Path) -> str:
    try:
        return _git(path, "symbolic-ref", "--quiet", "--short", "HEAD").strip()
    except WorkspaceError:
        return ""


def _diff_stat(numstat: str) -> dict[str, int]:
    files = insertions = deletions = 0
    for line in numstat.splitlines():
        added, removed, _name = (line.split("\t", 2) + ["", ""])[:3]
        files += 1
        insertions += int(added) if added.isdigit() else 0
        deletions += int(removed) if removed.isdigit() else 0
    return {"files": files, "insertions": insertions, "deletions": deletions}


def _git_diff(path: Path, *args: str) -> str:
    """``git diff <args>`` as text. Bytes that are not UTF-8 are replaced, so
    a changed file in another encoding is still measured: a strict decode
    would lose the whole diff and report that nothing was modified."""
    argv = ["git", *_GIT_SAFE, "-C", str(path), "-c", "core.quotepath=false"]
    argv += ["diff", "--no-color", "--no-ext-diff", *args]
    try:
        done = subprocess.run(  # noqa: S603 - a fixed git command
            argv,
            capture_output=True,
            timeout=GIT_TIMEOUT_SEC,
            stdin=subprocess.DEVNULL,
            env=_git_env(),
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise WorkspaceError("git_failed", f"git diff: {exc}") from exc
    if done.returncode != 0:
        detail = done.stderr.decode("utf-8", errors="replace").strip()
        raise WorkspaceError("git_failed", detail[-200:] or "git diff failed")
    return done.stdout.decode("utf-8", errors="replace")


def empty_measurement() -> dict[str, Any]:
    return {
        "modified_files": [],
        "diff_stat": {"files": 0, "insertions": 0, "deletions": 0},
        "patch": "",
        "patch_sha256": hashlib.sha256(b"").hexdigest(),
        "commits_ahead": 0,
        "measure_error": "",
    }


def _status_files(path: Path) -> list[str]:
    """What ``git status`` lists as changed against HEAD; [] when that fails too."""
    try:
        out = _git(path, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all")
    except WorkspaceError:
        return []
    return sorted({entry[3:] for entry in out.split("\0") if len(entry) > 3})


def failed_measurement(path: Path, detail: str) -> dict[str, Any]:
    """The measurement when git could not take it: ``measure_error`` says
    why, ``modified_files`` is the ``git status`` fallback, the patch is
    empty. Never to be read as "nothing was modified"."""
    files = _status_files(path) if path.is_dir() else []
    return {**empty_measurement(), "modified_files": files, "measure_error": detail or "failed"}


def measure(path: Path, base_commit: str) -> dict[str, Any]:
    """What the worktree holds beyond ``base_commit``: committed or not,
    untracked files included (``git add -A -N`` records the intent only)."""
    if not base_commit:
        return empty_measurement()
    _git(path, "add", "-A", "-N")
    patch = _git_diff(path, base_commit)
    names = _git_diff(path, "--name-only", base_commit)
    return {
        "modified_files": [line for line in names.splitlines() if line.strip()],
        "diff_stat": _diff_stat(_git_diff(path, "--numstat", base_commit)),
        "patch": patch,
        "patch_sha256": hashlib.sha256(patch.encode("utf-8")).hexdigest(),
        "commits_ahead": int(_git(path, "rev-list", "--count", f"{base_commit}..HEAD").strip()),
        "measure_error": "",
    }


def measure_safely(path: str, base_commit: str) -> dict[str, Any]:
    """:func:`measure`, or :func:`failed_measurement` when git cannot read the
    worktree (it is gone, or holds something ``git add`` refuses, such as an
    embedded repository without a commit). Empty only when no worktree was
    entered (``path`` is "")."""
    if not path:
        return empty_measurement()
    if not Path(path).is_dir():
        return failed_measurement(Path(path), "the worktree is gone")
    try:
        return measure(Path(path), base_commit)
    except WorkspaceError as exc:
        return failed_measurement(Path(path), exc.detail)
    except ValueError as exc:
        return failed_measurement(Path(path), str(exc))


#: Refs other runs make and drop while a turn runs: sibling worktrees'
#: branches and snapshots. Their appearing or going is not this worker's.
_SIBLING_REFS = (f"refs/heads/{worktrees.BRANCH_PREFIX}/", f"{worktrees.SNAPSHOT_REF}/")


def ref_snapshot(path: Path) -> dict[str, str]:
    """Every ref of the repository and what it points at, plus ``HEAD``: the
    branch the work tree is on ("" when detached)."""
    out = _git(path, "for-each-ref", "--format=%(refname) %(objectname)")
    refs = dict(line.split(" ", 1) for line in out.splitlines() if " " in line)
    refs["HEAD"] = _branch(path)
    return refs


def _ref_moved(name: str, old: Optional[str], new: Optional[str]) -> bool:
    if old == new:
        return False
    came_or_went = old is None or new is None
    return not (came_or_went and name.startswith(_SIBLING_REFS))


def refs_changed(before: dict[str, str], after: dict[str, str], own_branch: str) -> list[str]:
    """The refs that differ between two snapshots, the work tree's own branch
    apart (``commits_ahead`` measures it). A worker has no reason to move
    any; a name here is its doing or somebody else's during the turn."""
    own = f"refs/heads/{own_branch}" if own_branch else ""
    names = sorted(set(before) | set(after))
    return [n for n in names if n != own and _ref_moved(n, before.get(n), after.get(n))]


# ── the session's side ─────────────────────────────────────────────────────


def _is_tool_error(kind: str, text: str) -> bool:
    if kind == "error":
        return True
    if kind != "tool_result":
        return False
    code = _EXIT_CODE_RE.search(text)
    failed = code is not None and code.group(1) != "0"
    return failed or bool(_CONTRACT_RE.search(text)) or text.startswith("Error")


class ActivityRecorder:
    """Counts the turn's tool events and writes ``activity.log``."""

    def __init__(self, log_path: Path) -> None:
        self._path = log_path
        append_handle(log_path.parent, log_path.name).close()
        self._lock = threading.Lock()
        self.tool_calls = 0
        self.tool_errors = 0
        self.tool_blocked = 0

    def __call__(self, event: Any) -> None:
        kind = str(getattr(getattr(event, "event_type", None), "value", "") or "")
        data = getattr(event, "data", None) or {}
        text = str(data.get("result") or getattr(event, "message", "") or "")
        with self._lock:
            self.tool_calls += kind == "tool_call"
            self.tool_blocked += kind == "tool_blocked"
            self.tool_errors += _is_tool_error(kind, text)
            self._log(event)

    def _log(self, event: Any) -> None:
        from .companion.ui import _headless_event_line

        line = _headless_event_line(event)
        if not line:
            return
        try:
            with append_handle(self._path.parent, self._path.name) as handle:
                handle.write((line + "\n").encode("utf-8"))
        except OSError:
            pass

    def counts(self) -> dict[str, int]:
        return {
            "tool_calls": int(self.tool_calls),
            "tool_errors": int(self.tool_errors),
            "tool_blocked": int(self.tool_blocked),
        }


#: Programs whose arguments are command lines (``bash -c 'git push'``).
_SHELLS = frozenset({"sh", "bash", "zsh", "dash", "ksh", "eval"})
#: git's global options that take the next word as their value.
_GIT_VALUE_OPTIONS = frozenset(
    {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"}
)
_BRANCH_WRITES = frozenset({"--force", "--delete", "--move", "--copy"})
_BRANCH_WRITE_LETTERS = frozenset("fdDmMcC")
_TAG_READS = frozenset({"-l", "--list", "-n", "--contains", "--points-at", "--merged", "-v"})


def _words(segment: str) -> list[str]:
    """The words of one simple command, grouping characters stripped
    (``(git push)``, ``{ git push; }``, a command substitution)."""
    try:
        words = shlex.split(segment)
    except ValueError:
        words = segment.split()
    return [word.lstrip("({`$").rstrip(")}`") for word in words]


def _after_global_options(words: list[str]) -> list[str]:
    """``words`` (what follows ``git``) from the verb on."""
    index = 0
    while index < len(words) and words[index].startswith("-"):
        index += 2 if words[index] in _GIT_VALUE_OPTIONS else 1
    return words[index:]


def _git_calls_in(words: list[str]) -> list[list[str]]:
    """The git invocations among ``words``: the first word named ``git``
    wherever it stands (after ``env``, ``command``, as an absolute path, …),
    or the scripts handed to a shell (``bash -c 'git push'``)."""
    for index, word in enumerate(words):
        name = os.path.basename(word)
        if name == "git":
            return [_after_global_options(words[index + 1 :])]
        if name in _SHELLS:
            return [call for script in words[index + 1 :] for call in git_calls(script)]
    return []


def git_calls(command: str) -> list[list[str]]:
    """``[verb, *arguments]`` of every git invocation in a shell command line.

    Best effort, and it errs towards finding one: ``echo git push`` counts.
    A variable (``$g push``), an alias (``git -c alias.x=push x``) or another
    program that runs git is not seen; the measurements are the backstop."""
    from .companion.permission_rules import _segments

    calls = [call for segment in _segments(command) for call in _git_calls_in(_words(segment))]
    return [call for call in calls if call]


def _short_flags(word: str) -> set[str]:
    return set(word[1:]) if word.startswith("-") and not word.startswith("--") else set()


def _branch_writes(arguments: list[str]) -> bool:
    """``git branch`` in a form that moves, renames or deletes a branch."""
    return any(
        word in _BRANCH_WRITES or _BRANCH_WRITE_LETTERS & _short_flags(word) for word in arguments
    )


def _tag_writes(arguments: list[str]) -> bool:
    """``git tag`` with arguments that do not just list."""
    return bool(arguments) and not any(word in _TAG_READS for word in arguments)


_GUARDS = {"branch": _branch_writes, "tag": _tag_writes}


def denied_git_verbs(command: str) -> set[str]:
    """The denied verbs ``command`` would run."""
    found: set[str] = set()
    for verb, *arguments in git_calls(command):
        guard = _GUARDS.get(verb)
        if verb in DENIED_GIT_VERBS or (guard is not None and guard(arguments)):
            found.add(verb)
    return found


def _git_verb_rule(verb: str) -> Any:
    from .companion.permission_rules import _SHELL_TOOLS, PermissionRule

    class GitVerbRule(PermissionRule):
        """Deny ``git <verb>`` wherever it stands in a shell command: after
        git's global options, behind a wrapper, as an absolute path. A plain
        prefix rule (``git commit``) misses ``git -C . commit``."""

        def matches(self, tool_name: str, arguments: dict[str, Any]) -> bool:
            if tool_name not in _SHELL_TOOLS:
                return False
            return verb in denied_git_verbs(str(arguments.get("command") or ""))

    return GitVerbRule("deny", "shell_exec", f"git {verb}", RULE_SOURCE, f"shell_exec(git {verb})")


def deny_rules() -> list[Any]:
    from .companion.permission_rules import PermissionRule

    shell = [_git_verb_rule(verb) for verb in (*DENIED_GIT_VERBS, *GUARDED_GIT_VERBS)]
    tools = [PermissionRule("deny", name, "", RULE_SOURCE, name) for name in DENIED_TOOLS]
    return shell + tools


def add_deny_rules(session: Any) -> None:
    """After the worktree is entered: a rebind reloads the rule files."""
    from .companion.permission_rules import RuleSet

    permissions = session.permissions
    if permissions.ruleset is None:
        permissions.ruleset = RuleSet([])
    for rule in deny_rules():
        permissions.ruleset.add(rule)


def _enter_prior(session: Any, tree: dict[str, Any]) -> dict[str, Any]:
    """The worktree of the task this run continues. Its first base stays the
    base, so the report measures the whole change, not only the new part."""
    path = str(tree["path"])
    if tree.get("managed"):
        base = str(tree["base_commit"])
        # From the main checkout: inside another r4 worktree a new one starts
        # from that one's state instead of ``base``.
        os.chdir(worktrees.main_repo(Path.cwd()))
        entered = session.worktree.enter(Path(path).name, base=base, source="worker")
        if not entered.get("ok"):
            raise WorkerError("worktree_failed", str(entered.get("message") or "not entered"))
    else:
        os.chdir(path)
        session.rebind_workspace()
    return {key: tree.get(key) for key in ("path", "branch", "base_commit", "managed")}


def enter_workspace(
    session: Any, opts: RunOptions, prior: Optional[Prior] = None
) -> dict[str, Any]:
    """Put the session in its worktree; ``{path, branch, base_commit, managed}``.

    Managed (default): the session's own controller makes
    ``.r4/worktrees/w-<id>`` on branch ``r4/w-<id>``. ``--worktree PATH``:
    no worktree is made, the process changes into ``PATH``, whose HEAD is the
    base (:func:`refuse_work_tree` has refused a tree with uncommitted work)."""
    if opts.worktree is not None:
        top = _work_tree_top(opts.worktree)
        os.chdir(top)
        session.rebind_workspace()
        return {
            "path": str(top),
            "branch": _branch(top),
            "base_commit": head_commit(top),
            "managed": False,
        }
    if prior is not None:
        return _enter_prior(session, prior.worktree)
    result = session.worktree.enter(WORKTREE_PREFIX + opts.task_id, base=opts.base, source="worker")
    if not result.get("ok"):
        raise WorkerError("worktree_failed", str(result.get("message") or "worktree not entered"))
    row = result["worktree"]
    return {
        "path": row["path"],
        "branch": row["branch"],
        "base_commit": row["base"],
        "managed": True,
    }


def _usage(session: Any) -> dict[str, int]:
    summary = getattr(session, "usage_summary", None)
    names = ("llm_calls", "prompt_tokens", "completion_tokens", "total_tokens", "estimated_calls")
    return {name: int(getattr(summary, name, 0) or 0) for name in names}


def _sent_effort(session: Any) -> Optional[str]:
    """The reasoning effort the turn's requests carried at its end; None when
    none was set or the server refused the field."""
    agent = getattr(session, "agent", None)
    return agent.sent_reasoning_effort() if agent is not None else None


def _sandbox(session: Any, asked: str) -> dict[str, str]:
    if session is None:
        return {"mode": asked, "backend": ""}
    from .companion.ui.sandbox_bridge import sandbox_state

    state = sandbox_state(session)
    return {"mode": str(state.get("mode") or "off"), "backend": str(state.get("backend") or "")}


def active_source() -> Optional[str]:
    """The source the process resolved (``--source`` set ``R4_SOURCE``)."""
    try:
        from .source import resolve_active_source

        source = resolve_active_source(None)
    except Exception:  # noqa: BLE001 - an unreadable store names no source
        return None
    return getattr(source, "name", None)


# ── validation (D-4) ───────────────────────────────────────────────────────


@dataclass(frozen=True)
class Check:
    name: str
    command: str
    timeout_sec: float
    refused: str = ""


def _gate_document(path: Path, base_commit: str) -> Optional[dict[str, Any]]:
    """``.r4/worker.json`` as the BASE commit has it (never the worktree's
    copy: a worker cannot edit its own gate); None when the base has none."""
    try:
        text = _git(path, "show", f"{base_commit}:{GATE_FILE}")
    except WorkspaceError:
        return None
    try:
        document = json.loads(text)
    except ValueError:
        return {}
    return document if isinstance(document, dict) else {}


def gate_check(path: Path, base_commit: str, modified_files: list[str]) -> Optional[Check]:
    """The repository's gate, None when the base commit declares none. A file
    this r4 cannot read is a refused check, never a skipped one."""
    document = _gate_document(path, base_commit)
    if document is None:
        return None
    found = document.get("gate")
    gate: dict[str, Any] = found if isinstance(found, dict) else {}
    command = gate.get("command")
    if document.get("schema_version") != SCHEMA_VERSION or not isinstance(command, str):
        return Check("gate", "", 0, f"{GATE_FILE} at the base commit is not a version 1 gate file")
    timeout = gate.get("timeout_sec")
    seconds = float(timeout) if isinstance(timeout, (int, float)) and timeout > 0 else 0.0
    files = " ".join(shlex.quote(name) for name in modified_files)
    return Check("gate", command.replace("{files}", files), seconds or GATE_TIMEOUT_SEC)


def planned_checks(
    task: dict[str, Any], path: Path, base_commit: str, modified_files: list[str]
) -> list[Check]:
    checks: list[Check] = []
    command = task.get("validate")
    if isinstance(command, str) and command.strip():
        checks.append(Check("task", command, TASK_VALIDATE_TIMEOUT_SEC))
    gate = gate_check(path, base_commit, modified_files) if base_commit else None
    return checks + ([gate] if gate is not None else [])


def _entry(check: Check) -> dict[str, Any]:
    return {
        "name": check.name,
        "command": check.command,
        "ran": False,
        "passed": False,
        "exit_code": None,
        "seconds": 0.0,
        "log": f"validate-{check.name}.log",
        "refused": check.refused,
    }


def skipped_entries(checks: list[Check]) -> list[dict[str, Any]]:
    """The planned checks, none run (``--no-validate``, or the turn failed)."""
    return [_entry(check) for check in checks]


def validation_sandbox(mode: str, path: Path) -> Any:
    """The sandbox the checks run under: the task's setting, the worktree as
    the one write root (the checks run the untrusted diff)."""
    from .companion.sandbox import SandboxContext, make_sandbox_setting, safe_user_policy
    from .companion.web_access import ambient_web_access

    setting = make_sandbox_setting(mode, source="flag")
    return SandboxContext(
        setting=lambda: setting,
        web_access=ambient_web_access,
        workspace_root=str(path),
        user_policy=safe_user_policy(None),
        cwd_writable=False,
    )


def _kill_group(process: "subprocess.Popen[bytes]") -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except OSError:
        process.kill()
    process.wait()


def _spawn(spec: Any, cwd: Path, log_path: Path, timeout_sec: float) -> int:
    """The command's exit code; 124 when it ran out of time."""
    with append_handle(log_path.parent, log_path.name) as log:
        process = subprocess.Popen(  # noqa: S603 - the command is the task's own, sandboxed
            spec.argv,
            shell=spec.shell,
            env=spec.env,
            cwd=str(cwd),
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            return process.wait(timeout=timeout_sec)
        except subprocess.TimeoutExpired:
            _kill_group(process)
            return EXIT_TIMEOUT


def _run_check(directory: Path, check: Check, cwd: Path, context: Any) -> dict[str, Any]:
    from .companion.sandbox import SandboxError, pin_sandbox, wrap_spawn

    entry = _entry(check)
    log_path = directory / entry["log"]
    write_record(directory, entry["log"], "")
    if not check.refused:
        try:
            with pin_sandbox(context):
                spec = wrap_spawn(
                    ["bash", "-c", check.command], shell=False, cwd=str(cwd), env=dict(os.environ)
                )
        except SandboxError as exc:
            entry["refused"] = f"{exc.code}: {exc.reason}"
    if entry["refused"]:
        write_record(directory, entry["log"], f"not run: {entry['refused']}\n")
        return entry
    started = time.monotonic()
    code = _spawn(spec, cwd, log_path, check.timeout_sec)
    entry.update(ran=True, passed=code == 0, exit_code=code)
    entry["seconds"] = round(time.monotonic() - started, 1)
    return entry


def run_checks(
    directory: Path, checks: list[Check], path: Path, sandbox: str
) -> list[dict[str, Any]]:
    if not checks:
        return []
    context = validation_sandbox(sandbox, path)
    try:
        return [_run_check(directory, check, path, context) for check in checks]
    finally:
        context.close()


def validation_failed(validation: list[dict[str, Any]]) -> bool:
    """A command that ran and failed, or one that could not be started."""
    return any((v.get("ran") and not v.get("passed")) or v.get("refused") for v in validation)


# ── the report ─────────────────────────────────────────────────────────────


def _unfinished_issues(report: dict[str, Any]) -> dict[str, bool]:
    """Why an ``exhausted`` turn did not finish (``unfinished``; a report from
    before 2026-12-22 has none and ran out of rounds)."""
    why = report.get("unfinished") or "rounds"
    exhausted = report.get("status") == "exhausted"
    codes = {"rounds_exhausted": "rounds", "time_exhausted": "time", "work_remains": "handoff"}
    return {code: exhausted and why == cause for code, cause in codes.items()}


def issues_for(
    report: dict[str, Any], *, patch_changed: bool = False, measure_error: str = ""
) -> list[str]:
    """The issue codes of a report (computed, D-2). ``measure_error``: why a
    later measurement (``report``, ``validate``) failed, "" when it did not."""
    unmeasured = bool(report.get("measure_error") or measure_error)
    found = {
        "turn_error": report.get("status") == "error",
        "timeout": report.get("status") == "timeout",
        **_unfinished_issues(report),
        "stopped": report.get("status") == "stopped",
        "measure_failed": unmeasured,
        "no_files_modified": not (unmeasured or report.get("modified_files")),
        "worker_committed": int(report.get("commits_ahead") or 0) > 0,
        "refs_changed": bool(report.get("refs_changed")),
        "validation_failed": validation_failed(report.get("validation") or []),
        "sandbox_off": (report.get("sandbox") or {}).get("mode") != "on",
        "patch_changed": patch_changed,
    }
    return [code for code, present in found.items() if present]


def exit_code_for(report: dict[str, Any]) -> int:
    """``run``'s exit code (D-4)."""
    status = str(report.get("status"))
    if status != "completed":
        return EXIT_TIMEOUT if status == "timeout" else EXIT_ERROR
    if report.get("measure_error"):
        return EXIT_ERROR
    return EXIT_VALIDATION if validation_failed(report.get("validation") or []) else EXIT_OK


def validate_exit_code(report: dict[str, Any]) -> int:
    """``validate``'s exit code: 1 when the change could not be measured, 2
    when nothing ran or was refused."""
    validation = report.get("validation") or []
    if "measure_failed" in (report.get("issues") or []):
        return EXIT_ERROR
    if validation_failed(validation):
        return EXIT_VALIDATION
    return EXIT_OK if any(v.get("ran") for v in validation) else EXIT_REFUSED


def _reissue(report: dict[str, Any], now: dict[str, Any]) -> None:
    """Recompute ``issues`` against ``now``, the worktree measured again: a
    patch that differs is ``patch_changed``, a measurement that failed is
    ``measure_failed`` (whether the patch changed is then not known)."""
    error = str(now.get("measure_error") or "")
    changed = not error and now["patch_sha256"] != report.get("patch_sha256")
    report["issues"] = issues_for(report, patch_changed=changed, measure_error=error)


def _show_measure_error(report: dict[str, Any], now: dict[str, Any]) -> None:
    """Why the measurement failed, in the document handed back (not stored)."""
    report["measure_error"] = report.get("measure_error") or now.get("measure_error") or ""


def current_report(repo: Path, task_id: str) -> dict[str, Any]:
    """What ``r4 worker report`` shows: the stored report with
    ``patch_changed`` recomputed, or the derived state of a task without one."""
    task = load_task(repo, task_id)
    report = load_report(repo, task_id)
    if report is None:
        state = state_of(task, None)
        return {
            "schema_version": SCHEMA_VERSION,
            "task_id": task_id,
            "status": state,
            **({"progress": progress(repo, task)} if state == "running" else {}),
            "requires_review": True,
        }
    tree = report.get("worktree") or {}
    path = str(tree.get("path") or "")
    if not path or not Path(path).is_dir():
        report["issues"] = issues_for(report)
        return report
    now = measure_safely(path, str(tree.get("base_commit") or ""))
    _reissue(report, now)
    _show_measure_error(report, now)
    return report


def validate_task(repo: Path, task_id: str) -> dict[str, Any]:
    """Run the task's command and the gate on the worktree as it is now and
    store the result in the report (``validation`` and ``issues`` only)."""
    task = load_task(repo, task_id)
    report = load_report(repo, task_id)
    if report is None:
        raise WorkerError("no_report", f"task {task_id} is {state_of(task, None)}: no report yet")
    tree = report.get("worktree") or {}
    path, base = Path(str(tree.get("path") or "")), str(tree.get("base_commit") or "")
    if not tree.get("path") or not path.is_dir():
        raise WorkerError("worktree_gone", f"the worktree of task {task_id} is gone")
    now = measure_safely(str(path), base)
    checks = planned_checks(task, path, base, now["modified_files"])
    sandbox = str(task.get("sandbox") or "on")
    report["validation"] = run_checks(record_dir(repo, task_id), checks, path, sandbox)
    _reissue(report, now)
    write_report(record_dir(repo, task_id), report)
    _show_measure_error(report, now)
    return report


# ── run ────────────────────────────────────────────────────────────────────


@dataclass
class _Turn:
    """One worker turn: what it produced and what it touched."""

    opts: RunOptions
    recorder: ActivityRecorder
    cancel: Any
    control: worker_control.TurnControl
    prior: Optional[Prior] = None
    session: Any = None
    worktree: dict[str, Any] = field(default_factory=dict)
    refs_before: Optional[dict[str, str]] = None
    head_before: str = ""
    answer: str = ""
    error: str = ""
    timed_out: bool = False
    hard: bool = False
    helper_left: bool = False

    def before_send(self, session: Any) -> None:
        self.session = session
        self.worktree = enter_workspace(session, self.opts, self.prior)
        self.refs_before = ref_snapshot(Path(self.worktree["path"]))
        self.head_before = head_commit(Path(self.worktree["path"]))
        add_deny_rules(session)
        session.metadata["worker"] = {
            "schema_version": SCHEMA_VERSION,
            "task_id": self.opts.task_id,
        }
        session.name = f"worker:{self.opts.task_id}"
        session.agent.on_event(self.recorder)
        if self.opts.effort_from == "asked":
            session.agent.reasoning_effort = self.opts.effort or ""
        else:
            session.agent.settle_default_effort(self.opts.effort or "")
        session.agent.needed_tools = RULES_TOOLS
        session.agent.turn_control = self.control
        session.agent.prior_rounds = list(self.prior.messages) if self.prior else []
        session._turn_cancel = self.cancel

    def run(self, client: Any) -> None:
        from .companion.ui import run_headless_turn

        try:
            self.answer, _session = run_headless_turn(
                client,
                build_prompt(self.opts),
                session_id=None,
                model=self.opts.model,
                skill=None,
                system=None,
                allow_all_tools=True,
                mode=None,
                sandbox=self.opts.sandbox,
                before_send=self.before_send,
            )
        except BaseException as exc:  # noqa: BLE001 - every failure becomes the report's status
            self.error = f"{type(exc).__name__}: {exc}"

    def _stopped(self) -> bool:
        """The agent loop ended the turn. The text alone does not tell: the
        model usually writes the closing checkpoint itself (2026-12-22)."""
        from .companion.agent import ROUND_CHECKPOINT_PREFIX

        agent = getattr(self.session, "agent", None)
        flagged = getattr(agent, "stopped_by_guard", False) is True
        return flagged or self.answer.startswith(ROUND_CHECKPOINT_PREFIX)

    def claimed(self) -> dict[str, Any]:
        """The model's own words: its closing text and its handoff."""
        summary, handoff = worker_handoff.split(self.answer or self.error)
        return {"summary": summary[-SUMMARY_CHARS:], "handoff": handoff}

    def unfinished(self) -> Optional[str]:
        """Why the work is not done: ``time`` or ``rounds`` ended the turn, or
        the worker says that work remains (``handoff``); None when it is."""
        if self._stopped():
            return "time" if self.control.closed else "rounds"
        handoff = self.claimed()["handoff"] or {}
        return "handoff" if handoff.get("state") == "partial" else None

    def status(self) -> str:
        if self.control.stopping:
            return "stopped"
        if self.timed_out:
            return "timeout"
        if self.error:
            return "error"
        return "exhausted" if self.unfinished() else "completed"


def _await_turn(turn: _Turn, client: Any, directory: Path) -> None:
    """Run the turn on its own thread and hand it what arrives in the inbox.
    At its deadline (the timeout, or a ``stop``) the turn is asked to stop
    (its cancellation token); :data:`HARD_DEADLINE_SEC` later it is given up on
    (``hard``) and the caller reports without it (D-1)."""
    thread = threading.Thread(target=turn.run, args=(client,), name="r4-worker-turn", daemon=True)
    turn.control.start()
    thread.start()
    while thread.is_alive() and not turn.control.expired():
        turn.control.feed(read_inbox(directory))
        thread.join(turn.control.wait_sec())
    if not thread.is_alive():
        return
    turn.timed_out = True
    turn.cancel.request()
    thread.join(HARD_DEADLINE_SEC)
    turn.hard = thread.is_alive()


def _stop_helpers(turn: _Turn) -> None:
    """Helpers the turn left running must not touch the tree that is measured:
    the cancel kills their commands. One that does not end in time makes the
    turn ``hard`` and its measurement void (:func:`_measured`)."""
    turn.cancel.request()
    pool = getattr(getattr(turn.session, "agent", None), "_async_pool", None)
    if pool is not None and not turn.hard:
        turn.helper_left = turn.hard = not pool.wait_idle(HELPER_STOP_SEC)


def _end_turn(turn: _Turn, directory: Path) -> None:
    """Close the inbox; what came too late for the turn is still reported."""
    _stop_helpers(turn)
    write_record(directory, TURN_ENDED_FILE, _now() + "\n")
    turn.control.note_late(read_inbox(directory))


def _measured(turn: _Turn) -> dict[str, Any]:
    """The change in the worktree; none while a helper may still write to it."""
    path = turn.worktree.get("path") or ""
    if path and turn.helper_left:
        return failed_measurement(Path(path), "a helper of the turn is still running")
    return measure_safely(path, turn.worktree.get("base_commit", ""))


def _own_commits(turn: _Turn, measured: dict[str, Any]) -> None:
    """Count the workers' commits only: in a continued worktree the caller may
    have committed the earlier part (the diff keeps the first base). Never
    more than there are: the first part's commits may be in another tree."""
    path, head = Path(turn.worktree.get("path") or "-"), turn.head_before
    if turn.prior is None or measured["measure_error"] or not head:
        return
    count = _git(path, "rev-list", "--count", f"{head}..HEAD")
    theirs = turn.prior.commits + int(count.strip())
    measured["commits_ahead"] = min(measured["commits_ahead"], theirs)


def _leave(turn: _Turn, origin: str) -> bool:
    """Back to where the command started; True when the (unchanged, managed)
    worktree was removed, as a session's end does (ADR-108)."""
    removed = False
    controller = getattr(turn.session, "worktree", None)
    if not turn.hard and controller is not None and controller.worktree is not None:
        removed = bool(controller.exit(action="remove", source="worker").get("removed"))
    try:
        os.chdir(origin)
    except OSError:
        pass
    return removed


def _validation(
    turn: _Turn, directory: Path, task: dict[str, Any], measured: dict[str, Any]
) -> list[dict[str, Any]]:
    path, base = turn.worktree.get("path") or "", turn.worktree.get("base_commit") or ""
    if not path:
        return []
    checks = planned_checks(task, Path(path), base, measured["modified_files"])
    if turn.opts.no_validate or turn.helper_left or turn.status() != "completed":
        return skipped_entries(checks)
    return run_checks(directory, checks, Path(path), turn.opts.sandbox)


def _measure_refs(turn: _Turn, report: dict[str, Any]) -> None:
    """Set ``refs_changed``: the refs the turn and its checks moved
    (:func:`refs_changed`). A snapshot git cannot take now is a failed
    measurement."""
    path = Path(turn.worktree.get("path") or "")
    if turn.refs_before is None or report["measure_error"]:
        return
    try:
        after = ref_snapshot(path)
    except WorkspaceError as exc:
        report["measure_error"] = f"refs: {exc.detail}"
        return
    own = turn.worktree.get("branch") or ""
    report["refs_changed"] = refs_changed(turn.refs_before, after, own)


def _report(turn: _Turn, started: tuple[str, float], measured: dict[str, Any]) -> dict[str, Any]:
    session = turn.session
    report: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "task_id": turn.opts.task_id,
        "status": turn.status(),
        "unfinished": turn.unfinished() if turn.status() == "exhausted" else None,
        "exit_code": EXIT_OK,
        "started_at": started[0],
        "ended_at": _now(),
        "seconds": round(time.monotonic() - started[1], 1),
        "model": getattr(getattr(session, "agent", None), "model", None),
        "source": active_source(),
        "effort": _sent_effort(session),
        "session_id": getattr(session, "session_id", None),
        "worktree": {
            "path": turn.worktree.get("path") or "",
            "branch": turn.worktree.get("branch") or "",
            "base_commit": turn.worktree.get("base_commit") or "",
            "managed": bool(turn.worktree.get("managed", turn.opts.worktree is None)),
            "removed": False,
        },
        "continues": turn.opts.continues,
        "messages": list(turn.control.received),
        "sandbox": _sandbox(session, turn.opts.sandbox),
        **{key: value for key, value in measured.items() if key != "patch"},
        "refs_changed": [],
        **turn.recorder.counts(),
        "usage": _usage(session),
        "validation": [],
        "issues": [],
        "claimed": turn.claimed(),
        "requires_review": True,
    }
    return report


def run_task(client: Any, repo: Path, opts: RunOptions) -> tuple[dict[str, Any], bool]:
    """Run one task; ``(report, hard)``. ``hard`` is True when the turn was
    still running 30 s after its timeout, or a helper of it after
    :data:`HELPER_STOP_SEC`: the caller must end the process."""
    from .companion.cancellation import TurnCancellation

    refuse_unstartable(repo, opts)
    prior = load_prior(repo, opts)
    opts = settle_effort(client, repo, opts)
    task = task_document(opts)
    directory = create_record(repo, task, opts.task_text)
    origin = os.getcwd()
    started = (_now(), time.monotonic())
    turn = _Turn(
        opts,
        ActivityRecorder(directory / "activity.log"),
        TurnCancellation(),
        worker_control.TurnControl(opts.timeout_sec),
        prior,
    )
    _await_turn(turn, client, directory)
    _end_turn(turn, directory)
    measured = _measured(turn)
    _own_commits(turn, measured)
    report = _report(turn, started, measured)
    report["validation"] = _validation(turn, directory, task, measured)
    _measure_refs(turn, report)
    report["worktree"]["removed"] = _leave(turn, origin)
    report["issues"] = issues_for(report)
    report["exit_code"] = exit_code_for(report)
    write_record(directory, "answer.txt", turn.answer or turn.error)
    write_record(directory, "patch.diff", measured["patch"])
    write_conversation(directory, conversation(turn.session, turn.answer))
    write_report(directory, report)
    return report, turn.hard
