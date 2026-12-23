"""scripts/ci/umrs_lock_constraints.py: r4 CI installs UMRS's locked versions."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "ci" / "umrs_lock_constraints.py"
CONSTRAINTS = '-c "$RUNNER_TEMP/umrs-lock-constraints.txt"'

_LOCK = """
version = 1

[[package]]
name = "fastapi"
version = "0.138.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "umrs"
version = "0.3.2"
source = { editable = "." }

[[package]]
name = "numpy"
version = "1.26.4"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "numpy"
version = "2.2.6"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "anyio"
version = "4.9.0"
source = { registry = "https://pypi.org/simple" }
"""


def _pins(lock_path: Path) -> list[str]:
    done = subprocess.run(
        [sys.executable, str(SCRIPT), str(lock_path)], capture_output=True, text=True, check=True
    )
    return done.stdout.splitlines()


def test_registry_packages_locked_once_are_pinned_in_order(tmp_path):
    path = tmp_path / "uv.lock"
    path.write_text(_LOCK)
    assert _pins(path) == ["anyio==4.9.0", "fastapi==0.138.0"]


def test_the_real_lock_pins_the_versions_the_agent_contract_records():
    real = ROOT / "umrs" / "src" / "uv.lock"
    if not real.is_file():
        return
    names = {line.split("==")[0] for line in _pins(real)}
    assert {"fastapi", "pydantic", "textual"} <= names


def test_ci_installs_umrs_requirements_and_textual_with_the_lock_constraints():
    ci = (ROOT / ".github" / "workflows" / "ci.yaml").read_text(encoding="utf-8")
    installs = [
        line.strip() for line in ci.splitlines() if "pip install -r requirements.txt" in line
    ]
    assert installs, "Test UMRS no longer installs requirements.txt; update this test"
    assert all(CONSTRAINTS in line for line in installs), installs
    assert f"pip install {CONSTRAINTS} textual" in ci
