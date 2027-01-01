"""Work-level git worktrees, modeled on Claude Code's (ADR-108 D-2, W1b).

One mechanism for every level. W1b serves the session; teamup and loops come
in W4, and the ADR-092 plan workspaces fold in after that.

- **Where.** A worktree lives at ``<main repo>/.r4/worktrees/<id>`` on
  branch ``r4/<id>``. The directories are flat: no worktree sits inside
  another's. The hierarchy is in the registry (``parent``) and the branch path.
- **Base.**
  - A worktree made from inside another one is based on that one's HEAD.
    Its uncommitted work (tracked and untracked, ``.gitignore`` honoured) is
    first saved as a snapshot commit on ``refs/r4/snap/<id>``, built with a
    temporary index, so the user's index and branch never move. A child sees
    what its parent sees.
  - At the top level the base is HEAD, the default branch with
    ``base="default"``, or any other commit-ish given as ``base`` (ADR-120
    D-1, the worker's ``--base``).
- **Safety.**
  - The user's checkout is never stashed, reset or written.
  - git runs with hooks off and without inherited ``GIT_*`` variables (the
    plan workspace runner).
  - Submodules are initialised in the new worktree, best effort: a failure is
    reported, not fatal.
- **Lifecycle.**
  - :func:`remove` refuses a worktree that has children, and one with changes
    unless ``discard=True``.
  - :func:`clean` removes unchanged, childless ones.
  - "Changed" means uncommitted edits, commits beyond the base, or knowledge
    that levels started in the worktree may have proposed (:attr:`Worktree.projects`).
  - :func:`merge_branch` merges the branch for the person; what happens to the
    knowledge is :mod:`r4.level_knowledge` (D-5).

The registry is ``.r4/worktrees/registry.json`` in the main repository. That
directory is git-ignored through ``.git/info/exclude``, so nothing is added
to the user's tracked files.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shlex
import subprocess
import tempfile
import time
import uuid
from contextlib import contextmanager
from dataclasses import MISSING, asdict, dataclass, field
from pathlib import Path
from typing import Any, Iterator, Optional

from .auth import LOCK_SEC, LoginBusy, file_lock
from .scopes import level_segment
from .teams.plan.workspace import (
    _GIT_SAFE,
    GIT_TIMEOUT_SEC,
    WorkspaceError,
    _git,
    _git_env,
    _git_quiet,
    _git_toplevel,
)

logger = logging.getLogger(__name__)

WORKTREES_DIR = Path(".r4") / "worktrees"
REGISTRY_NAME = "registry.json"
BRANCH_PREFIX = "r4"
SNAPSHOT_REF = "refs/r4/snap"
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
#: Reflog messages of commits made on the branch, and of a rebase that ended.
_COMMITTED = re.compile(r"^(commit|cherry-pick|revert|am)\b")
_REBASED = re.compile(r"\(finish\): .* onto ([0-9a-f]{40,64})$")

__all__ = [
    "Worktree",
    "WorkspaceError",
    "check_removable",
    "clean",
    "create",
    "current",
    "find",
    "is_changed",
    "is_merged",
    "knowledge_scope",
    "list_worktrees",
    "main_repo",
    "merge_branch",
    "record_level",
    "remove",
    "resolve_commit",
    "settle",
]


@dataclass
class Worktree:
    """One registered worktree."""

    id: str
    path: str
    branch: str
    base: str
    parent: str = ""
    owner: str = ""
    level: str = "session"
    snapshot_ref: str = ""
    created_at: float = field(default_factory=time.time)
    #: The worktree's own scope, and the ``[project, server URL]`` pairs in which
    #: a level (a loop, a team run) started beneath it may have proposals.
    scope: str = ""
    projects: list[list[str]] = field(default_factory=list)
    #: The commit of the branch that ``merge_branch`` merged last.
    merged: str = ""

    def record(self) -> dict[str, Any]:
        return asdict(self)


# ── the repository ─────────────────────────────────────────────────────────


def main_repo(start: str | os.PathLike[str]) -> Path:
    """The main working tree of the repository ``start`` is in (also when
    ``start`` is inside one of its linked worktrees)."""
    top = _git_toplevel(Path(start))
    common = _git(
        top, "rev-parse", "--path-format=absolute", "--git-common-dir", code="not_a_git_repo"
    )
    common_dir = Path(common.strip())
    # Absorbed submodules keep their main checkout in core.worktree, relative
    # to the common git directory (which is .git/modules/<name>, not .git).
    checkout = _git(
        top,
        "config",
        "--file",
        str(common_dir / "config"),
        "--get",
        "--default",
        "",
        "core.worktree",
        code="not_a_git_repo",
    ).strip()
    if checkout:
        return (common_dir / checkout).resolve()
    return common_dir.parent if common_dir.name == ".git" else top


def _home(repo: Path) -> Path:
    return repo / WORKTREES_DIR


def _registry_path(repo: Path) -> Path:
    return _home(repo) / REGISTRY_NAME


def _decode_row(row: object) -> Worktree:
    if not isinstance(row, dict):
        raise WorkspaceError("registry_invalid", "worktree registry records must be JSON objects")
    fields = Worktree.__dataclass_fields__
    values = {key: value for key, value in row.items() if key in fields}
    missing = [
        name
        for name, definition in fields.items()
        if definition.default is MISSING
        and definition.default_factory is MISSING
        and name not in values
    ]
    if missing:
        names = ", ".join(missing)
        raise WorkspaceError(
            "registry_invalid", f"worktree registry record is missing required fields: {names}"
        )
    return Worktree(**values)


def _load(repo: Path) -> list[Worktree]:
    try:
        rows = json.loads(_registry_path(repo).read_text())
    except FileNotFoundError:
        return []
    except OSError as error:
        raise WorkspaceError(
            "registry_unreadable", "worktree registry could not be read"
        ) from error
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise WorkspaceError("registry_invalid", "worktree registry is not valid JSON") from error
    if not isinstance(rows, list):
        raise WorkspaceError("registry_invalid", "worktree registry must contain a JSON array")
    return [_decode_row(row) for row in rows]


def _save(repo: Path, rows: list[Worktree]) -> None:
    home = _home(repo)
    home.mkdir(parents=True, exist_ok=True)
    tmp = home / f".{REGISTRY_NAME}.tmp"
    tmp.write_text(json.dumps([r.record() for r in rows], indent=2))
    tmp.replace(_registry_path(repo))


@contextmanager
def _registry(repo: Path) -> Iterator[list[Worktree]]:
    """The rows, to change in place: saved at the end, and held against other
    r4 processes and threads meanwhile. Keep it short."""
    _home(repo).mkdir(parents=True, exist_ok=True)
    try:
        with file_lock(_home(repo) / f".{REGISTRY_NAME}.lock", LOCK_SEC):
            rows = _load(repo)
            yield rows
            _save(repo, rows)
    except LoginBusy as exc:
        raise WorkspaceError(
            "registry_busy", "another r4 process holds the worktree registry: try again"
        ) from exc


def _ignore_home(repo: Path) -> None:
    """Keep ``.r4/`` out of ``git status`` via ``info/exclude`` (untracked)."""
    exclude = Path(_git(repo, "rev-parse", "--git-path", "info/exclude", code="git_failed").strip())
    exclude = exclude if exclude.is_absolute() else repo / exclude
    line = "/.r4/"
    try:
        text = exclude.read_text() if exclude.exists() else ""
    except OSError:
        return
    if line not in text.splitlines():
        exclude.parent.mkdir(parents=True, exist_ok=True)
        exclude.write_text(text + ("" if text.endswith("\n") or not text else "\n") + line + "\n")


# ── queries ────────────────────────────────────────────────────────────────


def list_worktrees(start: str | os.PathLike[str]) -> list[Worktree]:
    """Every registered worktree of ``start``'s repository."""
    return _load(main_repo(start))


