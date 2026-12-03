"""Keep every locked cross-spawn above the CVE-2026-137199 floor.

The dependency is pulled into mcp-apps by the MCP SDK, ESLint and Vitest.
This is a security baseline only: later deliberate updates move it forward.
"""

import json
import os
from pathlib import Path

ROOT = (
    Path(os.environ["R4_TEST_MCP_APPS_ROOT"])
    if os.environ.get("R4_TEST_MCP_APPS_ROOT")
    else Path(__file__).resolve().parents[1] / "mcp-apps"
)
FLOOR = (7, 1, 0)


def _version_tuple(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def test_every_locked_cross_spawn_meets_the_security_floor():
    lock = json.loads((ROOT / "package-lock.json").read_text())
    locked = {
        path: package["version"]
        for path, package in lock["packages"].items()
        if path.endswith("node_modules/cross-spawn")
    }
    assert locked
    for path, version in locked.items():
        assert _version_tuple(version) >= FLOOR, f"{path}: {version}"
