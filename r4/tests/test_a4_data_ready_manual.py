"""Keep the HTTPS data-ready request and job identity in the jobs manual."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "09-workflows-jobs.md"


def test_data_ready_manual_names_stable_request_identity() -> None:
    manual = _MANUAL.read_text(encoding="utf-8")

    for expected in (
        "HTTPS",
        "r4 bucket ready",
        "--key",
        "--size",
        "--sha256",
        "request_id",
        "job_id",
        "stable",
        "r4 job list --json",
        "r4 job describe JOB_ID",
    ):
        assert expected in manual
