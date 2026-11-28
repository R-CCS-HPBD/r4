"""The Part 2 bundle as the server sees it, and the local dry run's side effects.

pytest docs/tutorial/workflows/test_seismic_wf_material.py   # needs the repository .venv (umrs)
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
BUNDLE = HERE / "seismic-wf"
LAB = HERE.parent / "en" / "02-part2-labs.md"
SYNTHETIC = HERE.parent / "tasks" / "eikonal" / "data" / "synthetic-kii"
# The server's rule (umrs workflow_versions.SEMVER_RE, ADR-113): MAJOR.MINOR.PATCH[-pre][+build].
SEMVER = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$"
)


def test_bundle_version_is_semver():
    version = json.loads((BUNDLE / "workflow.json").read_text(encoding="utf-8"))["version"]
    assert SEMVER.match(version), version


def test_lab_json_block_versions_are_semver():
    versions = re.findall(r'"version": "([^"]+)"', LAB.read_text(encoding="utf-8"))
    assert versions
    assert all(SEMVER.match(v) for v in versions), versions


def _tiny_workflow(dest: Path) -> Path:
    """A copy of the bundle whose first step scores one model on a coarse grid."""
    shutil.copytree(BUNDLE, dest, ignore=shutil.ignore_patterns("__pycache__"))
    wf = json.loads((dest / "workflow.json").read_text(encoding="utf-8"))
    cfg = wf["steps"][0]["config"]
    cfg.update(grid_km=16.0, upper=[5.9], lower=[6.7], moho_km=[28.0], mantle=[7.9])
    cfg["include_ak135"] = False
    (dest / "workflow.json").write_text(json.dumps(wf), encoding="utf-8")
    return dest / "workflow.json"


def test_run_local_leaves_no_bytecode_in_the_bundle(tmp_path):
    pytest.importorskip("umrs.pipeline_sdk")
    workflow = _tiny_workflow(tmp_path / "wf")
    first = json.loads(workflow.read_text(encoding="utf-8"))["steps"][0]["name"]
    cmd = [sys.executable, str(workflow.parent / "run_local.py"), "--data", str(SYNTHETIC)]
    cmd += ["--workflow", str(workflow), "--step", first]
    done = subprocess.run(cmd, cwd=tmp_path, capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stderr
    assert (tmp_path / "local-run" / "local-output" / f"{first}.json").exists()
    assert not list(workflow.parent.rglob("*.pyc"))
