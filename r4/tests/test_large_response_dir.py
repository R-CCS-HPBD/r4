"""Large-result spills leave the task directory alone under the terminal profile
(TB 4.0 harness-efficiency plan 2026-10-24, item H16).

By default a spill lands in ``<workspace>/.r4/outputs`` (W2), which a
benchmark verifier could see; with ``R4_AGENT_PROFILE=terminal`` it goes to
this user's private ``$TMPDIR/r4-outputs-<uid>`` (0700, files 0600). Until
2026-11-23 that was a shared ``$TMPDIR/r4-outputs`` with the default umask
(bug hunt item 52): a second user could not spill at all, and another user's
pre-created directory could read the spills.
"""

from __future__ import annotations

import os
import stat
import tempfile
from pathlib import Path

import pytest

from r4.agent.large_response import handle_large_response

CAP = 40_000
TERMINAL_PROFILE_SPILL_DIR = "r4-outputs"  # large_response.TERMINAL_PROFILE_SPILL_DIR
_UID = os.getuid() if hasattr(os, "getuid") else None
PRIVATE_SPILL_DIR = f"{TERMINAL_PROFILE_SPILL_DIR}-{_UID}"


@pytest.fixture
def temp_root(tmp_path, monkeypatch) -> Path:
    root = tmp_path / "systmp"
    root.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(root))
    return root


def _spill(workspace: Path) -> str:
    return handle_large_response(
        "x" * (CAP * 4),
        tool_name="shell_exec",
        truncate_at=CAP,
        summarize_at=CAP * 3,
        workspace=workspace,
    )


def test_terminal_profile_spills_to_the_temp_dir(tmp_path, temp_root, monkeypatch):
    """Old code: the spill went to <workspace>/.r4/outputs."""
    monkeypatch.setenv("R4_AGENT_PROFILE", "terminal")
    workspace = tmp_path / "app"
    workspace.mkdir()
    out = _spill(workspace)
    spills = list((temp_root / PRIVATE_SPILL_DIR).glob("shell_exec_*.txt"))
    assert len(spills) == 1
    assert str(spills[0]) in out
    assert not (workspace / ".r4").exists()


def test_default_profile_keeps_the_workspace_spill(tmp_path, temp_root, monkeypatch):
    monkeypatch.delenv("R4_AGENT_PROFILE", raising=False)
    workspace = tmp_path / "app"
    workspace.mkdir()
    out = _spill(workspace)
    spills = list((workspace / ".r4" / "outputs").glob("shell_exec_*.txt"))
    assert len(spills) == 1
    assert str(spills[0]) in out
    assert not (temp_root / PRIVATE_SPILL_DIR).exists()


def test_other_profile_values_are_the_default(tmp_path, temp_root, monkeypatch):
    monkeypatch.setenv("R4_AGENT_PROFILE", "research")
    workspace = tmp_path / "app"
    workspace.mkdir()
    _spill(workspace)
    assert (workspace / ".r4" / "outputs").is_dir()


posix_only = pytest.mark.skipif(_UID is None, reason="uid-owned temp dirs are POSIX")


@posix_only
def test_terminal_profile_spill_dir_and_files_are_private(tmp_path, temp_root, monkeypatch):
    """Old code: a shared 0755 ``r4-outputs`` holding 0644 spills."""
    monkeypatch.setenv("R4_AGENT_PROFILE", "terminal")
    old_umask = os.umask(0o022)
    try:
        _spill(tmp_path)
    finally:
        os.umask(old_umask)
    directory = temp_root / PRIVATE_SPILL_DIR
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    (spill,) = directory.glob("shell_exec_*.txt")
    assert stat.S_IMODE(spill.stat().st_mode) == 0o600


@posix_only
def test_another_users_shared_dir_does_not_block_the_spill(tmp_path, temp_root, monkeypatch):
    """Old code: an unwritable shared ``r4-outputs`` (another user's) lost the output."""
    monkeypatch.setenv("R4_AGENT_PROFILE", "terminal")
    shared = temp_root / TERMINAL_PROFILE_SPILL_DIR
    shared.mkdir()
    shared.chmod(0o500)
    try:
        out = _spill(tmp_path)
    finally:
        shared.chmod(0o700)
    assert "could not be saved" not in out
    assert list((temp_root / PRIVATE_SPILL_DIR).glob("shell_exec_*.txt"))


@posix_only
def test_a_loose_private_dir_is_tightened_and_a_symlink_refused(tmp_path, temp_root, monkeypatch):
    monkeypatch.setenv("R4_AGENT_PROFILE", "terminal")
    directory = temp_root / PRIVATE_SPILL_DIR
    directory.mkdir(mode=0o777)
    directory.chmod(0o777)
    _spill(tmp_path)
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    for child in directory.iterdir():
        child.unlink()
    directory.rmdir()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    directory.symlink_to(elsewhere)
    out = _spill(tmp_path)
    assert "could not be saved" in out
    assert not list(elsewhere.iterdir())
