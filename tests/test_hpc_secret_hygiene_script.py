"""CI runs the behaviour pins of the HPC serving-secret hygiene script.

``roles/front_end/files/hpc-secret-hygiene.sh`` is streamed to every login
node by hpc-code-sync-cluster.yaml and tightens serving secrets to 0600. Its
only behaviour test, ``deploy/ansible/scripts/test-hpc-secret-hygiene.sh``,
was deleted in the O-3 merge (b5a99ab0) as "unreferenced"; it builds its tree
under mktemp and never read a deleted directory (review 2026-12-05). This
wrapper restores it and makes CI run it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / "deploy/ansible/scripts/test-hpc-secret-hygiene.sh"
SCRIPT = ROOT / "deploy/ansible/roles/front_end/files/hpc-secret-hygiene.sh"
ROLE_TASK = ROOT / "deploy/ansible/roles/front_end/tasks/hpc-code-sync-cluster.yaml"


def test_the_role_still_streams_the_hygiene_script() -> None:
    assert SCRIPT.is_file()
    assert "files/hpc-secret-hygiene.sh" in ROLE_TASK.read_text()


def test_the_hygiene_behaviour_pins_pass(tmp_path: Path) -> None:
    bash = shutil.which("bash")
    if bash is None:
        pytest.skip("no bash")
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(tmp_path)}
    env["TMPDIR"] = str(tmp_path)
    result = subprocess.run(
        [bash, str(PINS)], env=env, capture_output=True, text=True, check=False, timeout=60
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "all hpc-secret-hygiene checks passed" in result.stdout
    assert "FAIL" not in result.stdout
