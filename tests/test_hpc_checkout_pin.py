"""The login-node checkout follows the exact commit the front deploys
(``hpc-checkout-pin.sh``, streamed by hpc-code-sync-cluster.yaml; 2026-12-22).

It used to fast-forward to main's tip, so a front pinned behind main ran with
the sync switched off and its servers lost their step image. Hermetic: local
git repositories only.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

FILES = Path(__file__).resolve().parents[1] / "deploy/ansible/roles/front_end/files"
SCRIPT = FILES / "hpc-checkout-pin.sh"
HEAL = FILES / "hpc-checkout-heal.sh"


def _git(repo: Path, *args: str) -> str:
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.org"]
    return subprocess.run(
        ["git", "-C", str(repo), *identity, *args], capture_output=True, text=True, check=True
    ).stdout.strip()


def _commit(repo: Path, body: str) -> str:
    (repo / "file.txt").write_text(body)
    _git(repo, "add", "file.txt")
    _git(repo, "commit", "-q", "-m", body.strip())
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def repos(tmp_path: Path) -> tuple[Path, Path, list[str]]:
    """``(origin, login clone at the first commit, [three main commits])``."""
    origin, login = tmp_path / "origin", tmp_path / "login"
    origin.mkdir()
    _git(origin, "init", "-q", "-b", "main")
    shas = [_commit(origin, "one\n")]
    subprocess.run(["git", "clone", "-q", str(origin), str(login)], check=True)
    shas += [_commit(origin, "two\n"), _commit(origin, "three\n")]
    return origin, login, shas


def _run(script: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["bash", str(script), *args], capture_output=True, text=True, check=False)


def test_pins_a_commit_behind_the_tip_forward_and_back(repos) -> None:
    _origin, login, shas = repos
    for want in (shas[1], shas[2], shas[1]):
        proc = _run(SCRIPT, str(login), want)
        assert proc.returncode == 0, proc.stderr
        assert "superproject pinned:" in proc.stdout
        assert _git(login, "rev-parse", "HEAD") == want
    assert "superproject unchanged" in _run(SCRIPT, str(login), shas[1]).stdout


def test_without_a_sha_the_target_is_origin_main(repos) -> None:
    _origin, login, shas = repos
    assert _run(SCRIPT, str(login)).returncode == 0
    assert _git(login, "rev-parse", "HEAD") == shas[2]


def test_refuses_a_branch_with_unpublished_commits_and_a_bad_sha(repos) -> None:
    _origin, login, shas = repos
    assert _run(SCRIPT, str(login), "main; true").returncode == 1
    local = _commit(login, "local work\n")
    proc = _run(SCRIPT, str(login), shas[1])
    assert proc.returncode == 1 and "not on origin/main" in proc.stderr
    assert _git(login, "rev-parse", "HEAD") == local


def test_the_heal_judges_edits_against_the_same_target(repos) -> None:
    """An edit equal to the target's file is healed, also on a detached HEAD
    (no upstream); an edit only main's tip has still blocks an older target."""
    _origin, login, shas = repos
    _git(login, "checkout", "-q", "--detach")
    (login / "file.txt").write_text("three\n")
    blocked = _run(HEAL, str(login), "false", shas[1])
    assert blocked.returncode == 1 and "LOCAL-ONLY" in blocked.stdout
    (login / "file.txt").write_text("two\n")
    assert _run(HEAL, str(login), "false", shas[1]).returncode == 0
    assert _run(SCRIPT, str(login), shas[1]).returncode == 0
