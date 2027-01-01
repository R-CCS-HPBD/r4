"""The workflow upload contract on the client (2026-10-02).

`r4 workflow upload` refuses before the round trip what UMRS would refuse —
r4_contracts.workflow_package: a description and every step's depends_on
are mandatory — and `r4 workflow lint <bundle>` lists the same problems
with line numbers (warnings never fail it).
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from r4.errors import R4Error
from r4.workflow_lint import format_diagnostics, lint_json_file
from r4.workflow_selection import validate_selection
from r4.workflows import WorkflowClient

_GOOD = {
    "name": "seg",
    "version": "1.0.0",
    "description": "Segments an image, then measures each region.",
    "source": {"type": "local_path", "path": "."},
    "steps": [
        {"name": "segment", "entrypoint": "steps:Segment", "depends_on": []},
        {"name": "measure", "entrypoint": "steps:Measure", "depends_on": ["segment"]},
    ],
}


def _off_contract() -> dict:
    wf = json.loads(json.dumps(_GOOD))
    wf["description"] = ""
    del wf["steps"][1]["depends_on"]
    return wf


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))


def _bundle(tmp_path: Path, manifest: dict, name: str = "seg") -> Path:
    bundle = tmp_path / name
    bundle.mkdir()
    (bundle / "workflow.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (bundle / "steps.py").write_text("class Segment: pass\nclass Measure: pass\n", encoding="utf-8")
    return bundle


def _upload_path(tmp_path: Path, manifest: dict, kind: str) -> Path:
    if kind == "directory":
        return _bundle(tmp_path, manifest)
    archive = tmp_path / "seg.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("seg/workflow.json", json.dumps(manifest))
        zf.writestr("seg/steps.py", "class Segment: pass\nclass Measure: pass\n")
    return archive


def _client():
    from r4.config import Config, TransportMode

    transport = MagicMock()
    http = MagicMock()
    http.post.return_value = SimpleNamespace(
        status_code=202,
        json=lambda: {
            "status": "ok",
            "workflow_name": "seg",
            "accepted": True,
            "source_path": "/srv/seg",
            "message": "uploaded",
        },
    )
    parent = MagicMock()
    parent.router = None
    parent.config = Config(
        project_id="p",
        gateway_url="http://gw:8000",
        umrs_username="alice",
        transport_mode=TransportMode.DIRECT,
    )
    parent.transport = transport
    parent._ensure_transport_connected.return_value = True
    parent._get_username.return_value = "alice"
    parent._api_prefix = "/umrs"
    return WorkflowClient(parent), transport, http


def test_an_off_contract_bundle_is_refused_before_anything_is_sent(tmp_path):
    client, transport, http = _client()
    bundle = _bundle(tmp_path, _off_contract())
    with pytest.raises(R4Error) as exc:
        client.upload(str(bundle))
    message = str(exc.value)
    assert "does not meet the upload contract" in message
    assert "(1) description: missing" in message
    assert '(2) steps[1] "measure".depends_on: missing' in message
    assert f"r4 workflow lint {bundle}" in message
    transport.request_workflow_upload.assert_not_called()
    http.post.assert_not_called()


def test_an_off_contract_zip_is_refused_too(tmp_path):
    client, transport, http = _client()
    archive = tmp_path / "seg.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr(
            "seg/workflow.json", json.dumps(_off_contract())
        )  # one level deep, as UMRS reads it
    with pytest.raises(R4Error, match="description: missing"):
        client.upload(str(archive))
    transport.request_workflow_upload.assert_not_called()
    http.post.assert_not_called()


def test_a_bundle_meeting_the_contract_is_packed_for_upload(tmp_path):
    client, _transport, _http = _client()
    archive, name, cleanup = client._prepare_upload_archive(str(_bundle(tmp_path, _GOOD)), None)
    try:
        assert name == "seg" and cleanup
        with zipfile.ZipFile(archive) as zf:
            assert json.loads(zf.read("workflow.json")) == _GOOD
    finally:
        Path(archive).unlink()


def test_lint_lists_the_problems_with_lines(tmp_path):
    bundle = _bundle(tmp_path, _off_contract())
    diagnostics = lint_json_file(str(bundle))
    assert [d.code for d in diagnostics] == ["missing_description", "missing_depends_on"]
    assert all(d.severity == "error" for d in diagnostics)
    text = (bundle / "workflow.json").read_text().splitlines()
    assert '"name": "measure"' in text[diagnostics[1].line - 1]
    assert "error: [missing_depends_on]" in format_diagnostics(diagnostics)


def test_lint_reports_advice_as_warnings_only(tmp_path):
    wf = json.loads(json.dumps(_GOOD))
    wf["steps"][0].update(
        entrypoint="umrs.pipeline_sdk.templates.llm_step:LLMStep",
        config={"model": "{{model}}", "prompt_template": "Answer {{ params.question }}"},
    )
    diagnostics = lint_json_file(str(_bundle(tmp_path, wf) / "workflow.json"))
    assert {d.code for d in diagnostics} == {"unfilled_placeholder", "undeclared_params"}
    assert all(d.severity == "warning" for d in diagnostics)


def test_lint_still_checks_knowledge_drafts_as_drafts(tmp_path):
    draft = tmp_path / "draft.json"
    draft.write_text(
        json.dumps({"workflow_id": "not-a-uuid", "name": "d", "steps": []}), encoding="utf-8"
    )
    codes = {d.code for d in lint_json_file(str(draft))}
    assert codes and not codes & {"missing_description", "missing_depends_on"}


def test_the_workflow_ops_reference_example_meets_the_contract():
    """The bundle agents copy (workflow_ops/references/workflow-bundle.md)
    passes the upload contract with no error and no advice."""
    import re

    from r4_contracts.workflow_package import workflow_package_problems

    reference = (
        Path(__file__).resolve().parents[1]
        / "src/r4/companion/builtin/workflow_ops/references/workflow-bundle.md"
    )
    block = re.search(
        r"## workflow\.json \(annotated\)\s+```json\n(.*?)```", reference.read_text(), re.S
    )
    assert block, "annotated workflow.json block missing"
    assert workflow_package_problems(json.loads(block.group(1))) == []
    # 2026-11-23: also what r4 lint and the upload pre-check refuse (the
    # reference carried "version": "1.0", which ADR-113 servers refuse).
    from r4.workflow_lint import lint_bundle_manifest
    from r4.workflows import _check_upload_contract

    assert lint_bundle_manifest(block.group(1), file_path="workflow.json") == []
    _check_upload_contract(block.group(1).encode(), "workflow-bundle.md")


def test_the_upload_zip_leaves_out_caches_and_finder_litter(tmp_path):
    """A dry run (run_local.py) leaves __pycache__/*.pyc in the bundle; packed,
    they changed the version's digest with no source edit (ADR-113 D-4)."""
    from r4.workflows import _zip_directory

    bundle = _bundle(tmp_path, _GOOD)
    (bundle / "__pycache__").mkdir()
    (bundle / "__pycache__" / "steps.cpython-311.pyc").write_bytes(b"\0")
    (bundle / "stale.pyc").write_bytes(b"\0")
    (bundle / ".DS_Store").write_bytes(b"\0")
    (bundle / "data").mkdir()
    (bundle / "data" / "picks.csv").write_text("a,b\n", encoding="utf-8")
    (bundle / "data" / "__pycache__").mkdir()
    (bundle / "data" / "__pycache__" / "x.pyc").write_bytes(b"\0")
    archive = Path(_zip_directory(bundle))
    try:
        with zipfile.ZipFile(archive) as zf:
            names = sorted(zf.namelist())
    finally:
        archive.unlink()
    assert names == ["data/picks.csv", "steps.py", "workflow.json"]


def test_an_upload_with_a_two_part_version_is_refused_before_anything_is_sent(tmp_path):
    client, transport, http = _client()
    wf = json.loads(json.dumps(_GOOD))
    wf["version"] = "1.0"
    with pytest.raises(R4Error) as exc:
        client.upload(str(_bundle(tmp_path, wf)))
    assert "ADR-113" in str(exc.value) and '"1.0.0"' in str(exc.value)
    transport.request_workflow_upload.assert_not_called()
    http.post.assert_not_called()


@pytest.mark.parametrize(
    "value",
    [0, -1, True, False, 1.5, "2"],
    ids=["zero", "negative", "true", "false", "non-integer", "string"],
)
def test_invalid_max_concurrent_children_is_refused_before_upload(value):
    selection = {"param": "videos", "form": "refs", "max_concurrent_children": value}

    with pytest.raises(ValueError, match=r"selection\.max_concurrent_children"):
        validate_selection(selection)


@pytest.mark.parametrize("kind", ["directory", "zip"])
@pytest.mark.parametrize(
    ("controls", "problem"),
    [
        ({"mode": "sometimes"}, "selection.mode"),
        ({"chunk_items": 0}, "selection.chunk_items"),
        ({"mode": "one_run", "chunk_items": 2}, "selection.chunk_items"),
        ({"chunk_items": 2}, "selection.chunk_items"),
        ({"param": None}, "selection.param"),
        ({"param": ""}, "selection.param"),
        ({"param": "   "}, "selection.param"),
        ({"param": 7}, "selection.param"),
        ({"form": None}, "selection.form"),
        ({"form": "files"}, "selection.form"),
        ({"form": []}, "selection.form"),
        ({"accept": ".mp4"}, "selection.accept"),
        ({"accept": None}, "selection.accept"),
        ({"accept": ["mp4"]}, "selection.accept"),
        ({"accept": [""]}, "selection.accept"),
        ({"accept": ["."]}, "selection.accept"),
        ({"accept": [1]}, "selection.accept"),
        ({"max_items": 0}, "selection.max_items"),
        ({"max_items": -1}, "selection.max_items"),
        ({"max_items": True}, "selection.max_items"),
        ({"max_items": 1.5}, "selection.max_items"),
        ({"max_items": "2"}, "selection.max_items"),
        ({"max_bytes": 0}, "selection.max_bytes"),
        ({"max_bytes": -1}, "selection.max_bytes"),
        ({"max_bytes": False}, "selection.max_bytes"),
        ({"max_bytes": 1.5}, "selection.max_bytes"),
        ({"max_bytes": "2"}, "selection.max_bytes"),
        ({"max_total_bytes": 0}, "selection.max_total_bytes"),
        ({"max_bytes": 2, "max_total_bytes": 2}, "selection.max_bytes"),
    ],
)
def test_invalid_selection_declarations_are_refused_before_upload(
    tmp_path, kind, controls, problem
):
    client, transport, http = _client()
    manifest = json.loads(json.dumps(_GOOD))
    manifest["selection"] = {"param": "videos", "form": "refs", **controls}

    with pytest.raises(R4Error) as exc:
        client.upload(str(_upload_path(tmp_path, manifest, kind)))

    message = str(exc.value)
    assert "does not meet the upload contract" in message
    assert problem in message
    transport.request_workflow_upload.assert_not_called()
    http.post.assert_not_called()


def test_upload_rejects_non_object_selection(tmp_path):
    client, transport, http = _client()
    manifest = json.loads(json.dumps(_GOOD))
    manifest["selection"] = ["videos"]

    with pytest.raises(R4Error, match=r"selection.*must be an object"):
        client.upload(str(_bundle(tmp_path, manifest)))

    transport.request_workflow_upload.assert_not_called()
    http.post.assert_not_called()


@pytest.mark.parametrize("kind", ["directory", "zip"])
@pytest.mark.parametrize(
    "selection",
    [
        None,
        {"mode": "one_run"},
        {"mode": "chunked", "chunk_items": 2},
        {"accept": [".MP4", ".mov"], "max_items": 2, "max_bytes": 1024},
        {"form": "stems", "max_total_bytes": 1024},
    ],
    ids=["without-selection", "one-run", "chunked", "limits", "legacy-byte-limit"],
)
def test_valid_selection_declarations_still_upload(tmp_path, kind, selection):
    client, transport, http = _client()
    manifest = json.loads(json.dumps(_GOOD))
    if selection is not None:
        manifest["selection"] = {"param": "videos", "form": "refs", **selection}

    with patch("httpx.Client") as http_client:
        http_client.return_value.__enter__.return_value = http
        result = client.upload(str(_upload_path(tmp_path, manifest, kind)))

    assert result.accepted is True
    http.post.assert_called_once()
    assert http.post.call_args.args[0] == "http://gw:8000/umrs/workflows/upload"
    assert http.post.call_args.kwargs["data"] == {"workflow_name": "seg"}
    transport.request_workflow_upload.assert_not_called()
