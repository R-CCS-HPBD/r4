"""scripts/ci/umrs_ci_success.sh: the umrs pin needs a green UMRS-org ci-success (U4).

Hermetic: a stub ``gh`` on PATH prints one "<status> <conclusion>" line per
call, in order, from a file the test writes.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "ci" / "umrs_ci_success.sh"
SHA = "a" * 40

_STUB = """#!/usr/bin/env bash
# pops the first line of $GH_STUB_STATES on each call
head -n 1 "$GH_STUB_STATES"
sed -i '1d' "$GH_STUB_STATES"
"""


def _run(tmp_path: Path, states: list[str], max_wait: str = "5") -> subprocess.CompletedProcess:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(_STUB)
    gh.chmod(0o755)
    queue = tmp_path / "states"
    queue.write_text("".join(f"{s}\n" for s in states))
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "GH_STUB_STATES": str(queue),
        "POLL_SECONDS": "1",
    }
    return subprocess.run(
        ["bash", str(SCRIPT), SHA, max_wait],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )


def test_green_ci_success_passes(tmp_path: Path) -> None:
    done = _run(tmp_path, ["completed success"])
    assert done.returncode == 0, done.stdout
    assert "has a green ci-success" in done.stdout


def test_failed_ci_success_fails_with_the_fix(tmp_path: Path) -> None:
    done = _run(tmp_path, ["completed failure"])
    assert done.returncode == 1
    assert "is completed/failure" in done.stdout


def test_waits_while_the_run_is_in_progress(tmp_path: Path) -> None:
    done = _run(tmp_path, ["queued -", "in_progress -", "completed success"])
    assert done.returncode == 0, done.stdout
    assert done.stdout.count("waiting") == 2


def test_no_check_at_all_fails_after_the_wait(tmp_path: Path) -> None:
    done = _run(tmp_path, ["none -", "none -"], max_wait="1")
    assert done.returncode == 1
    assert "is none/-" in done.stdout
