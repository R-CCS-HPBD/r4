"""Commit-pinned GitHub Actions must use a full 40-hex SHA (2026-11-19).

`docs-vercel.yaml` shipped `actions/setup-node@49933ea0108b…` and
`actions/setup-python@a26af69be9510f97…`: 38/39 hex characters that match no
commit. GitHub fails such a run at "Set up job" with "Unable to resolve
action", before any step runs, so no other check notices. A ref that looks like
a SHA (7+ hex characters, no dot) must therefore be exactly 40 hex characters.
"""

from __future__ import annotations

import re
from pathlib import Path

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"
USES = re.compile(r"^\s*-?\s*uses:\s*([\w.-]+/[\w./-]+)@([^\s#]+)")
HEXISH = re.compile(r"^[0-9a-f]{7,}$")
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")


def _bad_pins(text: str) -> list[str]:
    bad = []
    for line in text.splitlines():
        match = USES.match(line)
        if match and HEXISH.match(match.group(2)) and not FULL_SHA.match(match.group(2)):
            bad.append(f"{match.group(1)}@{match.group(2)}")
    return bad


def test_every_sha_pinned_action_is_a_full_sha():
    offenders = []
    for path in sorted([*WORKFLOWS.glob("*.yaml"), *WORKFLOWS.glob("*.yml")]):
        offenders += [f"{path.name}: {pin}" for pin in _bad_pins(path.read_text())]
    assert not offenders, "short or malformed action SHA pins:\n" + "\n".join(offenders)


def test_bad_pin_detector():
    assert _bad_pins("      uses: actions/setup-node@49933ea0108b1c8f8919284d7f90d164ab1a53 # v4")
    assert not _bad_pins("      uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020")
    assert not _bad_pins("      - uses: actions/checkout@v5")
    assert not _bad_pins("    uses: ./.github/workflows/reusable.yaml")
