"""D-41/K4: complete bundle refusals and plane-decision reports."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from r4._cli.knowledge import KnowledgeCommand
from r4.errors import APIError
from r4.knowledge_bundle import validate_bundle

_COLLISION_LINES = (
    "- nodes node_id=node-alpha (knowledge_nodes): content_hash: existing "
    "'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' / incoming 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'",
    "- artifacts artifact_id=artifact-beta (knowledge_artifacts): metadata: existing "
    "{'source_name': 'before.txt'} / incoming {'source_name': 'after.txt'}",
    "- documents ir_id=document-gamma (knowledge_ir): content: existing "
    "'the original document text' / incoming 'the changed document text'",
)
_COLLISION_DETAIL = "\n".join(
    (
        "Bundle import refused: 3 collisions",
        *_COLLISION_LINES,
        'diff: [{"plane": "nodes"}, {"plane": "artifacts"}, {"plane": "documents"}]',
    )
)
assert len(_COLLISION_DETAIL) > 400

_PLANE_DECISIONS = {
    "a2l": {"rows": 4, "new": 3, "identical": 1, "duplicates": 0},
    "nodes": {"rows": 8, "new": 5, "identical": 2, "duplicates": 1},
}


class _FakeKnowledge:
    def __init__(self, outcome):
        self.outcome = outcome

    def import_bundle(self, bundle, **_kwargs):
        assert Path(bundle).name == "bundle.kb"
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return {"status": "ok", "project_id": "proj-a", "import": self.outcome}

    def restore(self, bundle_dir, **_kwargs):
        assert bundle_dir == "/srv/bundle.kb"
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return {"status": "ok", "restore": self.outcome}


def _run_handler(monkeypatch, capsys, command: str, outcome, *, as_json: bool = False):
    import r4.client as client_module

    class _FakeClient:
        def __init__(self):
            self.knowledge = _FakeKnowledge(outcome)

    monkeypatch.setattr(client_module, "Client", _FakeClient)
    if command == "import":
        args = argparse.Namespace(
            bundle="bundle.kb", allow_unsigned=False, proposal_id=None, as_json=as_json
        )
        code = KnowledgeCommand()._import_to_platform(args, Path(args.bundle))
    else:
        args = argparse.Namespace(
            bundle_dir="/srv/bundle.kb",
            project_id=None,
            no_verify=False,
            allow_unsigned=False,
            as_json=as_json,
        )
        code = KnowledgeCommand()._handle_restore(args)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def _collision_error() -> APIError:
    body = json.dumps({"detail": _COLLISION_DETAIL})
    return APIError(
        f"API error: 400: {_COLLISION_DETAIL[:400]}",
        status_code=400,
        response_body=body,
    )


@pytest.mark.parametrize("command", ["import", "restore"])
def test_collision_refusal_is_complete_without_diff(monkeypatch, capsys, command):
    code, out, err = _run_handler(monkeypatch, capsys, command, _collision_error())

    assert code == 1
    assert out == ""
    lines = err.splitlines()
    assert lines[0] == f"✗ {command.title()} failed: Bundle import refused: 3 collisions"
    assert lines[1:4] == list(_COLLISION_LINES)
    assert not any(line.startswith("diff:") for line in lines)


@pytest.mark.parametrize("command", ["import", "restore"])
def test_collision_refusal_json_keeps_full_detail_and_diff(monkeypatch, capsys, command):
    code, out, err = _run_handler(monkeypatch, capsys, command, _collision_error(), as_json=True)

    assert code == 1
    assert out == ""
    assert err == f"✗ {command.title()} failed: {_COLLISION_DETAIL}\n"
    assert "diff: [" in err


@pytest.mark.parametrize("command", ["import", "restore"])
def test_older_one_line_refusal_is_unchanged(monkeypatch, capsys, command):
    detail = "knowledge identity collision — import aborted per ADR-032 #4: {}"
    error = APIError(
        f"API error: 400: {detail}",
        status_code=400,
        response_body=json.dumps({"detail": detail}),
    )

    code, out, err = _run_handler(monkeypatch, capsys, command, error)

    assert (code, out) == (1, "")
    assert err == f"✗ {command.title()} failed: API error: 400: {detail}\n"


@pytest.mark.parametrize("command", ["import", "restore"])
def test_non_api_error_is_unchanged(monkeypatch, capsys, command):
    code, out, err = _run_handler(monkeypatch, capsys, command, RuntimeError("offline"))

    assert (code, out) == (1, "")
    assert err == f"✗ {command.title()} failed: offline\n"


class _FakeRestoreHatchBridge:
    def __init__(self):
        self.calls = []

    async def install_package(self, package_name, *, source, source_url=None, on_progress=None):
        self.calls.append((package_name, source.value, source_url))
        if package_name == "broken-tools":
            raise RuntimeError("registry package not found")
        return SimpleNamespace(
            name=package_name,
            version="1.0.0",
            install_path="/tmp/hatch-package",
            tools=[],
        )


def _restore_args(*, install_missing=False):
    return argparse.Namespace(
        bundle_dir="/srv/bundle.kb",
        project_id=None,
        no_verify=False,
        allow_unsigned=False,
        as_json=True,
        install_missing_mcp_refs=install_missing,
    )


def _patch_restore_client(monkeypatch, outcome):
    import r4.client as client_module

    class _FakeClient:
        def __init__(self):
            self.knowledge = _FakeKnowledge(outcome)

    monkeypatch.setattr(client_module, "Client", _FakeClient)


def test_restore_installs_missing_mcp_refs(monkeypatch, capsys):
    from r4._cli import mcp as mcp_cli

    outcome = {
        "project_id": "proj-a",
        "verified": True,
        "mcp_refs_missing": ["microscope-ctl", "broken-tools"],
    }
    bridge = _FakeRestoreHatchBridge()
    _patch_restore_client(monkeypatch, outcome)
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", lambda client, registry=None: bridge)

    code = KnowledgeCommand()._handle_restore(_restore_args(install_missing=True))

    assert code == 0
    payload = json.loads(capsys.readouterr().out)["restore"]
    assert payload["mcp_refs_missing"] == ["microscope-ctl", "broken-tools"]
    assert payload["mcp_refs_installed"] == ["microscope-ctl"]
    assert payload["mcp_refs_unresolved"] == ["broken-tools"]
    assert bridge.calls == [
        ("microscope-ctl", "registry", None),
        ("broken-tools", "registry", None),
    ]


def test_restore_does_not_install_missing_mcp_refs_by_default(monkeypatch, capsys):
    from r4._cli import mcp as mcp_cli

    outcome = {"project_id": "proj-a", "mcp_refs_missing": ["microscope-ctl"]}
    bridge = _FakeRestoreHatchBridge()
    _patch_restore_client(monkeypatch, outcome)
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", lambda client, registry=None: bridge)

    code = KnowledgeCommand()._handle_restore(_restore_args())

    assert code == 0
    payload = json.loads(capsys.readouterr().out)["restore"]
    assert payload["mcp_refs_missing"] == ["microscope-ctl"]
    assert "mcp_refs_installed" not in payload
    assert "mcp_refs_unresolved" not in payload
    assert bridge.calls == []


def test_restore_leaves_unsupported_mcp_refs_unresolved(monkeypatch, capsys):
    from r4._cli import mcp as mcp_cli

    outcome = {"project_id": "proj-a", "mcp_refs_missing": ["project:rag-literature"]}
    bridge = _FakeRestoreHatchBridge()
    _patch_restore_client(monkeypatch, outcome)
    monkeypatch.setattr(mcp_cli, "_hatch_bridge", lambda client, registry=None: bridge)

    code = KnowledgeCommand()._handle_restore(_restore_args(install_missing=True))

    assert code == 0
    payload = json.loads(capsys.readouterr().out)["restore"]
    assert payload["mcp_refs_installed"] == []
    assert payload["mcp_refs_unresolved"] == ["project:rag-literature"]
    assert bridge.calls == []


@pytest.mark.parametrize("command", ["import", "restore"])
def test_success_prints_plane_decisions_and_unbound_a2l_rows(monkeypatch, capsys, command):
    result = {
        "verified": True,
        "plane_decisions": _PLANE_DECISIONS,
        "a2l_rows_unbound": 2,
    }

    code, out, err = _run_handler(monkeypatch, capsys, command, result)

    assert (code, err) == (0, "")
    assert "  Plane a2l: rows=4, new=3, identical=1, duplicates=0\n" in out
    assert "  Plane nodes: rows=8, new=5, identical=2, duplicates=1\n" in out
    assert out.index("Plane a2l:") < out.index("Plane nodes:")
    assert "  A2L rows unbound: 2\n" in out


@pytest.mark.parametrize("command", ["import", "restore"])
def test_success_without_new_fields_keeps_legacy_output(monkeypatch, capsys, command):
    code, out, err = _run_handler(monkeypatch, capsys, command, {"verified": True})

    assert (code, err) == (0, "")
    expected = (
        "✓ Imported (manifest verified; table contents not pinned) into project proj-a\n"
        if command == "import"
        else "✓ Restore complete (verified) — project: None\n"
    )
    assert out == expected


def test_validate_bundle_accepts_a2l_artifact_ref(tmp_path):
    bundle = tmp_path / "bundle.kb"
    bundle.mkdir()
    rows = {
        "artifacts": [],
        "documents": [],
        "nodes": [],
        "edges": [],
        "embeddings": [],
        "node_embeddings": [],
        "catalog": [],
        "a2l_links": [
            {
                "artifact_ref": "artifact-a",
                "link_id": "link-a",
                "target": "https://example.invalid/a2l/a",
            }
        ],
        "a2l_refs": [],
    }
    manifest = {
        "format": "r4-kb",
        "version": "1.2",
        "project_id": "proj-a",
        "embedding": {"model": "", "dimensions": 0, "pending": True},
        "tables": {
            name: {"count": len(table_rows), "file": f"{name}.jsonl"}
            for name, table_rows in rows.items()
        },
    }
    (bundle / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    for name, table_rows in rows.items():
        text = "".join(json.dumps(row) + "\n" for row in table_rows)
        (bundle / f"{name}.jsonl").write_text(text, encoding="utf-8")

    validated = validate_bundle(bundle)

    assert validated.tables["a2l_links"]["count"] == 1
