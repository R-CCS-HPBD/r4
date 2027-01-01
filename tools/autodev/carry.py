"""Work kept between the attempts of one task (ADR-126 D-4, amended 2026-12-15).

A failed attempt used to be thrown away whole: the next one started from an
empty tree and wrote the same change again (task 1145 wrote one 80-line change
three times; two others lost 94 and 549 lines to a time limit). Now the change
of a failed attempt is kept as a patch in the state directory and put back
into the next attempt's work tree.

`r4 worker` only takes a clean tree, so the patch goes back as one scratch
commit (git plumbing: no hook, no author work). That commit never leaves the
machine: before the real commit the branch is put back on its base and the
whole change is committed once, plainly, through the hooks.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from .gitops import Git

#: The same failure this many times running means the kept work is the
#: problem: the next attempt starts from an empty tree.
SAME_FAILURE_LIMIT = 2
#: Work that was cut off is not wrong, and work a reviewer sent back needs the
#: correction, not a new start (2026-12-23: seven reviews of #3587 named seven
#: different faults, and its change was thrown away twice). So is work that
#: passed its check and has findings of the gate left (2026-12-25), and work
#: whose review did not run: that says nothing about the work (2026-12-29,
#: #4883: a gateway error and a reviewer without a verdict, one after the
#: other, threw away a change that had passed its check and the gate).
KEPT_ON = frozenset(
    {
        *("timeout", "exhausted", "stopped", "work_remains"),
        *("review_rejected", "gate_failed", "commit_refused", "reviewer_not_run"),
    }
)
KEPT_ON_LIMIT = 6


@dataclass(frozen=True)
class Kept:
    files: tuple[str, ...]
    code: str
    streak: int


def checkpoint(git: Git, tree: Path) -> bool:
    """Make the staged change the tree's HEAD without running a hook."""
    written = git.run(tree, "write-tree")
    made = (
        git.run(tree, "commit-tree", written.out.strip(), "-p", "HEAD", "-m", "autodev checkpoint")
        if written.ok
        else written
    )
    return made.ok and git.run(tree, "update-ref", "HEAD", made.out.strip()).ok


def uncheckpoint(git: Git, tree: Path, base: str) -> bool:
    """Put the branch and the index back on ``base``; the files stay."""
    return git.run(tree, "update-ref", "HEAD", base).ok and git.run(tree, "read-tree", base).ok


def patch_of(git: Git, tree: Path, base: str, files: list[str]) -> str:
    """The whole change of ``files`` against ``base``, "" when git refuses."""
    if not (base and files and git.run(tree, "add", "-A", "--", *files).ok):
        return ""
    found = git.run(tree, "diff", "--cached", "--binary", base, "--", *files)
    return found.out if found.ok else ""


def live(git: Git, tree: Path, base: str, files: list[str]) -> list[str]:
    """The files git can stage: there now, or there in ``base``. A file an
    earlier attempt added and a later one removed is neither."""
    return [
        name
        for name in files
        if (tree / name).exists() or git.run(tree, "cat-file", "-e", f"{base}:{name}").ok
    ]


def snapshot(git: Git, tree: Path, base: str, files: list[str], message: str) -> str:
    """A commit of ``files`` as they are now, on top of ``base``, made with an
    index of its own: the tree, its index and its branch do not change. It is
    what a reviewer reads while the gate still runs. "" when git refuses."""
    env = {"GIT_INDEX_FILE": str(tree.with_name(tree.name + ".review-index"))}
    try:
        staged = git.run(tree, "read-tree", base, env=env).ok and (
            git.run(tree, "add", "-A", "--", *live(git, tree, base, files), env=env).ok
        )
        written = git.run(tree, "write-tree", env=env) if staged else None
        if written is None or not written.ok:
            return ""
        made = git.run(tree, "commit-tree", written.out.strip(), "-p", base, "-m", message)
        return made.out.strip() if made.ok else ""
    finally:
        Path(env["GIT_INDEX_FILE"]).unlink(missing_ok=True)


def same_tree(git: Git, tree: Path, one: str, other: str) -> bool:
    """True when two commits hold the same files."""
    ids = [git.run(tree, "rev-parse", "--verify", f"{ref}^{{tree}}") for ref in (one, other)]
    return all(found.ok for found in ids) and ids[0].out.strip() == ids[1].out.strip()


def stat_of(patch: str) -> tuple[int, int]:
    """Added and removed lines of a patch."""
    lines = patch.splitlines()
    added = sum(1 for line in lines if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in lines if line.startswith("-") and not line.startswith("---"))
    return added, removed


