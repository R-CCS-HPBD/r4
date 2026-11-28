"""scripts/ci/umrs_agreement.py: r4 vs UMRS-org umrs verdicts (U4-f soak).

Runs the script as CI does (subprocess; ADR-053) on synthetic JUnit files.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "ci" / "umrs_agreement.py"

_OUTCOME = {
    "passed": "",
    "failed": '<failure message="x"/>',
    "error": '<error message="x"/>',
    "skipped": '<skipped message="x"/>',
}


def _junit(path: Path, cases: list[tuple[str, str, str]]) -> Path:
    body = "".join(
        f'<testcase classname="{cls}" name="{name}">{_OUTCOME[outcome]}</testcase>'
        for cls, name, outcome in cases
    )
    path.write_text(f"<testsuites><testsuite>{body}</testsuite></testsuites>")
    return path


def _run(tmp_path: Path, r4: list, org: list) -> subprocess.CompletedProcess:
    a = _junit(tmp_path / "r4.xml", r4)
    b = _junit(tmp_path / "org.xml", org)
    return subprocess.run(
        [sys.executable, str(SCRIPT), str(a), str(b)],
        capture_output=True,
        text=True,
        check=False,
    )


def test_layout_prefixes_are_dropped_so_the_same_test_matches(tmp_path: Path) -> None:
    done = _run(
        tmp_path,
        [("umrs.tests.knowledge.test_store.TestX", "t", "passed")],
        [("knowledge.test_store.TestX", "t", "passed")],
    )
    assert done.returncode == 0, done.stdout
    assert "common 1" in done.stdout


def test_module_level_entries_match_across_layouts(tmp_path: Path) -> None:
    """A collection skip has no classname and names the module itself."""
    done = _run(
        tmp_path,
        [("", "umrs.tests.test_gated_e2e", "skipped")],
        [("", "test_gated_e2e", "skipped")],
    )
    assert done.returncode == 0, done.stdout
    assert "common 1" in done.stdout


def test_r4_skipped_but_umrs_org_ran_is_allowed(tmp_path: Path) -> None:
    done = _run(
        tmp_path,
        [("tests.test_db", "t", "skipped")],
        [("tests.test_db", "t", "passed")],
    )
    assert done.returncode == 0, done.stdout
    assert "r4 skipped, UMRS-org ran: 1" in done.stdout


def test_pass_against_fail_is_a_disagreement(tmp_path: Path) -> None:
    done = _run(
        tmp_path,
        [("tests.test_a", "t", "passed"), ("tests.test_b", "t", "error")],
        [("tests.test_a", "t", "failed"), ("tests.test_b", "t", "passed")],
    )
    assert done.returncode == 1
    assert done.stdout.count("DISAGREE tests") == 0  # prefixes dropped
    assert done.stdout.count("  DISAGREE ") == 2


def test_umrs_org_skipping_more_than_r4_fails(tmp_path: Path) -> None:
    done = _run(
        tmp_path,
        [("tests.test_a", "t", "passed")],
        [("tests.test_a", "t", "skipped")],
    )
    assert done.returncode == 1
    assert "skips more than r4" in done.stdout


def test_modules_collected_on_one_side_are_reported_not_failed(tmp_path: Path) -> None:
    done = _run(
        tmp_path,
        [("tests.test_a", "t", "passed"), ("tests.test_r4_client", "t", "passed")],
        [("tests.test_a", "t", "passed"), ("test_packaging", "t", "passed")],
    )
    assert done.returncode == 0, done.stdout
    assert "collected on one side only: 2" in done.stdout


def test_fetch_picks_the_newest_unexpired_artifact_of_the_commit() -> None:
    from scripts.ci import fetch_umrs_junit as fetch

    def art(sha: str, created: str, expired: bool = False) -> dict:
        return {"workflow_run": {"head_sha": sha}, "created_at": created, "expired": expired}

    artifacts = [
        art("a" * 40, "2026-11-22T01:00:00Z"),
        art("a" * 40, "2026-11-22T03:00:00Z", expired=True),
        art("a" * 40, "2026-11-22T02:00:00Z"),
        art("b" * 40, "2026-11-22T04:00:00Z"),
    ]
    assert fetch.pick(artifacts, "a" * 40)["created_at"] == "2026-11-22T02:00:00Z"
    assert fetch.pick(artifacts, "c" * 40) is None
