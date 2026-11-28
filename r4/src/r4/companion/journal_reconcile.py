"""Revision-aware reconcile decisions (ADR-057 D-6/D-7, lane SH-J2).

``CompanionSessionStore.reconcile`` compares each local row with the journal
summary. When BOTH sides carry a journal revision (the summary's
``revision`` and the row's recorded ``_mirror_revision``) the revision
decides whether the server moved; the timestamp marker no longer does. The
local side still moves by marker (``updated_at`` != ``_mirror_marker``),
because a local save does not know a server revision.

The journal row is the authority (D-6): when both sides moved, the server
row is adopted and the local conversation is kept as a conflict copy. No
timestamp tie-break, so no side is ever overwritten.

Pure functions only; the store does all I/O.
"""

from __future__ import annotations

#: Nothing moved: count it as skipped.
SKIP = "skip"
#: Only the server moved: adopt the journal row over the local row.
ADOPT = "adopt"
#: Only the local row moved: re-mirror it up with ``base_revision``.
REUPLOAD = "reupload"
#: Both moved: keep the local row as a conflict copy, then adopt the server.
CONFLICT_COPY = "conflict_copy"


def reconcile_action(*, local_moved: bool, remote_revision: int, base_revision: int) -> str:
    """One of SKIP, ADOPT, REUPLOAD, CONFLICT_COPY for one reconciled row.

    The server moved when ``remote_revision != base_revision`` (a lower
    remote revision also counts as moved: the row was deleted and recreated).

    ============  ==============  ===============
    local_moved   server moved    result
    ============  ==============  ===============
    False         False           SKIP
    False         True            ADOPT
    True          False           REUPLOAD
    True          True            CONFLICT_COPY
    ============  ==============  ===============
    """
    server_moved = remote_revision != base_revision
    if local_moved:
        return CONFLICT_COPY if server_moved else REUPLOAD
    return ADOPT if server_moved else SKIP


def journal_ahead(*, remote_revision: int, base_revision: int) -> bool:
    """Whether the journal holds a write this row never saw.

    True only when ``remote_revision`` is strictly greater than
    ``base_revision``. Used before a state change: an equal or lower remote
    revision means the local row is current.
    """
    return remote_revision > base_revision
