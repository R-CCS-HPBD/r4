"""Hermetic tests for the external-input Ansible baseline capture tool."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "deploy/ansible/scripts/capture-baselines.sh"
PLAYBOOK_STUB = b"""#!/usr/bin/env python3
import os, sys
with open(os.environ['CAPTURE_CALLS'], 'a') as stream:
    stream.write('playbook ' + ' '.join(sys.argv[1:]) + '\\n')
print('play #1 (unit): example  TAGS: [demo]')
print('    unit task  TAGS: [demo]')
"""
INVENTORY_STUB = b"""#!/usr/bin/env python3
import os, sys
with open(os.environ['CAPTURE_CALLS'], 'a') as stream:
    stream.write('inventory ' + ' '.join(sys.argv[1:]) + '\\n')
print('all:')
print('  hosts:')
print('    unit:')
print('      answer: 42')
"""


def _command(root: Path, name: str, body: bytes) -> Path:
    path = root / name
    path.write_bytes(body)
    path.chmod(0o755)
    return path


def _fake_ansible(root: Path) -> tuple[Path, Path]:
    bindir = root / "bin"
    bindir.mkdir()
    _command(bindir, "ansible-playbook", PLAYBOOK_STUB)
    _command(bindir, "ansible-inventory", INVENTORY_STUB)
    return bindir, root / "calls.log"


def _inputs(root: Path) -> tuple[Path, dict[str, str]]:
    bindir, calls = _fake_ansible(root)
    (root / "inventory.yaml").write_text("all: {}\n")
    playbook = root / "playbook.yaml"
    playbook.write_text("- hosts: unit\n  tasks: []\n")
    manifest = root / "manifest.txt"
    manifest.write_text(
        f'task|unit|inventory.yaml|{playbook}|{{"flag":true}}\ninventory|unit|inventory.yaml\n'
    )
    env = os.environ.copy()
    env.update(PATH=f"{bindir}:{env['PATH']}", CAPTURE_CALLS=str(calls), HOME=str(root))
    return manifest, env


def _run(manifest: Path, baseline: Path, env: dict[str, str], *extra: str):
    return subprocess.run(
        [
            "bash",
            str(SCRIPT),
            "--config",
            str(manifest),
            "--baseline-dir",
            str(baseline),
            *extra,
        ],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_capture_uses_manifest_paths_and_rechecks_hermetically(tmp_path: Path) -> None:
    manifest, env = _inputs(tmp_path)
    baseline = tmp_path / "baseline"
    written = _run(manifest, baseline, env)
    assert written.returncode == 0, written.stderr
    assert (baseline / "tasks/unit.txt").read_text() == "unit task  TAGS: [demo]\n"
    assert "answer: 42" in (baseline / "inventory/unit.yaml").read_text()
    calls = Path(env["CAPTURE_CALLS"]).read_text()
    assert f"-i {tmp_path / 'inventory.yaml'}" in calls
    assert '-e {"flag":true}' in calls

    checked = _run(manifest, baseline, env, "--check")
    assert checked.returncode == 0, checked.stdout + checked.stderr
    assert "matches the external baselines" in checked.stdout


def test_capture_fails_clearly_without_external_configuration(tmp_path: Path) -> None:
    result = subprocess.run(["bash", str(SCRIPT)], capture_output=True, text=True, check=False)
    assert result.returncode == 2
    assert "--config MANIFEST --baseline-dir DIRECTORY" in result.stderr


def test_capture_does_not_skip_a_missing_inventory(tmp_path: Path) -> None:
    manifest, env = _inputs(tmp_path)
    (tmp_path / "inventory.yaml").unlink()
    result = _run(manifest, tmp_path / "baseline", env)
    assert result.returncode != 0
    assert "Missing inventory for baseline 'unit'" in result.stderr
    assert "SKIP" not in result.stderr


def test_check_reports_drift(tmp_path: Path) -> None:
    manifest, env = _inputs(tmp_path)
    baseline = tmp_path / "baseline"
    assert _run(manifest, baseline, env).returncode == 0
    (baseline / "tasks/unit.txt").write_text("changed task  TAGS: [demo]\n")
    result = _run(manifest, baseline, env, "--check")
    assert result.returncode != 0
    assert "DRIFT" in result.stderr


def test_manifest_must_have_task_and_inventory_entries(tmp_path: Path) -> None:
    manifest, env = _inputs(tmp_path)
    manifest.write_text("# no deployment entries\n")
    result = _run(manifest, tmp_path / "baseline", env)
    assert result.returncode != 0
    assert "contains no task entries" in result.stderr
