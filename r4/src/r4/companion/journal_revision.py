"""Server journal revision bookkeeping (ADR-057 D-7, lane SH-J2).

The UMRS journal row (``companion_session_snapshots``) carries an integer
``revision`` since migration 0143. A snapshot PUT with ``base_revision`` is a
compare-and-swap: a stale base gets the typed 409
``companionsessions.revision_conflict``; a PUT without it keeps the legacy
marker last-writer-wins (deprecated, still supported).

This module is the client half's pure vocabulary. The store keeps the last
revision it saw the journal at under ``_mirror_revision`` in the row's
metadata (next to the ``_mirror_marker`` 3-way base). It is recorded only
from an answer that carried an integer ``revision``, so a server without the
column never sees a ``base_revision`` (feature detection, legacy fallback).

This is NOT the local SQLite row revision (``sessions.revision``, cycle 3
T1), which orders consoles sharing one ``companion.db``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

#: Metadata key holding the journal revision this row was last mirrored at.
MIRROR_REVISION_KEY = "_mirror_revision"

#: Typed platform code of a stale ``base_revision`` (x-platform-error-code).
REVISION_CONFLICT_CODE = "companionsessions.revision_conflict"


def _non_negative_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if value >= 0 else None


def reply_revision(reply: Any) -> int | None:
    """The journal ``revision`` in a PUT answer or a GET detail/summary.

    None when the answer is not a dict or carries no non-negative integer
    ``revision`` (a server before migration 0143, a bool, a string).
    """
    if not isinstance(reply, Mapping):
        return None
    return _non_negative_int(reply.get("revision"))


def metadata_revision(metadata: Any) -> int | None:
    """The recorded ``_mirror_revision`` of one row's metadata, else None."""
    if not isinstance(metadata, Mapping):
        return None
    return _non_negative_int(metadata.get(MIRROR_REVISION_KEY))


def with_base_revision(body: dict[str, Any], base: int | None) -> dict[str, Any]:
    """A copy of a snapshot PUT body carrying ``base_revision`` when known.

    ``base`` None leaves the body exactly as before (legacy LWW write).
    """
    if base is None:
        return dict(body)
    return {**body, "base_revision": base}


def newer_revision(stored: int | None, live: int | None) -> int | None:
    """The higher of two recorded revisions (None only when both are None)."""
    if stored is None:
        return live
    if live is None:
        return stored
    return max(stored, live)


def _error_status(exc: BaseException) -> Any:
    status = getattr(exc, "status_code", None) or getattr(exc, "status", None)
    details = getattr(exc, "details", None)
    if status is None and isinstance(details, Mapping):
        status = details.get("status_code")
    return status


def _error_code(exc: BaseException) -> str:
    code = getattr(exc, "code", None)
    details = getattr(exc, "details", None)
    if not code and isinstance(details, Mapping):
        code = details.get("code")
    return code if isinstance(code, str) else ""


def is_revision_conflict(exc: BaseException) -> bool:
    """Whether a poster's exception is the journal's stale-base refusal.

    Both the r4 ``APIError`` (``status_code`` + ``details["code"]``) and the
    rail's ``VenueRailError`` (``status`` + ``code``) qualify. A 409 with any
    other code (for example ``companionvenue.conflict``) is not one.
    """
    return _error_status(exc) == 409 and _error_code(exc) == REVISION_CONFLICT_CODE
