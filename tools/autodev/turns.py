"""What the records of earlier worker turns say (ADR-134).

A record is the directory ``.r4/workers/<task id>/`` that ``r4 worker`` wrote.
Two readers: the medic, which counts turns that went in circles, and an
attempt, which may continue the conversation of the one before it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import agents

#: A turn with this many tool calls, at most this share of them distinct and
#: no edit, looped (2026-12-21: 425 reads, 86 distinct; healthy: 137, 126).
LOOP_CALLS, LOOP_SHARE = 100, 0.25
#: Turns in one conversation. A longer one is mostly trimmed tool output, and
#: whatever misled it is carried along: then the next attempt starts afresh.
CHAIN_LIMIT = 3
CONVERSATION = "conversation.json"
_TOOL = re.compile(r"\btool (\S+) -> (.*)$")


@dataclass(frozen=True)
class Attempt:
    """One worker record: its status, and how its tools went (activity.log)."""

    id: str
    status: str = ""
    calls: int = 0
    distinct: int = 0
    edits: int = 0

    @property
    def looping(self) -> bool:
        few = self.distinct <= self.calls * LOOP_SHARE
        return self.calls >= LOOP_CALLS and few and not self.edits


def loop_stat(path: Path) -> tuple[int, int]:
    """Tool calls in an activity log, and how many distinct results they gave."""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return 0, 0
    found = [m.group(0) for m in map(_TOOL.search, text.splitlines()) if m]
    return len(found), len(set(found))


def _report(record: Path) -> dict[str, Any]:
    report = agents.read_json(record / "report.json")
    return report if isinstance(report, dict) else {}


def read(record: Path) -> Attempt:
    report = _report(record)
    calls, distinct = loop_stat(record / "activity.log")
    edits = len(report.get("modified_files") or [])
    return Attempt(record.name, str(report.get("status") or ""), calls, distinct, edits)


def _chain(record: Path) -> int:
    """How many turns the record's conversation already holds."""
    length, name = 1, str(_report(record).get("continues") or "")
    while name and length < CHAIN_LIMIT:
        length += 1
        name = str(_report(record.with_name(name)).get("continues") or "")
    return length


def _has_messages(record: Path) -> bool:
    """A turn that failed before its first model call leaves an empty
    conversation, which r4 refuses to continue."""
    stored = agents.read_json(record / CONVERSATION)
    return isinstance(stored, dict) and bool(stored.get("messages"))


def to_continue(home: Path, task: int, attempt: int, work_is_here: bool) -> str:
    """The id of the attempt before this one when its conversation is worth
    going on with, else "".

    Not when it left none, when it went in circles, when the conversation is
    long already, or when this work tree is not the one it left
    (``work_is_here``): the agent would believe in edits that are gone."""
    record = home / f"ad-{task}-{attempt - 1}"
    if not work_is_here or not _has_messages(record):
        return ""
    before = read(record)
    usable = bool(before.status) and not before.looping
    return record.name if usable and _chain(record) < CHAIN_LIMIT else ""
