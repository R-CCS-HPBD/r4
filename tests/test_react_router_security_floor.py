"""Keep React Router above the December 2026 vulnerability floor.

Covers CVE-2026-139995, CVE-2026-139996 and CVE-2026-139998. This is a
security baseline only: later deliberate updates move this floor forward.
"""

import json
import os
from pathlib import Path

ROOT = (
    Path(os.environ["R4_TEST_WEB_ROOT"])
    if os.environ.get("R4_TEST_WEB_ROOT")
    else Path(__file__).resolve().parents[1] / "packages" / "r4-web"
)
FLOOR = (7, 18, 5)


def _version_tuple(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def test_react_router_manifest_and_lock_meet_the_security_floor():
    package = json.loads((ROOT / "package.json").read_text())
    direct = package["dependencies"]["react-router-dom"]
    lock = (ROOT / "bun.lock").read_text()
    assert _version_tuple(direct) >= FLOOR, direct
    assert f'"react-router-dom": "{direct}"' in lock
    assert f'"react-router-dom": ["react-router-dom@{direct}"' in lock
    assert f'"react-router": ["react-router@{direct}"' in lock