def find(start: str | os.PathLike[str], wt_id: str) -> Optional[Worktree]:
    return next((w for w in list_worktrees(start) if w.id == wt_id), None)


def current(start: str | os.PathLike[str]) -> Optional[Worktree]:
    """The registered worktree ``start`` is inside, if any."""
    here = Path(os.path.realpath(start))
    for wt in list_worktrees(start):
        root = Path(os.path.realpath(wt.path))
        if here == root or root in here.parents:
            return wt
    return None


def is_changed(wt: Worktree) -> bool:
    """Uncommitted edits, commits beyond its base, or proposed knowledge."""
    return bool(wt.projects) or _files_changed(wt)


def _uncommitted(wt: Worktree) -> bool:
    path = Path(wt.path)
    return path.is_dir() and bool(_git(path, "status", "--porcelain", code="git_failed").strip())


def _files_changed(wt: Worktree) -> bool:
    path = Path(wt.path)
    if not path.is_dir():
        return False
    if _uncommitted(wt):
        return True
    ahead = _git(path, "rev-list", "--count", f"{wt.base}..HEAD", code="git_failed").strip()
    return ahead not in ("", "0")


# ── its knowledge, and its merge ───────────────────────────────────────────


def knowledge_scope(start: str | os.PathLike[str]) -> str:
    """The scope of the worktree ``start`` is inside; "" outside any.

    A level started there opens beneath it, so what it proposes belongs to the
    branch (:func:`record_level` notes that it did)."""
    here = current(start)
    if here is None or here.scope:
        return here.scope if here else ""
    scope = ""
    with _registry(main_repo(start)) as rows:
        for wt in _lineage(rows, here.id):
            if not wt.scope:
                segment = level_segment(f"wt-{uuid.uuid4().hex[:8]}", wt.id)
                wt.scope = f"{scope}/{segment}" if scope else segment
            scope = wt.scope
    return scope


