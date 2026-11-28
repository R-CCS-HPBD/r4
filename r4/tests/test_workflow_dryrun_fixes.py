"""Workflow fixes from the tutorial dry run of 2026-11-23 (Part 2).

- An upload registers workflow.json's ``name``, not the folder name (the
  console passes no name, so ``x-wf/`` declaring ``x`` was not runnable as
  ``x``); lint warns when the two differ.
- ``r4 workflow watch`` reads the execution's top-level ``steps`` list and
  draws levels from ``depends_on`` (every step sat at ``L0 ○``).
- ``r4 workflow upload`` prints the typed error code (``version_exists``).
"""

from __future__ import annotations

import json
import zipfile
from argparse import Namespace
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as cli
from r4.errors import APIError
from r4.workflow_lint import lint_json_file
from r4.workflows import WorkflowClient

_MANIFEST = {
    "name": "x",
    "version": "1.0.0",
    "description": "Fans out two searches, then ranks them.",
    "source": {"type": "local_path", "path": "."},
    "steps": [
        {"name": "search_low", "entrypoint": "steps:Low", "depends_on": []},
        {"name": "search_high", "entrypoint": "steps:High", "depends_on": []},
        {"name": "rank", "entrypoint": "steps:Rank", "depends_on": ["search_low", "search_high"]},
    ],
}


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))


def _bundle(tmp_path: Path, folder: str = "x-wf", manifest: dict | None = None) -> Path:
    bundle = tmp_path / folder
    bundle.mkdir()
    text = json.dumps(manifest or _MANIFEST, indent=2)
    (bundle / "workflow.json").write_text(text, encoding="utf-8")
    (bundle / "steps.py").write_text("class Low: pass\n", encoding="utf-8")
    return bundle


def _client() -> WorkflowClient:
    return WorkflowClient(MagicMock())


def test_a_folder_upload_registers_the_manifest_name(tmp_path):
    archive, name, cleanup = _client()._prepare_upload_archive(str(_bundle(tmp_path)), None)
    if cleanup:
        Path(archive).unlink(missing_ok=True)
    assert name == "x"


def test_a_zip_upload_registers_the_manifest_name(tmp_path):
    zpath = tmp_path / "x-wf.zip"
    with zipfile.ZipFile(zpath, "w") as zf:
        zf.writestr("workflow.json", json.dumps(_MANIFEST))
        zf.writestr("steps.py", "class Low: pass\n")
    _archive, name, _cleanup = _client()._prepare_upload_archive(str(zpath), None)
    assert name == "x"


def test_an_explicit_name_still_wins(tmp_path):
    archive, name, cleanup = _client()._prepare_upload_archive(str(_bundle(tmp_path)), "other")
    if cleanup:
        Path(archive).unlink(missing_ok=True)
    assert name == "other"


def test_lint_warns_when_the_manifest_name_differs_from_the_folder(tmp_path):
    diags = lint_json_file(str(_bundle(tmp_path)))
    hits = [d for d in diags if d.code == "name_differs_from_folder"]
    assert len(hits) == 1
    assert hits[0].severity == "warning"
    assert '"x"' in hits[0].message and "x-wf" in hits[0].message


def test_lint_is_quiet_when_name_and_folder_match(tmp_path):
    diags = lint_json_file(str(_bundle(tmp_path, folder="x")))
    assert not [d for d in diags if d.code == "name_differs_from_folder"]


class _Wf:
    def __init__(self, steps):
        self._steps = steps

    def describe(self, name, version=None):
        return {"steps": self._steps}


def _detail(statuses: dict) -> dict:
    return {
        "status": "running",
        "workflow_name": "x",
        "results": None,
        "steps": [{"name": k, "status": v} for k, v in statuses.items()],
    }


def test_watch_shows_execution_step_statuses_and_levels():
    detail = _detail({"search_low": "succeeded", "search_high": "running", "rank": "pending"})
    frame = cli._watch_frame(_Wf(_MANIFEST["steps"]), detail, "wf-1")
    assert "L0 ● [STEP] search_low" in frame
    assert "L0 ◐ [STEP] search_high" in frame
    assert "L1 ○ [STEP] rank" in frame


def test_watch_marks_failed_and_skipped_steps():
    detail = _detail({"search_low": "failed", "search_high": "succeeded", "rank": "skipped"})
    frame = cli._watch_frame(_Wf(_MANIFEST["steps"]), detail, "wf-2")
    assert "✗ [STEP] search_low" in frame
    assert "⊘ [STEP] rank" in frame


def test_watch_takes_a_lone_string_depends_on():
    steps = [{"name": "a"}, {"name": "b", "depends_on": "a"}]
    frame = cli._watch_frame(_Wf(steps), _detail({"a": "succeeded"}), "wf-3")
    assert "L1 ○ [STEP] b" in frame


def test_watch_says_when_the_describe_has_no_depends_on():
    steps = [{"name": s["name"], "entrypoint": s["entrypoint"]} for s in _MANIFEST["steps"]]
    frame = cli._watch_frame(_Wf(steps), _detail({}), "wf-4")
    assert "sends no depends_on" in frame


def test_upload_prints_the_typed_error_code(capsys):
    wf = MagicMock()
    wf.upload.side_effect = APIError(
        "API error: 409: version 1.0.0 already exists with different content",
        status_code=409,
        error_code="workflows.version_exists",
    )
    rc = cli._cmd_upload(wf, Namespace(path="x-wf", name=None, as_json=False))
    err = capsys.readouterr().err
    assert rc == 1
    assert "code : workflows.version_exists" in err
    assert "bump `version`" in err
