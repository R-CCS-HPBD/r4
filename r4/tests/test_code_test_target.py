"""`/code test <file>` runs that test file only (tutorial readiness, 2026-11-23).

test_code resolved the project root and ran the whole suite (or `make
test`) whatever path it was given.
"""

from __future__ import annotations

import pytest

from r4.companion import coding


@pytest.fixture
def project(tmp_path):
    (tmp_path / "pyproject.toml").write_text("[project]\nname='p'\n", encoding="utf-8")
    (tmp_path / "Makefile").write_text("test:\n\tpytest\n", encoding="utf-8")
    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "test_eikonal.py").write_text("def test_x():\n    pass\n", encoding="utf-8")
    (tests / "test_other.py").write_text("def test_y():\n    pass\n", encoding="utf-8")
    (tmp_path / "eikonal.py").write_text("X = 1\n", encoding="utf-8")
    return tmp_path


@pytest.fixture
def captured(monkeypatch):
    seen: list = []

    def _capture(operation, steps):
        seen.extend(steps)
        return "ok"

    monkeypatch.setattr(coding, "_execute_steps", _capture)
    return seen


def test_a_test_file_runs_only_that_file(project, captured):
    coding.test_code(str(project / "tests" / "test_eikonal.py"))
    (step,) = captured
    assert step.argv[-3:] == ["-m", "pytest", "tests/test_eikonal.py"]
    assert step.cwd == project


def test_a_test_directory_runs_only_that_directory(project, captured):
    coding.test_code(str(project / "tests"))
    (step,) = captured
    assert step.argv[-1] == "tests"


def test_the_root_keeps_the_project_test_command(project, captured):
    coding.test_code(str(project))
    (step,) = captured
    assert step.argv == ["make", "test"]


def test_a_source_file_or_an_explicit_target_keeps_the_project_command(project, captured):
    coding.test_code(str(project / "eikonal.py"))
    coding.test_code(str(project / "tests" / "test_eikonal.py"), target="test")
    assert [s.argv for s in captured] == [["make", "test"], ["make", "test"]]