def record_level(start: str | os.PathLike[str], path: str, project: str, server: str) -> None:
    """Note that a level opened at ``path``: the worktree it is beneath, and
    those that one was made from, may hold its proposals from now on."""
    with _registry(main_repo(start)) as rows:
        for wt in rows:
            held = [project, server]
            if wt.scope and path.startswith(f"{wt.scope}/") and held not in wt.projects:
                wt.projects = sorted([*wt.projects, held])


def settle(start: str | os.PathLike[str], scope: str, project: str, server: str) -> None:
    """Nothing proposed in ``scope`` waits any more: its worktree, if it still
    exists, no longer counts as holding knowledge of the project."""
    if not any(wt.scope == scope and wt.projects for wt in list_worktrees(start)):
        return
    with _registry(main_repo(start)) as rows:
        for wt in rows:
            if wt.scope == scope:
                wt.projects = [held for held in wt.projects if held != [project, server]]


def _lineage(rows: list[Worktree], wt_id: str) -> list[Worktree]:
    """The worktree and those it was made from, the outermost first."""
    by_id = {r.id: r for r in rows}
    line: list[Worktree] = []
    wt = by_id.pop(wt_id, None)
    while wt is not None:
        line.insert(0, wt)
        wt = by_id.pop(wt.parent, None)
    return line


def _target(start: str | os.PathLike[str], wt: Worktree) -> Path:
    """The checkout ``wt`` merges into: that of the worktree it was made from,
    else the one ``start`` is in (the main one from inside a worktree)."""
    parent = find(start, wt.parent) if wt.parent else None
    if parent is not None:
        return Path(parent.path)
    return main_repo(start) if current(start) is not None else _git_toplevel(Path(start))


def _known(start: str | os.PathLike[str], wt_id: str) -> Worktree:
    wt = find(start, wt_id)
    if wt is None:
        raise WorkspaceError("unknown", f"no worktree {wt_id}")
    return wt


def is_merged(start: str | os.PathLike[str], wt: Worktree) -> bool:
    """The branch, as it is now, was merged: by :func:`merge_branch`, or by
    hand into what is checked out. A branch that only took in the commits of
    another one was not: git shows both alike, the branch's reflog does not."""
    target = _target(start, wt)
    try:
        tip = resolve_commit(target, wt.branch)
    except WorkspaceError:
        return False  # the person deleted the branch
    if _git_quiet(target, "merge-base", "--is-ancestor", tip, "HEAD"):
        return tip == wt.merged or _has_own_commits(target, wt, tip)
    return tip == wt.merged and _on_another_branch(target, wt, tip)


def _on_another_branch(target: Path, wt: Worktree, tip: str) -> bool:
    """False again when the person undid the merge."""
    refs = _git(
        target,
        "for-each-ref",
        "--format=%(refname)",
        "--contains",
        tip,
        "refs/heads",
        code="git_failed",
    )
    return any(ref != f"refs/heads/{wt.branch}" for ref in refs.split())


