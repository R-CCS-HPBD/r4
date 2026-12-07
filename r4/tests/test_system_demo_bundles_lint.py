"""The system demo workflows (``umrs/demos/system``, 2026-12-04) pass
``r4 workflow lint`` without a finding and pack for upload under their
manifest names.

The bundles live in the ``umrs`` submodule. A checkout whose submodule is
absent, or pinned before the demos landed, has none to check: the module is
then skipped, by name.
"""

from __future__ import annotations

import zipfile
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from r4.workflow_lint import lint_json_file
from r4.workflows import WorkflowClient

DEMOS = Path(__file__).resolve().parents[2] / "umrs" / "demos" / "system"
BUNDLES = sorted(path.parent for path in DEMOS.glob("*/workflow.json"))

pytestmark = pytest.mark.skipif(
    not BUNDLES, reason=f"no demo bundles under {DEMOS} (umrs submodule absent or older pin)"
)


@pytest.fixture(autouse=True)
def _isolate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))


def test_the_four_system_demos_are_the_bundles_found() -> None:
    assert [bundle.name for bundle in BUNDLES] == [
        "demo-custom-model",
        "demo-hello",
        "demo-pipeline",
        "demo-vision-bentoml",
    ]


@pytest.mark.parametrize("bundle", BUNDLES, ids=lambda path: path.name)
def test_a_demo_bundle_lints_clean(bundle: Path) -> None:
    findings = lint_json_file(str(bundle))
    assert [(d.severity, d.code, d.message) for d in findings] == []


@pytest.mark.parametrize("bundle", BUNDLES, ids=lambda path: path.name)
def test_a_demo_bundle_packs_under_its_manifest_name(bundle: Path) -> None:
    archive, name, cleanup = WorkflowClient(MagicMock())._prepare_upload_archive(str(bundle), None)
    try:
        with zipfile.ZipFile(archive) as zf:
            members = sorted(zf.namelist())
    finally:
        if cleanup:
            Path(archive).unlink()
    assert name == bundle.name
    assert members == ["README.md", "steps.py", "workflow.json"]
