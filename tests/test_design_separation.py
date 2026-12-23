"""Regression tests for the client/UMRS separation in the design.

Here, not under r4/tests: it reads only docs, and CI does not run the r4 suite on a
docs-only change (2026-12-19: task 2302 changed the text it reads,
its pull request skipped the r4 suite, and main went red).
"""

from pathlib import Path

_DESIGN = Path(__file__).resolve().parents[1] / "docs" / "R4-UMRS-DESIGN.md"


def _assisted_task_example() -> str:
    design = _DESIGN.read_text(encoding="utf-8")
    assert "UMRS uploads the raw video" not in design
    return next(
        line for line in design.splitlines() if line.startswith("4. **First assisted tasks.**")
    )


def test_first_assisted_tasks_uploads_from_the_client_before_umrs_processes() -> None:
    example = _assisted_task_example()
    upload = (
        "scientist's R4 client uploads the raw video through the site-selected relay or direct path"
    )
    processing = "UMRS submits the workflow job to the scheduler"
    assert upload in example
    assert processing in example
    assert example.index(upload) < example.index(processing)
    assert "writes the segmented video and detection records back to S3" in example


def test_first_assisted_tasks_names_both_upload_modes() -> None:
    example = _assisted_task_example()
    assert "authorized object-scoped upload URLs from UMRS to write directly to S3" in example
    assert "the relay path sends the bytes through UMRS to S3" in example
