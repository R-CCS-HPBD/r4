"""Worker identity uses the main checkout, including absorbed submodules."""

from pathlib import Path

import pytest
from git_hermetic import git_init, run_git

from r4 import workers, worktrees


def _repo(path: Path) -> Path:
    path.mkdir()
    git_init(path)
    run_git(path, "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", "init")
    return path.resolve()


@pytest.fixture(params=["normal", "submodule-relative", "submodule-absolute"])
def checkout(request: pytest.FixtureRequest, tmp_path: Path) -> Path:
    parent = _repo(tmp_path / "parent")
    if request.param == "normal":
        return parent
    source = _repo(tmp_path / "source")
    run_git(parent, "-c", "protocol.file.allow=always", "submodule", "add", str(source), "module")
    module = parent / "module"
    if request.param == "submodule-absolute":
        run_git(module, "config", "core.worktree", str(module))
    return module


@pytest.fixture
def linked(checkout: Path, tmp_path: Path) -> Path:
    path = tmp_path / "linked"
    run_git(checkout, "worktree", "add", "--detach", str(path))
    return path.resolve()


def test_main_repo_identity(checkout: Path, linked: Path) -> None:
    nested = linked / "nested"
    nested.mkdir()
    assert worktrees.main_repo(checkout) == checkout
    assert worktrees.main_repo(linked) == checkout
    assert worktrees.main_repo(nested) == checkout
    assert workers.repo_of(linked) == checkout


def test_worker_accepts_clean_linked_tree(checkout: Path, linked: Path) -> None:
    assert workers.refuse_work_tree(workers.repo_of(checkout), str(linked)) == linked


def test_worker_refuses_record_home(checkout: Path, linked: Path) -> None:
    with pytest.raises(workers.WorkerError, match="holds the worker records"):
        workers.refuse_work_tree(workers.repo_of(linked), str(checkout))


def test_worker_refuses_unrelated_repository(checkout: Path, linked: Path, tmp_path: Path) -> None:
    other = _repo(tmp_path / "other")
    other_linked = tmp_path / "other-linked"
    run_git(other, "worktree", "add", "--detach", str(other_linked))
    with pytest.raises(workers.WorkerError, match="another repository"):
        workers.refuse_work_tree(workers.repo_of(checkout), str(other_linked))
    with pytest.raises(workers.WorkerError, match="another repository"):
        workers.refuse_work_tree(workers.repo_of(other), str(linked))
