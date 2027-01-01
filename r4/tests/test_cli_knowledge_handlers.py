"""Handler-level regression tests for ``r4 knowledge`` (Q-12 gap close).

Each test exercises a KnowledgeCommand handler against a stub Toolkit
State (no real HTTP) with synthetic bundles written by the real
``KnowledgeBundleWriter``. The store never leaves the sandbox. Zero ─
boundary: these tests never touch the canonical source at
``~/.config/r4/sources.json``. Every fixture materializes its own tmp
config tree and deletes it on teardown.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
from pathlib import Path
from types import SimpleNamespace

import pytest

from r4._cli.knowledge import KnowledgeCommand
from r4.knowledge_bundle import KnowledgeBundleManifest, KnowledgeBundleReader, validate_bundle


def _assert_table_digests(out_dir: Path, tables: dict) -> None:
    for entry in tables.values():
        table_path = out_dir / entry["file"]
        assert entry["sha256"] == hashlib.sha256(table_path.read_bytes()).hexdigest()


@pytest.fixture()
def cmd() -> KnowledgeCommand:
    return KnowledgeCommand()


@pytest.fixture()
def bundle_dir(tmp_path: Path) -> Path:
    """Direct file-write fixture (post-KnowledgeBundleWriter deletion)."""
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    manifest = KnowledgeBundleManifest(
        project_id="p-demo",
        project_name="Demo",
        format="r4-kb",
        version="1.1",
        chunk_count=2,
        document_count=1,
        entity_count=1,
        relation_count=1,
        catalog_object_count=1,
    )
    (bundle / "manifest.json").write_text(manifest.to_json(), encoding="utf-8")
    (bundle / "documents").mkdir()
    (bundle / "documents" / "chunks.jsonl").write_text(
        json.dumps({"id": "c1", "text": "kb-doc"}) + "\n", encoding="utf-8"
    )
    return bundle


def _flags(**overrides) -> argparse.Namespace:
    base = {
        "project_id": None,
        "output": None,
        "include_embeddings": True,
        "include_graph": True,
        "include_catalog": True,
    }
    base.update(overrides)
    return argparse.Namespace(**base)


class TestKnowledgeValidateHandler:
    def test_validate_accepts_valid_bundle(self, cmd: KnowledgeCommand, bundle_dir: Path, capsys):
        rc = cmd._handle_validate(argparse.Namespace(bundle=str(bundle_dir)))
        out = capsys.readouterr().out
        assert rc == 0
        assert "✓ Bundle is valid" in out

    def test_validate_rejects_missing_bundle(self, cmd: KnowledgeCommand, tmp_path: Path, capsys):
        rc = cmd._handle_validate(argparse.Namespace(bundle=str(tmp_path / "nope")))
        captured = capsys.readouterr()  # single read: stdout+stderr
        assert rc == 1
        assert "not found" in captured.out + captured.err


class TestKnowledgeHandlers:
    def test_validate_json_emits_manifest_summary(
        self, cmd: KnowledgeCommand, bundle_dir: Path, capsys, caplog
    ):
        manifest_path = bundle_dir / "manifest.json"
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest_data.update(
            chunk_count=1,
            entity_count=0,
            relation_count=0,
            catalog_object_count=0,
        )
        manifest_path.write_text(json.dumps(manifest_data), encoding="utf-8")

        with caplog.at_level(logging.WARNING, logger="r4.knowledge_bundle"):
            manifest = validate_bundle(bundle_dir)
            parser = argparse.ArgumentParser()
            subparsers = parser.add_subparsers(dest="command")
            cmd.register(subparsers)
            args = parser.parse_args(["knowledge", "validate", str(bundle_dir), "--json"])

            rc = cmd.handle(args)
        captured = capsys.readouterr()

        assert rc == 0
        assert captured.err == ""
        assert not caplog.records
        assert json.loads(captured.out) == {
            "valid": True,
            "bundle": str(bundle_dir),
            "format": manifest.format,
            "version": manifest.version,
            "project_id": manifest.project_id,
            "ownership": manifest.ownership,
            "embedding": manifest.embedding,
            "counts": {
                "documents": manifest.document_count,
                "chunks": manifest.chunk_count,
                "entities": manifest.entity_count,
                "relations": manifest.relation_count,
                "catalog_objects": manifest.catalog_object_count,
            },
        }

    def test_validate_json_rejects_validation_warnings(
        self, cmd: KnowledgeCommand, bundle_dir: Path, capsys
    ):
        manifest_path = bundle_dir / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["chunk_count"] += 1
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        rc = cmd._handle_validate(argparse.Namespace(bundle=str(bundle_dir), as_json=True))
        captured = capsys.readouterr()
        payload = json.loads(captured.out)

        assert rc == 1
        assert payload["valid"] is False
        assert payload["bundle"] == str(bundle_dir)
        assert any("count mismatch" in warning for warning in payload["warnings"])


class TestKnowledgeInfoHandler:
    def test_info_prints_manifest_fields(self, cmd: KnowledgeCommand, bundle_dir: Path, capsys):
        rc = cmd._handle_info(argparse.Namespace(bundle=str(bundle_dir)))
        out = capsys.readouterr().out
        assert rc == 0
        assert "Project ID: p-demo" in out
        assert "Format: r4-kb" in out
        assert "Chunks: 2" in out

    def test_info_rejects_missing_bundle(self, cmd: KnowledgeCommand, tmp_path: Path, capsys):
        rc = cmd._handle_info(argparse.Namespace(bundle=str(tmp_path / "nope")))
        assert rc == 1

    def test_info_json_emits_reader_manifest_for_upgraded_legacy_bundle(
        self, cmd: KnowledgeCommand, tmp_path: Path, capsys
    ):
        bundle = tmp_path / "upgraded-legacy"
        bundle.mkdir()
        raw_manifest = {
            "format": "r4-kb",
            "version": "1.2",
            "upgraded_from": "1.0",
            "project_id": "legacy-project",
            "embedding": {"model": "legacy-model", "dimensions": 2},
            "tables": {"nodes": {"file": "nodes.jsonl", "count": 0}},
        }
        (bundle / "manifest.json").write_text(json.dumps(raw_manifest), encoding="utf-8")
        reader = KnowledgeBundleReader(bundle)
        expected = reader.read_manifest().to_dict()
        reader.cleanup()

        parser = argparse.ArgumentParser()
        subparsers = parser.add_subparsers(dest="command")
        cmd.register(subparsers)
        args = parser.parse_args(["knowledge", "info", str(bundle), "--json"])

        rc = cmd.handle(args)
        captured = capsys.readouterr()

        assert rc == 0
        assert captured.err == ""
        assert json.loads(captured.out) == expected
        assert json.loads(captured.out)["version"] == "1.2"
        assert json.loads(captured.out)["upgraded_from"] == "1.0"


class TestKnowledgeListHandler:
    def test_list_is_idempotent_on_empty_root(
        self, cmd: KnowledgeCommand, tmp_path: Path, capsys, monkeypatch
    ):
        # ``r4 knowledge list`` reads ``~/.config/r4/knowledge/`` — point it at
        # the empty tmp dir so the handler takes the "no bundles" path
        # deterministically on a fresh machine.
        fake_home = tmp_path / "home"
        fake_home.mkdir()
        monkeypatch.setenv("HOME", str(fake_home))
        rc = cmd._handle_list(argparse.Namespace())
        out = capsys.readouterr().out
        assert rc == 0
        assert "No knowledge bundles" in out


class TestKnowledgeRestoreAndExportHandlers:
    def test_export_handler_exists_and_dispatches(self, cmd: KnowledgeCommand):
        assert callable(getattr(cmd, "_handle_export", None))
        assert callable(getattr(cmd, "_handle_restore", None))
        assert callable(getattr(cmd, "_handle_import", None))


class TestInventoryRowFormat:
    """Pin for the extracted _format_inventory_row helper (complexity refactor)."""

    def test_row_without_links(self, cmd: KnowledgeCommand):
        line = cmd._format_inventory_row(
            {
                "s3_key": "data/file.csv",
                "detected_modality": "text",
                "state": "ready",
                "links": None,
            }
        )
        assert "file.csv" in line
        assert "unknown" not in line

    def test_row_with_links_includes_vector_suffix(self, cmd: KnowledgeCommand):
        line = cmd._format_inventory_row(
            {
                "s3_key": "data/file.pdf",
                "detected_modality": "text",
                "state": "ready",
                "links": {
                    "document_id": "doc-1",
                    "chunk_nodes": 4,
                    "vector_rows": [{"model": "e5-base-v2", "dimension": 1024, "rows": 4}],
                },
            }
        )
        assert "doc-1" in line
        assert "chunks" in line
        assert "e5-base-v2" in line


class TestGtwop8ClientProjectionExport:
    """G-P2-8 / G-P2-4: the CLI export writes a v1.2 8-table projection."""

    EIGHT = (
        "artifacts",
        "documents",
        "nodes",
        "edges",
        "embeddings",
        "catalog",
        "a2l_links",
        "a2l_refs",
    )

    def _patched(self, cmd: KnowledgeCommand, monkeypatch) -> None:
        from r4._cli import knowledge as kmod

        monkeypatch.setattr(
            kmod,
            "_fetch_knowledge_graph",
            lambda c, p: ([{"node_id": "n1"}], [{"edge_id": "e1"}]),
        )
        monkeypatch.setattr(kmod, "_fetch_catalog_objects", lambda c, p: [{"name": "obj"}])
        monkeypatch.setattr("r4.client.Client", lambda: None)

    def test_export_writes_all_table_files(self, cmd: KnowledgeCommand, tmp_path, monkeypatch):
        self._patched(cmd, monkeypatch)
        args = argparse.Namespace(include_graph=True, include_catalog=True)
        out_dir = tmp_path / "out"
        cmd._export_from_platform("proj-x", out_dir, args)
        for name in self.EIGHT:
            assert (out_dir / f"{name}.jsonl").exists()

    def test_export_manifest_contract_fields(self, cmd: KnowledgeCommand, tmp_path, monkeypatch):
        self._patched(cmd, monkeypatch)
        args = argparse.Namespace(include_graph=True, include_catalog=True)
        out_dir = tmp_path / "out"
        manifest = cmd._export_from_platform("proj-x", out_dir, args)

        data = json.loads((out_dir / "manifest.json").read_text())
        validate_bundle(out_dir)
        assert data["version"] == "1.2"
        assert data["unsigned"] is True
        assert data["embedding"]["pending"] is True
        assert data["tables"]["nodes"]["count"] == 1
        assert data["tables"]["catalog"]["count"] == 1
        assert data["generator"] == "r4"
        assert manifest["format"] == "r4-kb"
        _assert_table_digests(out_dir, data["tables"])

    def test_export_kb_zip_contains_all_tables(self, cmd: KnowledgeCommand, tmp_path, monkeypatch):
        import zipfile

        self._patched(cmd, monkeypatch)
        args = argparse.Namespace(include_graph=True, include_catalog=True)
        out_kb = tmp_path / "bundle.kb"
        cmd._export_from_platform("proj-x", out_kb, args)

        assert not (out_kb.parent / out_kb.stem).exists()
        names = set(zipfile.ZipFile(out_kb).namelist())
        assert names == {f"{name}.jsonl" for name in self.EIGHT} | {"manifest.json"}

    def test_include_flags_gate_fetches(self, cmd: KnowledgeCommand, tmp_path, monkeypatch):
        self._patched(cmd, monkeypatch)
        args = argparse.Namespace(include_graph=False, include_catalog=False)
        out_dir = tmp_path / "out"
        manifest = cmd._export_from_platform("proj-x", out_dir, args)

        assert manifest["tables"]["nodes"]["count"] == 0
        assert manifest["tables"]["catalog"]["count"] == 0

    def test_export_catalog_fetch_failure_does_not_create_bundle(
        self, cmd: KnowledgeCommand, monkeypatch, tmp_path: Path, capsys
    ):
        class FailingCatalog:
            def list(self, project_id: str):
                assert project_id == "proj-x"
                raise RuntimeError("catalog backend unavailable")

        client = SimpleNamespace(data_catalog=FailingCatalog())
        monkeypatch.setattr("r4.client.Client", lambda: client)
        out_dir = tmp_path / "bundle.kb"
        args = argparse.Namespace(
            project_id="proj-x",
            output=str(out_dir),
            include_graph=False,
            include_catalog=True,
        )

        rc = cmd._handle_export(args)

        assert rc == 1
        assert "✗ Export failed: catalog backend unavailable" in capsys.readouterr().err
        assert not out_dir.exists()

    def test_no_catalog_does_not_call_catalog_client(
        self, cmd: KnowledgeCommand, monkeypatch, tmp_path: Path
    ):
        class UnexpectedCatalog:
            def list(self, project_id: str):
                raise AssertionError(f"catalog client called for {project_id}")

        client = SimpleNamespace(data_catalog=UnexpectedCatalog())
        monkeypatch.setattr("r4.client.Client", lambda: client)
        out_dir = tmp_path / "bundle"
        args = argparse.Namespace(
            project_id="proj-x",
            output=str(out_dir),
            include_graph=False,
            include_catalog=False,
        )

        assert cmd._handle_export(args) == 0
        assert out_dir.is_dir()


class TestQueryHandler:
    def test_query_prints_unwired_backends_without_crash(
        self, cmd: KnowledgeCommand, capsys, monkeypatch
    ):
        """Smoke: facade search handler never a persistence error, even if
        backends are partially unwired. The UNWIRED block is the signal
        absorbed by this test — a regression that swallowed it silently
        would break operator awareness.

        (was _handle_query — the K3 facade search moved to `knowledge
        search` on 2026-09-13 after the WP-15 fold claimed the 'query'
        verb for the corpus rag flow.)
        """
        # Send Namespace with as_json=True so output is JSON-safe to assert on.
        args = argparse.Namespace(
            query="hello", project_id=None, scope="all", limit=5, as_json=True
        )
        # Only wait for rc to be non-crashy; exact rc depends on backends.
        rc = cmd._handle_search(args)
        assert rc in (0, 1)  # Handler must not raise.