def _has_own_commits(target: Path, wt: Worktree, tip: str) -> bool:
    """A commit since the base was made on the branch itself."""
    new = set(_git(target, "rev-list", f"{wt.base}..{tip}", code="git_failed").split())
    try:
        log = _git(
            target,
            "reflog",
            "show",
            "--format=%H %gs",
            f"refs/heads/{wt.branch}",
            code="no_reflog",
        )
    except WorkspaceError:
        return False
    entries = (line.partition(" ") for line in log.splitlines())
    return any(commit in new and _made_here(commit, what) for commit, _, what in entries)


def _made_here(commit: str, what: str) -> bool:
    """``what`` (a reflog message) made ``commit``, not only moved to it."""
    rebased = _REBASED.search(what)
    return bool(_COMMITTED.match(what)) or bool(rebased and rebased.group(1) != commit)


def merge_branch(start: str | os.PathLike[str], wt_id: str) -> tuple[Worktree, str]:
    """Merge the worktree's branch where it was made from; ``(worktree, line)``.

    A conflict is left in the checkout, as ``git merge`` leaves it, and
    raised (WorkspaceError ``merge_failed``)."""
    wt = _known(start, wt_id)
    if _uncommitted(wt):
        raise WorkspaceError(
            "uncommitted", f"worktree {wt_id} has uncommitted changes: commit them there first"
        )
    target = _target(start, wt)
    before, tip = resolve_commit(target, "HEAD"), resolve_commit(target, wt.branch)
    # No time limit: a merge that is killed leaves git's index.lock behind.
    merged = _exec(target, _git_env(), "merge", "--no-edit", wt.branch, timeout=None)
    if merged.returncode != 0:
        detail = " ".join((merged.stderr or merged.stdout).split())[:300]
        raise WorkspaceError("merge_failed", _merge_problem(target, wt, detail))
    _record_merge(start, wt_id, tip)
    done = "is already merged into" if resolve_commit(target, "HEAD") == before else "merged into"
    return wt, f"{wt.branch} {done} {target}"


def _record_merge(start: str | os.PathLike[str], wt_id: str, tip: str) -> None:
    """Never fails: git has merged, and the person must hear that."""
    try:
        with _registry(main_repo(start)) as rows:
            for wt in rows:
                wt.merged = tip if wt.id == wt_id else wt.merged
    except (WorkspaceError, OSError) as exc:
        logger.warning("merge of worktree %s not recorded: %s", wt_id, exc)


def _merge_problem(target: Path, wt: Worktree, detail: str) -> str:
    files = _git(target, "diff", "--name-only", "--diff-filter=U", code="git_failed").split("\n")
    named = ", ".join(name for name in files if name)
    if not named:
        return f"git did not merge {wt.branch} into {target}: {detail}"
    return (
        f"{wt.branch} conflicts in {target}: {named}. Resolve and commit there "
        f"(or git merge --abort), then run r4 worktree merge {wt.id} again"
    )


def _children(rows: list[Worktree], wt_id: str) -> list[Worktree]:
    return [r for r in rows if r.parent == wt_id]


# ── create ─────────────────────────────────────────────────────────────────


def _check_name(name: str) -> str:
    if not _NAME_RE.match(name or ""):
        raise WorkspaceError("bad_name", "use 1-64 letters, digits, '.', '_' or '-'")
    return name


