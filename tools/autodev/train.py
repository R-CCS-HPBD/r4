"""The merge train (ADR-130): what the line merges is tested on the current base first.

Two pull requests can each pass on their own branch and fail together on the
base (2026-12-19: tasks 2254 and 2253, no file in common, four tests red on
main). With a train the line merges up to ``train_size`` ready pull requests
onto the current base on a branch of its own, opens a draft pull request of
that branch so that CI runs on it, and merges the members, each pinned to the
head that was tested, only when it is green and nothing moved meanwhile.

The train keeps no state of its own: the train pull request's body says on
which base commit it was built and which heads it holds, so a restart of the
line loses nothing. The functions here read and write that record; the
supervisor does the rest.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

#: The label on a train pull request, for people reading the list.
LABEL = "autodev:train"
#: Says on the list that nothing is asked of a person: a train was marked
#: ready for review by hand on 2026-12-19, and the maintainer asked whether
#: they had to merge one.
TITLE = "autodev train (test only, do not merge): "
#: Train branches. Outside the line's task branches, so that a train is never
#: tended, counted or closed as a task's pull request.
BRANCH = "autodev-train/"

_RECORD_RE = re.compile(r"<!-- autodev:train base=([\w.-]+) members=([\w@,.-]*) -->")


@dataclass(frozen=True)
class Train:
    """An open train pull request as its record and its checks say."""

    number: int
    #: The base commit the train was built on.
    base: str
    #: ``(pull request, head commit)`` in the order they were merged.
    members: tuple[tuple[int, str], ...]
    #: ``policy.checks_state`` of the train pull request.
    state: str


def body(base: str, members: list[tuple[int, str]]) -> str:
    """The train pull request's text, with the record :func:`parse` reads."""
    listed = ",".join(f"{number}@{head}" for number, head in members)
    lines = "\n".join(f"- #{number} at `{head[:9]}`" for number, head in members)
    return (
        f"<!-- autodev:train base={base} members={listed} -->\n"
        f"The line tests these pull requests together on `{base[:9]}` of the base "
        f"before it merges them (ADR-130):\n\n{lines}\n\n"
        "This pull request is never merged itself. The line closes it when its "
        "members are merged, when the base or a member moves, or when it is red."
    )


def _members(listed: str) -> tuple[tuple[int, str], ...]:
    parts = [part.partition("@") for part in listed.split(",") if part]
    return tuple((int(number), head) for number, _, head in parts if number.isdigit() and head)


def parse(pr: dict[str, Any], state: str) -> Train | None:
    """The train an open pull request is, None when it is not one of the line's."""
    if not str(pr.get("headRefName") or "").startswith(BRANCH):
        return None
    found = _RECORD_RE.search(str(pr.get("body") or ""))
    members = _members(found.group(2)) if found else ()
    if not found or not members:
        return None
    return Train(int(pr["number"]), found.group(1), members, state)


def moved(run: Train, base_now: str, heads: dict[int, str]) -> str:
    """Why the train no longer tests what would be merged; "" when nothing moved.

    ``heads`` holds the open pull requests' heads now: a member that is
    missing was merged or closed by someone else."""
    if base_now != run.base:
        return "the base moved"
    changed = [number for number, head in run.members if heads.get(number) != head]
    return f"#{changed[0]} changed or was closed" if changed else ""
