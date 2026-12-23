#!/usr/bin/env python3
"""Print pip constraints (name==version) from UMRS's uv.lock.

r4 CI's Test UMRS job installs ``umrs/src/requirements.txt``, which names
packages without versions, so the job took whatever the index had that day.
UMRS's own CI installs from ``uv.lock``. A test that compares a generated file
with the one committed (``contracts/umrs-http/v1/agent-openapi.json`` records
the fastapi and pydantic versions it was made with) then failed in r4 CI only
(2026-12-18: fastapi 0.168.3 from the index against 0.138.0 in the lock).
With these constraints both CIs test the same versions.

Only packages from a registry with exactly one version in the lock are
printed: editable entries (umrs itself, umrs-protocol) are installed from the
checkout, and a package the lock resolves twice (per platform markers) is
left to pip.

Usage: python scripts/ci/umrs_lock_constraints.py umrs/src/uv.lock > constraints.txt
"""

from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

import tomllib


def constraints(lock_text: str) -> list[str]:
    """``name==version`` for every registry package locked once, sorted."""
    packages = tomllib.loads(lock_text).get("package", [])
    times = Counter(package["name"] for package in packages)
    return sorted(
        f"{package['name']}=={package['version']}"
        for package in packages
        if "registry" in package.get("source", {}) and times[package["name"]] == 1
    )


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: umrs_lock_constraints.py <uv.lock>", file=sys.stderr)
        return 2
    print("\n".join(constraints(Path(argv[1]).read_text(encoding="utf-8"))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