def _default_branch(repo: Path) -> str:
    """``origin/HEAD``'s branch when known, else HEAD."""
    try:
        ref = _git(repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD", code="no_default")
    except WorkspaceError:
        return "HEAD"
    return ref.strip() or "HEAD"


def _snapshot(top: Path, wt_id: str) -> tuple[str, str]:
    """``(commit, ref)`` of ``top``'s working state on top of HEAD, made
    with a temporary index; ``(HEAD, "")`` when nothing is uncommitted."""
    head = _git(top, "rev-parse", "--verify", "HEAD^{commit}", code="no_commit").strip()
    if not _git(top, "status", "--porcelain", code="git_failed").strip():
        return head, ""
    with tempfile.TemporaryDirectory(prefix="r4-snap-") as tmp:
        env = {**_git_env(), "GIT_INDEX_FILE": str(Path(tmp) / "index")}
        _run(top, env, "read-tree", "HEAD")
        _run(top, env, "add", "-A")
        tree = _run(top, env, "write-tree").strip()
    message = f"r4 snapshot for worktree {wt_id}"
    commit = _git(
        top, "commit-tree", tree, "-p", head, "-m", message, code="snapshot_failed"
    ).strip()
    ref = f"{SNAPSHOT_REF}/{wt_id}"
    _git(top, "update-ref", ref, commit, code="snapshot_failed")
    return commit, ref


def _exec(
    cwd: Path, env: dict[str, str], *args: str, timeout: float | None = GIT_TIMEOUT_SEC
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *_GIT_SAFE, "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        env=env,
        check=False,
    )


def _run(cwd: Path, env: dict[str, str], *args: str) -> str:
    """git with a custom environment (the temporary index)."""
    done = _exec(cwd, env, *args)
    if done.returncode != 0:
        detail = (done.stderr or done.stdout).strip().splitlines()
        raise WorkspaceError("snapshot_failed", (detail[-1] if detail else "git failed")[:200])
    return done.stdout


def _base_of(start: Path, repo: Path, wt_id: str, base: str) -> tuple[str, str, str]:
    """``(commit, snapshot ref, parent id)`` for a new worktree."""
    parent = current(start)
    if parent is not None:
        commit, ref = _snapshot(Path(parent.path), wt_id)
        return commit, ref, parent.id
    if base == "default":
        return resolve_commit(repo, _default_branch(repo)), "", ""
    if base and base != "head":
        # ADR-120 D-1: any commit-ish (``r4 worker run --base REF``).
        return resolve_commit(repo, base), "", ""
    commit, ref = _snapshot(_git_toplevel(start), wt_id)
    return commit, ref, ""


def resolve_commit(repo: Path, ref: str) -> str:
    """The commit ``ref`` names; WorkspaceError ``no_commit`` when it names none."""
    if ref.startswith("-"):
        raise WorkspaceError("no_commit", f"not a commit: {ref}")
    try:
        commit = _git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}", code="no_commit")
    except WorkspaceError as exc:
        raise WorkspaceError("no_commit", f"not a commit: {ref}") from exc
    return commit.strip()


def _init_submodules(path: Path) -> str:
    """Best effort; the warning text when it failed, else ""."""
    if not (path / ".gitmodules").exists():
        return ""
    if _git_quiet(path, "submodule", "update", "--init", "--recursive"):
        return ""
    return "submodules were not initialised (run `git submodule update --init` in the worktree)"


def create(
    start: str | os.PathLike[str],
    name: str,
    *,
    owner: str = "",
    level: str = "session",
    base: str = "head",
) -> tuple[Worktree, str]:
    """Make and register worktree ``name``; ``(worktree, warning)``."""
    wt_id = _check_name(name)
    start_path = Path(os.path.realpath(start))
    repo = main_repo(start_path)
    if any(r.id == wt_id for r in _load(repo)):
        raise WorkspaceError("exists", f"worktree {wt_id} exists (/worktree {wt_id} enters it)")
    commit, snap_ref, parent_id = _base_of(start_path, repo, wt_id, base)
    path = _home(repo) / wt_id
    branch = f"{BRANCH_PREFIX}/{wt_id}"
    _ignore_home(repo)
    path.parent.mkdir(parents=True, exist_ok=True)
    _git(repo, "worktree", "add", "-b", branch, str(path), commit, code="worktree_failed")
    wt = Worktree(wt_id, str(path), branch, commit, parent_id, owner, level, snap_ref)
    with _registry(repo) as rows:
        rows.append(wt)
    return wt, _init_submodules(path)


# ── remove / clean ─────────────────────────────────────────────────────────


