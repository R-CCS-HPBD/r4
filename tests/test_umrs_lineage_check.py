"""scripts/check-umrs-lineage.sh: the umrs pin must be on UMRS-org devel or main.

Hermetic: a bare repository stands in for UMRS-org, a clone of it for the
umrs submodule, and a fresh parent repository records the pin as a gitlink.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check-umrs-lineage.sh"
_ENV = {
    key: value
    for key, value in os.environ.items()
    if not key.startswith("GIT_") and key not in {"HOME", "XDG_CONFIG_HOME"}
}


def _git(cwd: Path, *args: str, home: Path) -> str:
    env = {**_ENV, "HOME": str(home), "GIT_CONFIG_NOSYSTEM": "1"}
    done = subprocess.run(
        ["git", "-C", str(cwd), *args], capture_output=True, text=True, env=env, check=True
    )
    return done.stdout.strip()


def _commit(repo: Path, name: str, home: Path) -> str:
    (repo / name).write_text(name)
    _git(repo, "add", name, home=home)
    _git(repo, "commit", "-q", "-m", name, home=home)
    return _git(repo, "rev-parse", "HEAD", home=home)


@pytest.fixture
def world(tmp_path: Path) -> dict[str, object]:
    home = tmp_path / "home"
    home.mkdir()
    (home / ".gitconfig").write_text("[user]\n\tname = t\n\temail = t@example.invalid\n")
    work = tmp_path / "work"
    work.mkdir()
    _git(work, "init", "-q", "-b", "main", home=home)
    pins = {"main": _commit(work, "base", home)}
    _git(work, "switch", "-q", "-c", "devel", home=home)
    pins["devel"] = _commit(work, "on-devel", home)
    _git(work, "switch", "-q", "-c", "feature", home=home)
    pins["feature"] = _commit(work, "on-feature", home)
    upstream = tmp_path / "upstream.git"
    _git(tmp_path, "clone", "-q", "--bare", str(work), str(upstream), home=home)
    _git(upstream, "branch", "-q", "-D", "feature", home=home)
    parent = tmp_path / "parent"
    parent.mkdir()
    _git(parent, "init", "-q", home=home)
    _git(parent, "clone", "-q", str(upstream), "umrs", home=home)
    _git(parent / "umrs", "remote", "add", "upstream", str(upstream), home=home)
    _git(parent / "umrs", "fetch", "-q", str(work), "feature", home=home)
    return {"home": home, "parent": parent, "pins": pins}


def _check(world: dict[str, object], pin_of: str) -> subprocess.CompletedProcess:
    home, parent, pins = world["home"], world["parent"], world["pins"]
    _git(parent, "update-index", "--add", "--cacheinfo", f"160000,{pins[pin_of]},umrs", home=home)
    _git(parent, "commit", "-q", "-m", f"pin {pin_of}", home=home)
    env = {**_ENV, "HOME": str(home), "GIT_CONFIG_NOSYSTEM": "1"}
    return subprocess.run(
        ["bash", str(SCRIPT)], cwd=parent, capture_output=True, text=True, env=env
    )


def test_pin_on_devel_passes(world):
    done = _check(world, "devel")
    assert done.returncode == 0, done.stderr
    assert "is on UMRS-org devel" in done.stdout


def test_pin_on_main_still_passes(world):
    done = _check(world, "main")
    assert done.returncode == 0, done.stderr


def test_pin_on_neither_branch_is_refused_with_the_fix(world):
    done = _check(world, "feature")
    assert done.returncode == 1
    assert "neither UMRS-org/umrs devel nor main" in done.stderr
    assert "devel through its PR" in done.stderr