def tree_base(git: Git, tree: Path) -> str:
    """The commit a work tree started from: HEAD, or its parent when HEAD is
    the scratch commit that put kept work back (:func:`checkpoint`)."""
    said = git.run(tree, "log", "-1", "--format=%s").out.strip()
    return git.rev(tree, "HEAD~1" if said == "autodev checkpoint" else "HEAD")


def scratch(name: str) -> bool:
    """True for the agent's own records and scratch in the work tree: never
    part of a change. 2026-12-29, #5096: a worker pointed pytest's temporary
    directory at ``.r4-tmp-5096/``; its 306 files were counted, shown to the
    reviewer and the change refused as overgrown."""
    return name.startswith((".r4", "autodev-"))


def work_files(git: Git, tree: Path, base: str) -> list[str]:
    """The files a running attempt changed so far: tracked changes against
    ``base`` and new files, but not the agent's own records."""
    changed = git.run(tree, "diff", "--name-only", base).out.split()
    fresh = git.run(tree, "ls-files", "--others", "--exclude-standard").out.split()
    return sorted(name for name in {*changed, *fresh} if not scratch(name))


class Carry:
    """The kept work of one task in one repository."""

    def __init__(self, state_dir: Path, repo: str, issue: int) -> None:
        home = state_dir / "carry"
        self.patch, self.meta = home / f"{repo}-{issue}.patch", home / f"{repo}-{issue}.json"
        self.left_by = state_dir / "left-by" / f"{repo}-{issue}"

    def kept(self) -> Kept | None:
        try:
            data = json.loads(self.meta.read_text(encoding="utf-8"))
            files = tuple(str(name) for name in data["files"])
            found = Kept(files, str(data["code"]), int(data["streak"]))
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return found if self.patch.is_file() and files else None

    def text(self) -> str:
        """The kept change as a patch, "" when nothing is kept."""
        try:
            return self.patch.read_text(encoding="utf-8") if self.kept() else ""
        except (OSError, ValueError):
            return ""

    def drop(self) -> None:
        self.patch.unlink(missing_ok=True)
        self.meta.unlink(missing_ok=True)
        self.left_by.unlink(missing_ok=True)

    def sign(self, attempt: str, on_branch: bool) -> None:
        """The next attempt starts from exactly what ``attempt`` left: its kept
        patch, its pushed commit (``on_branch``: of the pull request), or an
        unchanged tree."""
        self.left_by.parent.mkdir(parents=True, exist_ok=True)
        self.left_by.write_text(f"{attempt} {on_branch}", encoding="utf-8")

    def left(self, attempt: str, on_branch: bool) -> bool:
        """True when this start is what ``attempt`` left (:meth:`sign`)."""
        try:
            return self.left_by.read_text(encoding="utf-8") == f"{attempt} {on_branch}"
        except OSError:
            return False

    def save(self, git: Git, tree: Path, base: str, files: list[str], code: str) -> bool:
        """Keep the change for the next attempt. False, with nothing kept,
        when there is no change or the same failure came back."""
        before = self.kept()
        streak = before.streak + 1 if before and before.code == code else 1
        limit = KEPT_ON_LIMIT if code in KEPT_ON else SAME_FAILURE_LIMIT
        patch = patch_of(git, tree, base, files) if streak < limit else ""
        if not patch.strip():
            self.drop()
            return False
        self.patch.parent.mkdir(parents=True, exist_ok=True)
        self.patch.write_text(patch if patch.endswith("\n") else patch + "\n", encoding="utf-8")
        self.meta.write_text(
            json.dumps({"files": sorted(files), "code": code, "streak": streak}), encoding="utf-8"
        )
        return True

    def restore(self, git: Git, tree: Path) -> tuple[str, ...]:
        """Put the kept change into ``tree`` as its HEAD. The files it
        covers, or () when nothing is kept or it no longer applies."""
        found = self.kept()
        if found is None:
            return ()
        applied = git.run(tree, "apply", "--index", "--whitespace=nowarn", str(self.patch))
        if applied.ok and checkpoint(git, tree):
            return found.files
        self.drop()
        return ()


def salvage(git: Git, tree: Path, kept: Carry, attempt: str, on_branch: bool) -> bool:
    """Keep what a still running attempt changed so far, because the line is
    about to restart under it (drain limit, 2026-12-28): the next attempt goes
    on from it. False when there is nothing, or nothing could be kept."""
    base = tree_base(git, tree)
    files = work_files(git, tree, base)
    saved = bool(files) and kept.save(git, tree, base, files, "stopped")
    if saved:
        kept.sign(attempt, on_branch)
    return saved
