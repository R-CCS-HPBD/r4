"""The research-round template UMRS vendors stays the one r4 ships.

ADR-117 U2 exit (2026-11-24): umrs' ``packages/umrs-r4/tests/
test_plan_loop_server.py`` reads a vendored copy of this template, so the
UMRS-org checkout needs no r4 tree. This pins the copy byte-equal to the
source; after editing the template, copy it into the fixture in the same wave.
"""

from __future__ import annotations

from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SOURCE = REPO / "r4" / "src" / "r4" / "teams" / "plan" / "templates" / "research-round.json"
VENDORED = REPO / "umrs" / "packages" / "umrs-r4" / "tests" / "fixtures" / "research-round.json"


def test_the_vendored_research_round_is_byte_equal_to_r4s() -> None:
    assert VENDORED.is_file(), f"vendored template missing: {VENDORED}"
    assert VENDORED.read_bytes() == SOURCE.read_bytes(), (
        f"{VENDORED.relative_to(REPO)} drifted from {SOURCE.relative_to(REPO)}; "
        "copy the r4 template over it"
    )