def _removable(rows: list[Worktree], wt_id: str, *, discard: bool) -> Worktree:
    """The worktree ``wt_id`` when it may go; WorkspaceError naming why not."""
    wt = next((r for r in rows if r.id == wt_id), None)
    if wt is None:
        raise WorkspaceError("unknown", f"no worktree {wt_id}")
    if _children(rows, wt_id):
        raise WorkspaceError("has_children", f"worktree {wt_id} has worktrees made from it")
    if discard or not is_changed(wt):
        return wt
    if _files_changed(wt):
        raise WorkspaceError("changed", f"worktree {wt_id} has changes (keep it, or discard)")
    raise WorkspaceError(
        "changed",
        f"worktree {wt_id} may hold knowledge proposed in it "
        f"(r4 worktree merge {wt_id} passes it on, or discard)",
    )


def check_removable(
    start: str | os.PathLike[str], wt_id: str, *, discard: bool = False
) -> Worktree:
    """The worktree when :func:`remove` may remove it; nothing is changed."""
    repo = main_repo(start)
    wt = _removable(_load(repo), wt_id, discard=discard)
    if _locked(repo, wt):
        raise WorkspaceError(
            "locked",
            f"worktree {wt_id} is locked, and git does not remove it "
            f"(git worktree unlock {shlex.quote(wt.path)})",
        )
    return wt


def _locked(repo: Path, wt: Worktree) -> bool:
    """``git worktree lock`` holds it, also when its directory is away."""
    path = os.path.realpath(wt.path)
    listed = _git(repo, "worktree", "list", "--porcelain", code="git_failed").split("\n\n")
    blocks = [block.strip().splitlines() for block in listed if block.strip()]
    return any(
        os.path.realpath(lines[0].removeprefix("worktree ")) == path
        and any(line.split(" ")[0] == "locked" for line in lines[1:])
        for lines in blocks
    )


def remove(start: str | os.PathLike[str], wt_id: str, *, discard: bool = False) -> Worktree:
    """Remove worktree ``wt_id``, its branch and its snapshot ref.

    Refused while it has children, or when it has changes and not
    ``discard`` (keep it, merge it, or discard it explicitly)."""
    repo = main_repo(start)
    wt = check_removable(repo, wt_id, discard=discard)
    if not _git_quiet(repo, "worktree", "remove", "--force", wt.path):
        raise WorkspaceError("remove_failed", f"git could not remove worktree {wt_id}")
    _git_quiet(repo, "worktree", "prune")
    _git_quiet(repo, "branch", "-D", wt.branch)
    if wt.snapshot_ref:
        _git_quiet(repo, "update-ref", "-d", wt.snapshot_ref)
    with _registry(repo) as rows:
        rows[:] = [r for r in rows if r.id != wt_id]
    return wt


def _next_clean_leaf(
    rows: list[Worktree], keep: frozenset[str], failed: set[str]
) -> Optional[Worktree]:
    return next(
        (
            r
            for r in rows
            if r.id not in keep
            and r.id not in failed
            and not _children(rows, r.id)
            and not is_changed(r)
        ),
        None,
    )


def _clean_plan(start: str | os.PathLike[str], keep: frozenset[str]) -> list[str]:
    """Return the leaf-first cleanup plan without changing the worktrees."""
    rows = list_worktrees(start)
    planned: list[str] = []
    while True:
        leaf = _next_clean_leaf(rows, keep, set())
        if leaf is None:
            return planned
        planned.append(leaf.id)
        rows = [row for row in rows if row.id != leaf.id]


def clean(
    start: str | os.PathLike[str],
    *,
    keep: frozenset[str] = frozenset(),
    dry_run: bool = False,
) -> list[str]:
    """Remove every unchanged, childless worktree not in ``keep``; their ids.

    Leaves come first, so a parent whose only children were unchanged goes
    in the same call. A failed leaf is skipped for the rest of this sweep;
    the first failure is raised after the other eligible leaves are tried.
    With ``dry_run``, return the same plan without removing anything."""
    if dry_run:
        return _clean_plan(start, keep)
    removed: list[str] = []
    failed: set[str] = set()
    first_error: WorkspaceError | None = None
    while True:
        rows = list_worktrees(start)
        leaf = _next_clean_leaf(rows, keep, failed)
        if leaf is None:
            if first_error is not None:
                raise first_error
            return removed
        try:
            remove(start, leaf.id)
        except WorkspaceError as error:
            failed.add(leaf.id)
            if first_error is None:
                first_error = error
        else:
            removed.append(leaf.id)
