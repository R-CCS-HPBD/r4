"""The files a turn edited, for the native ``view_op`` emitter (2026-12-25).

A write tool's result is a summary line and then the unified diff of the
edit (``r4/src/r4/companion/tools.py`` ``_file_write``, ``_file_edit``).
Each edited file is one row of the Thread (next-shell parity row G01):

    artifact  {"id": "diff:<path>", "kind": "diff", "title": <path>, "ref": <path>}
    block     {"id": "<turn>:edit:<path>", "kind": "artifact", "state": "ok",
               "summary": <path>, "body": <the unified diff>, "ref": {"artifactId"}}

The blocks are added when the turn closes, after its last text and before
its citations, so they never break a run of tool rows. ``ref`` is the path
the diff viewer asks ``get_session_changes`` for.

Port of ``packages/r4-console-core/src/project/edits.ts`` (2026-12-24).
"""

from __future__ import annotations

import re

from r4.companion.ui.view_ops_lib import embedded_diff_start
from r4.companion.ui.view_ops_state import (
    EditTrack,
    OpenTool,
    Projection,
    Rec,
    Thread,
    emit,
    js_trim,
)

_B_PREFIX = re.compile(r"\Ab/")
_DOT_SLASHES = re.compile(r"\A(?:\./)+")


def _header_path(lines: list[str]) -> str:
    """The path a diff's ``+++ b/<path>`` header names; ``""`` without one."""
    for source in lines:
        if source.startswith("+++ ") and not source.startswith("+++ /dev/null"):
            return js_trim(_B_PREFIX.sub("", source[4:]))
    return ""


def _clean_path(path: str) -> str:
    """``./src/x.py`` and ``src/x.py`` are one file."""
    return _DOT_SLASHES.sub("", path)


def _hunks_only(lines: list[str]) -> list[str]:
    """A later diff of the same file, without its ``---`` / ``+++`` header."""
    return [source for source in lines if not source.startswith(("--- ", "+++ "))]


def record_edit(thread: Thread, tool: OpenTool, result: str) -> None:
    """A write tool succeeded: remember its file and its diff for the turn.

    The diff is the result from its first ``---``, ``@@`` or ``diff `` line
    (trailing newlines cut); none when there is no such line. The file is
    the path of the diff's ``+++ b/<path>`` header, else the call's primary
    argument, without leading ``./``; nothing is kept when both are empty.
    A second edit of a file adds its hunks (no header, no empty line) under
    the first diff.
    """
    lines = result.rstrip("\n").split("\n")
    start = embedded_diff_start(lines)
    diff = [] if start < 0 else lines[start:]
    path = _clean_path(_header_path(diff) or tool.primary_arg)
    if path == "":
        return
    edits = thread.facts.edits
    known = next((edit for edit in edits if edit.path == path), None)
    if known is None:
        edits.append(EditTrack(path=path, diff="\n".join(diff)))
        return
    known.diff = "\n".join(part for part in [known.diff, *_hunks_only(diff)] if part != "")


def flush_edits(p: Projection, thread: Thread, at: int) -> None:
    """One row per edited file of the open turn: ``artifact.add`` and then
    ``block.add`` (shapes in the module doc; ``producedBy`` carries
    ``taskId`` on a sub-agent's thread, ``body`` is left out without a
    diff). The list is then empty, so a second call adds nothing."""
    turn_id = thread.turn_id
    edits = thread.facts.edits
    thread.facts.edits = []
    if turn_id is None:
        return
    produced_by: Rec = {"turnId": turn_id}
    if thread.task_id:
        produced_by["taskId"] = thread.task_id
    for edit in edits:
        artifact_id = f"diff:{edit.path}"
        artifact = {
            "id": artifact_id,
            "kind": "diff",
            "title": edit.path,
            "ref": edit.path,
            "producedBy": dict(produced_by),
        }
        emit(p, at, "artifact.add", {"artifact": artifact})
        # The id is the path's: it takes no number, so the ids of the blocks
        # after it are what they were before these rows existed.
        block: Rec = {
            "id": f"{turn_id}:edit:{edit.path}",
            "turnId": turn_id,
            "kind": "artifact",
            "state": "ok",
            "summary": edit.path,
            "ref": {"artifactId": artifact_id},
        }
        if edit.diff != "":
            block["body"] = edit.diff
        emit(p, at, "block.add", {"block": block})
