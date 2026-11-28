"""Guard (2026-11-23): a test run leaves nothing behind in the temp dir.

/tmp (tmpfs, ~1M inodes) ran out of inodes. Among the leaked dirs were
1,002 r4-wt-contract-* scratch repos that test_bridge_rpc_contract_console.py
made with ``tempfile.mkdtemp`` and never removed. The conftest now gives
every test a scratch tempdir it removes afterwards.

The child run uses this suite's conftest (as a plugin) under its own TMPDIR
and does what the leaking test did; afterwards that TMPDIR must be empty.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import r4

TESTS_DIR = Path(__file__).resolve().parent
SRC_DIR = Path(r4.__file__).resolve().parents[1]

CHILD = """
import tempfile


def test_leaky_pattern():
    tempfile.mkdtemp(prefix="r4-wt-contract-")
    tempfile.mkdtemp()
"""


def _child_env(probe: Path) -> dict[str, str]:
    env = dict(os.environ)
    paths = [str(TESTS_DIR), str(SRC_DIR), env.get("PYTHONPATH", "")]
    env["PYTHONPATH"] = os.pathsep.join(p for p in paths if p)
    env["TMPDIR"] = str(probe)
    return env


def test_a_run_leaves_its_temp_dir_empty(tmp_path: Path) -> None:
    probe = tmp_path / "tmp"
    probe.mkdir()
    work = tmp_path / "work"
    work.mkdir()
    (work / "test_child_leak.py").write_text(CHILD)
    cmd = [
        sys.executable, "-m", "pytest", "-q", "-p", "conftest", "-p", "no:cacheprovider",
        "-c", os.devnull, "--rootdir", str(work), "--basetemp", str(tmp_path / "bt"),
        str(work / "test_child_leak.py"),
    ]  # fmt: skip
    proc = subprocess.run(
        cmd, cwd=work, env=_child_env(probe), capture_output=True, text=True, timeout=300
    )
    assert proc.returncode == 0, proc.stdout[-2000:] + proc.stderr[-2000:]
    assert sorted(os.listdir(probe)) == []
