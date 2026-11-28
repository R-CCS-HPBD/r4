"""Revision-aware reconcile decisions (SH-J2, task sh-j2-01)."""

from __future__ import annotations

import pytest

from r4.companion import journal_reconcile as jr


@pytest.mark.parametrize(
    ("local_moved", "remote", "base", "expected"),
    [
        (False, 3, 3, jr.SKIP),
        (False, 4, 3, jr.ADOPT),
        (True, 3, 3, jr.REUPLOAD),
        (True, 4, 3, jr.CONFLICT_COPY),
        # A lower remote revision is a moved server too (row recreated).
        (False, 1, 3, jr.ADOPT),
        (True, 1, 3, jr.CONFLICT_COPY),
        (False, 0, 0, jr.SKIP),
    ],
)
def test_reconcile_action_table(local_moved: bool, remote: int, base: int, expected: str) -> None:
    assert (
        jr.reconcile_action(local_moved=local_moved, remote_revision=remote, base_revision=base)
        == expected
    )


def test_reconcile_action_answers_only_known_actions() -> None:
    known = {jr.SKIP, jr.ADOPT, jr.REUPLOAD, jr.CONFLICT_COPY}
    for local_moved in (False, True):
        for remote in (0, 1, 2):
            got = jr.reconcile_action(
                local_moved=local_moved, remote_revision=remote, base_revision=1
            )
            assert got in known


@pytest.mark.parametrize(
    ("remote", "base", "expected"),
    [(5, 4, True), (4, 4, False), (3, 4, False), (1, 0, True), (0, 0, False)],
)
def test_journal_ahead(remote: int, base: int, expected: bool) -> None:
    assert jr.journal_ahead(remote_revision=remote, base_revision=base) is expected


def test_functions_are_keyword_only() -> None:
    with pytest.raises(TypeError):
        jr.reconcile_action(False, 1, 1)  # type: ignore[misc]
    with pytest.raises(TypeError):
        jr.journal_ahead(1, 1)  # type: ignore[misc]
