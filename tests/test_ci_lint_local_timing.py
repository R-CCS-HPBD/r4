"""Hermetic timing-output tests for the local CI gate.

The gate runs in a scratch repository with a scratch HOME and a fake PYTHON,
so its validators never inspect the caller's checkout or installed packages.
Only Bash's SECONDS clock is needed; these tests intentionally set no timing
threshold.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
GATE = REPO / "scripts" / "ci-lint-local.sh"
STAGES = (
    "Stage 0 Secret scanning",
    "Stage 1 Lint",
    "Stage 2 Complexity Gate",
    "Stage 3 Boundary Check",
    "Stage 4 Tests",
)


@pytest.fixture
def scratch(tmp_path: Path) -> tuple[Path, dict[str, str]]:
    home = tmp_path / "home"
    repo = tmp_path / "repo"
    home.mkdir()
    repo.mkdir()
    fake_python = tmp_path / "fake-python"
    fake_python.write_text(
        """#!/bin/sh
if [ "${CI_FAKE_PYTHON_FAIL:-0}" = 1 ]; then exit 23; fi
if [ "${1:-}" = "-m" ] && [ "${2:-}" = "pytest" ]; then
    if [ -n "${CI_FAKE_PYTEST_RECORD:-}" ]; then
        basetemp=""
        for arg in "$@"; do
            case "$arg" in
                --basetemp=*) basetemp=${arg#--basetemp=} ;;
            esac
        done
        printf 'tmpdir=%s\nbasetemp=%s\n' "$TMPDIR" "$basetemp" > "$CI_FAKE_PYTEST_RECORD" || exit 24
        printf 'scratch\n' > "$TMPDIR/fake-pytest-tmpdir-scratch" || exit 24
        if [ -n "$basetemp" ]; then
            mkdir -p "$basetemp" || exit 24
            printf 'scratch\n' > "$basetemp/fake-pytest-basetemp-scratch" || exit 24
        fi
    fi
    if [ "${CI_FAKE_PYTEST_FAIL:-0}" = 1 ]; then exit 23; fi
    if [ -n "${CI_FAKE_PYTEST_SIGNAL:-}" ]; then
        kill -s "$CI_FAKE_PYTEST_SIGNAL" "$PPID"
        exit 128
    fi
fi
exit 0
"""
    )
    fake_python.chmod(0o755)
    (repo / "change.sh").write_text("#!/usr/bin/env bash\nprintf 'ok\\n'\n")
    (repo / "r4" / "tests").mkdir(parents=True)
    (repo / "r4" / "tests" / "change.py").write_text("# exercise the r4 test selection\n")
    (repo / "umrs" / "tests").mkdir(parents=True)
    (repo / "umrs" / "tests" / "change.py").write_text("# exercise the UMRS test selection\n")
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        HOME=str(home),
        GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=os.devnull,
        PYTHON=str(fake_python),
    )
    subprocess.run(["git", "init", "-q"], cwd=repo, env=env, check=True, capture_output=True)
    return repo, env


def _run_gate(repo: Path, env: dict[str, str], *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(GATE), *args],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )


def _elapsed_lines(output: str, label: str) -> list[str]:
    return re.findall(rf"^{re.escape(label)}: [0-9]+s$", output, flags=re.MULTILINE)


def test_success_prints_each_stage_and_exactly_one_total(scratch) -> None:
    repo, env = scratch

    result = _run_gate(repo, env, "--files", "change.sh")

    assert result.returncode == 0, result.stdout + result.stderr
    for stage in STAGES:
        assert len(_elapsed_lines(result.stdout, stage)) == 1, stage
    assert len(_elapsed_lines(result.stdout, "Total")) == 1
    assert "ALL CHECKS PASSED" in result.stdout


def test_failure_prints_total_and_preserves_nonzero_status(scratch) -> None:
    repo, env = scratch
    env["CI_FAKE_PYTHON_FAIL"] = "1"

    result = _run_gate(repo, env, "--files", "change.sh")

    assert result.returncode == 1, result.stdout + result.stderr
    assert len(_elapsed_lines(result.stdout, "Total")) == 1
    assert "CHECKS FAILED" in result.stdout


def test_early_exit_also_prints_total_and_preserves_status(scratch) -> None:
    repo, env = scratch

    result = _run_gate(repo, env, "--not-a-real-option")

    assert result.returncode == 1, result.stdout + result.stderr
    assert len(_elapsed_lines(result.stdout, "Total")) == 1


def _assert_gate_temp_root_cleanup(record: Path, caller_tmp: Path, sentinel: Path) -> None:
    paths = dict(line.split("=", 1) for line in record.read_text().splitlines())
    gate_root = Path(paths["tmpdir"])
    pytest_root = Path(paths["basetemp"])
    assert gate_root.parent == caller_tmp
    assert gate_root != caller_tmp
    assert pytest_root.parent == gate_root
    assert not gate_root.exists()
    assert not pytest_root.exists()
    assert sentinel.read_text() == "pre-existing caller data\n"
    assert list(caller_tmp.iterdir()) == [sentinel]


@pytest.mark.parametrize("test_file", ["r4/tests/change.py", "umrs/tests/change.py"])
@pytest.mark.parametrize("pytest_status", [0, 23], ids=["success", "failure"])
def test_gate_temp_root_cleanup_and_caller_tmpdir(
    scratch, pytest_status: int, test_file: str
) -> None:
    repo, env = scratch
    caller_tmp = repo.parent / "caller-tmp"
    caller_tmp.mkdir()
    sentinel = caller_tmp / "keep-me"
    sentinel.write_text("pre-existing caller data\n")
    record = repo.parent / "pytest-record"
    env.update(
        TMPDIR=str(caller_tmp),
        CI_FAKE_PYTEST_RECORD=str(record),
        CI_FAKE_PYTEST_FAIL=str(int(pytest_status != 0)),
    )

    result = _run_gate(repo, env, "--files", test_file)

    expected_status = 0 if pytest_status == 0 else 1
    assert result.returncode == expected_status, result.stdout + result.stderr
    _assert_gate_temp_root_cleanup(record, caller_tmp, sentinel)
    assert env["TMPDIR"] == str(caller_tmp)


@pytest.mark.parametrize("signal_name, expected_status", [("INT", 130), ("TERM", 143)])
def test_gate_temp_root_cleanup_on_interruption(
    scratch, signal_name: str, expected_status: int
) -> None:
    repo, env = scratch
    caller_tmp = repo.parent / "caller-tmp"
    caller_tmp.mkdir()
    sentinel = caller_tmp / "keep-me"
    sentinel.write_text("pre-existing caller data\n")
    record = repo.parent / "pytest-record"
    env.update(
        TMPDIR=str(caller_tmp),
        CI_FAKE_PYTEST_RECORD=str(record),
        CI_FAKE_PYTEST_SIGNAL=signal_name,
    )

    result = _run_gate(repo, env, "--files", "r4/tests/change.py")

    assert result.returncode == expected_status, result.stdout + result.stderr
    assert len(_elapsed_lines(result.stdout, "Total")) == 1
    _assert_gate_temp_root_cleanup(record, caller_tmp, sentinel)
    assert env["TMPDIR"] == str(caller_tmp)
