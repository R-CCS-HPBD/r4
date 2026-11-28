"""Artifact uploads must expire, and a report upload must not sink CI (2026-11-20).

The account's Actions artifact quota filled (595 MB, 95% of it 39
`public-export` dry-run tarballs) and every CI run went red: Boundary Check's
report upload failed with "Artifact storage quota has been hit" and fail-fast
cancelled the other jobs. Every upload now states its retention, and the
architecture-health report upload is non-fatal.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"
MAX_DAYS = 90


def _uploads() -> list[tuple[str, str, dict]]:
    found = []
    for path in sorted([*WORKFLOWS.glob("*.yaml"), *WORKFLOWS.glob("*.yml")]):
        doc = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        for job_id, job in (doc.get("jobs") or {}).items():
            for step in job.get("steps") or []:
                if str(step.get("uses", "")).startswith("actions/upload-artifact"):
                    found.append((path.name, job_id, step))
    return found


def test_there_are_uploads_to_check():
    assert len(_uploads()) >= 10


@pytest.mark.parametrize("where", [f"{f}:{j}:{s.get('name')}" for f, j, s in _uploads()])
def test_every_upload_declares_a_bounded_retention(where):
    file, job, name = where.split(":", 2)
    step = next(s for f, j, s in _uploads() if (f, j, str(s.get("name"))) == (file, job, name))
    days = (step.get("with") or {}).get("retention-days")
    assert isinstance(days, int) and 1 <= days <= MAX_DAYS, f"{where}: retention-days={days!r}"


def _export_uploads() -> list[dict]:
    return [s["with"] for f, _, s in _uploads() if f == "public-export.yaml"]


def _carries_tree(upload: dict) -> bool:
    return "export-tree.tgz" in str(upload.get("path"))


def test_the_public_export_tree_is_short_lived():
    trees = [u for u in _export_uploads() if _carries_tree(u)]
    assert len(trees) == 1, "the tree tarball must be its own upload, not ride with the report"
    assert trees[0]["retention-days"] <= 3


def test_the_arch_health_report_upload_cannot_fail_ci():
    step = next(
        s
        for f, j, s in _uploads()
        if f == "ci.yaml" and (s.get("with") or {}).get("name") == "arch-health-report"
    )
    assert step.get("continue-on-error") is True
