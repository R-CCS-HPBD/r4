"""The workflow bundles this repository ships under ``demos/`` and
``docs/tutorial/`` have no ``r4 workflow lint`` error.

Until 2026-12-04 three of them carried ``"version": "1.0"``, which an upload
refuses (ADR-113: a semantic version X.Y.Z), so their own run scripts could
not register them. Two were fixed; the third,
``demos/sample_data/workflows/complex-dag``, was a copy of demo 06's bundle
that no script, document or test used, and was deleted.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from r4.workflow_lint import lint_json_file

REPO = Path(__file__).resolve().parents[2]
ROOTS = (REPO / "demos", REPO / "docs" / "tutorial")


def _is_bundle(path: Path) -> bool:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(data, dict) and isinstance(data.get("steps"), list) and "source" in data


def _bundles() -> list[Path]:
    found = [path for root in ROOTS for path in root.rglob("workflow.json")]
    return sorted(path for path in found if _is_bundle(path))


def test_the_shipped_bundles_are_found() -> None:
    names = {str(path.relative_to(REPO)) for path in _bundles()}
    assert "demos/06_complex_workflow/workflow.json" in names
    assert "demos/08_scientific_data_management/workflow/demo08_yield_eval/workflow.json" in names


@pytest.mark.parametrize("path", _bundles(), ids=lambda p: str(p.relative_to(REPO)))
def test_a_shipped_bundle_has_no_lint_error(path: Path) -> None:
    errors = [d for d in lint_json_file(str(path)) if d.severity == "error"]
    assert [(d.code, d.message) for d in errors] == []
