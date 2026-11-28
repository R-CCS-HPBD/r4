"""Journal-conflict loser copy metadata (SH-J2, task sh-j2-03)."""

from __future__ import annotations

import copy

from r4.companion.journal_loser import (
    JOURNAL_CONFLICT_REASON,
    LOSER_DROPPED_KEYS,
    loser_copy_metadata,
)


def _original() -> dict:
    return {
        "_mirror_marker": "2026-11-27T10:00:00+00:00",
        "_mirror_revision": 7,
        "_mirror_conflicts": [{"winner": "server"}],
        "chat_queue": [{"content": "queued"}],
        "venue_runtime": {"job_id": "j-1"},
        "session_bus": {"client_id": "c"},
        "archived_at": "2026-11-27T11:00:00+00:00",
        "conflict_copy_of": "older",
        "venue": "frontend",
        "state": "ongoing",
        "turn_seq": 4,
        "config": {"profile": "default"},
    }


def test_drops_every_bookkeeping_key() -> None:
    result = loser_copy_metadata(_original(), "sess-1")
    for key in LOSER_DROPPED_KEYS:
        if key == "conflict_copy_of":
            continue
        assert key not in result, key


def test_marks_the_copy_and_its_reason() -> None:
    result = loser_copy_metadata(_original(), "sess-1")
    assert result["conflict_copy_of"] == "sess-1"
    assert result["conflict_reason"] == JOURNAL_CONFLICT_REASON == "journal_revision"


def test_copy_runs_locally_and_drops_a_remote_state() -> None:
    result = loser_copy_metadata(_original(), "sess-1")
    assert result["venue"] == "local"
    assert "state" not in result


def test_local_state_is_kept() -> None:
    result = loser_copy_metadata({"venue": "local", "state": "stopped"}, "s")
    assert result["state"] == "stopped"
    assert result["venue"] == "local"


def test_missing_venue_counts_as_local() -> None:
    result = loser_copy_metadata({"state": "completed"}, "s")
    assert result["state"] == "completed"
    assert result["venue"] == "local"


def test_other_keys_copied_unchanged() -> None:
    result = loser_copy_metadata(_original(), "sess-1")
    assert result["turn_seq"] == 4
    assert result["config"] == {"profile": "default"}


def test_input_is_never_mutated() -> None:
    original = _original()
    before = copy.deepcopy(original)
    result = loser_copy_metadata(original, "sess-1")
    assert original == before
    assert result is not original


def test_empty_metadata() -> None:
    assert loser_copy_metadata({}, "x") == {
        "venue": "local",
        "conflict_copy_of": "x",
        "conflict_reason": "journal_revision",
    }
