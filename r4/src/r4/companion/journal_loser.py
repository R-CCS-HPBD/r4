"""Metadata of a journal-conflict copy (ADR-057 D-7, lane SH-J2).

When the journal refuses a save with ``companionsessions.revision_conflict``
(or reconcile finds both sides moved), the local conversation is kept as a
NEW local session: the "loser copy". The journal row stays the authority.

The copy is a fresh, never-mirrored, local session. Its metadata must not
carry the original's mirror bookkeeping: with ``_mirror_revision`` copied,
the copy's first PUT (a new session id, so the server holds no row) would
send the original's ``base_revision`` and be refused forever.

Pure function only; the store does all I/O.
"""

from __future__ import annotations

from typing import Any

#: Keys a loser copy never inherits (mirror bookkeeping, server-owned queue,
#: the remote runtime binding, an archive stamp, an older copy link).
LOSER_DROPPED_KEYS = (
    "_mirror_marker",
    "_mirror_revision",
    "_mirror_conflicts",
    "chat_queue",
    "venue_runtime",
    "session_bus",
    "archived_at",
    "conflict_copy_of",
)

#: Value of ``conflict_reason`` on a journal loser copy.
JOURNAL_CONFLICT_REASON = "journal_revision"


def loser_copy_metadata(metadata: dict[str, Any], session_id: str) -> dict[str, Any]:
    """The metadata for a loser copy of session ``session_id``.

    Rules:
    - returns a NEW dict; ``metadata`` is never mutated;
    - every key in ``LOSER_DROPPED_KEYS`` is absent from the result;
    - ``venue`` is ``"local"`` (the copy runs locally, like a fork), and a
      ``state`` is dropped when the original venue was not ``"local"``
      (a missing venue counts as ``"local"``);
    - ``conflict_copy_of`` is ``session_id``;
    - ``conflict_reason`` is ``JOURNAL_CONFLICT_REASON``;
    - every other key is copied unchanged.
    """
    result = {key: value for key, value in metadata.items() if key not in LOSER_DROPPED_KEYS}
    if metadata.get("venue") not in (None, "", "local"):
        result.pop("state", None)
    result.update(
        venue="local",
        conflict_copy_of=session_id,
        conflict_reason=JOURNAL_CONFLICT_REASON,
    )
    return result
