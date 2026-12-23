"""The git commands the supervisor itself runs.

Only these: fetch, worktree add/remove, add, commit, a plain (never forced)
push, and a fast-forward of its own idle checkout. No reset, restore, stash
or rebase (AGENTS.md rule 7).
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Mapping
from pathlib import Path

from .shell import Result, Runner

LOG = logging.getLogger("autodev")
_SAID: set[str] = set()


def _say_once(text: str) -> None:
    """A refusal said every tick would bury the journal; say each one once."""
    if text not in _SAID:
        _SAID.add(text)
        LOG.warning(text)


#: The line's identity for hooks that must know a commit is unattended.
COMMIT_ENV: Mapping[str, str] = {"AUTODEV": "1", "GIT_TERMINAL_PROMPT": "0"}


class Git:
    def __init__(self, runner: Runner) -> None:
        self._runner = runner
        self._lock = threading.Lock()

    def run(
        self, cwd: Path, *args: str, timeout: float = 300, env: Mapping[str, str] | None = None
    ) -> Result:
        return self._runner.run(["git", *args], cwd=cwd, timeout=timeout, env=env)

    def _locked(self, cwd: Path, *args: str, timeout: float = 300) -> Result:
        """Commands that write the shared git directory run one at a time."""
        with self._lock:
            return self.run(cwd, *args, timeout=timeout)

    def fetch(self, repo_dir: Path, remote: str) -> Result:
        return self._locked(repo_dir, "fetch", "--prune", remote, timeout=600)

    def rev(self, cwd: Path, ref: str) -> str:
        done = self.run(cwd, "rev-parse", "--verify", f"{ref}^{{commit}}")
        return done.out.strip() if done.ok else ""

    def worktree_add(self, repo_dir: Path, path: Path, branch: str, start: str) -> Result:
        """A new work tree on ``branch`` at ``start``. ``-B``: a local branch
        left by an interrupted attempt is moved, never a remote one."""
        path.parent.mkdir(parents=True, exist_ok=True)
        return self._locked(repo_dir, "worktree", "add", "-B", branch, str(path), start)

    def worktree_remove(self, repo_dir: Path, path: Path, branch: str) -> None:
        self._locked(repo_dir, "worktree", "remove", "--force", str(path))
        self._locked(repo_dir, "worktree", "prune")
        self._locked(repo_dir, "branch", "-D", branch)

    def commit(
        self, worktree: Path, files: list[str], message: str, env: Mapping[str, str] | None = None
    ) -> Result:
        """Stage the named paths, then a plain commit: the hooks run, with
        ``env`` added to theirs."""
        staged = self.run(worktree, "add", "-A", "--", *files)
        if not staged.ok:
            return staged
        hooks = {**COMMIT_ENV, **(env or {})}
        return self.run(worktree, "commit", "-m", message, timeout=3600, env=hooks)

    def push(
        self, worktree: Path, remote: str, branch: str, env: Mapping[str, str] | None = None
    ) -> Result:
        """Never forced; a hook that refuses the push is obeyed."""
        target = f"HEAD:refs/heads/{branch}"
        hooks = {**COMMIT_ENV, **(env or {})}
        return self.run(worktree, "push", remote, target, timeout=900, env=hooks)

    def fast_forward(self, checkout: Path, remote: str, base: str) -> bool:
        """Move the supervisor's own idle checkout to the remote base. True
        when HEAD moved. A checkout with local changes or on another branch
        stays, and the journal says why, once.

        A submodule checked out at another commit than the one recorded is
        not a local change: after the move, initialised submodules are put at
        the recorded commits. 2026-12-21: the parent's ``umrs`` pointer moved,
        the checkout's submodule stayed at the old one, and the line waited
        four hours, silently, for a restart its own check refused."""
        refusal = self._ff_refusal(checkout, base)
        if refusal:
            _say_once(f"{checkout} not moved to {remote}/{base}: {refusal}")
            return False
        before = self.rev(checkout, "HEAD")
        self._locked(checkout, "merge", "--ff-only", f"{remote}/{base}")
        moved = self.rev(checkout, "HEAD") != before
        if moved:
            self._locked(checkout, "submodule", "update", timeout=600)
        return moved

    def _ff_refusal(self, checkout: Path, base: str) -> str:
        """Why the checkout may not be moved; "" when it may."""
        if self.run(checkout, "symbolic-ref", "--short", "HEAD").out.strip() != base:
            return f"it is not on {base}"
        status = ("status", "--porcelain", "-uno", "--ignore-submodules=all")
        changed = " ".join(self.run(checkout, *status).out.split())
        return f"it has local changes: {changed[:200]}" if changed else ""

    def tree_id(self, checkout: Path, path: str, ref: str = "HEAD") -> str:
        done = self.run(checkout, "rev-parse", f"{ref}:{path}")
        return done.out.strip() if done.ok else ""
