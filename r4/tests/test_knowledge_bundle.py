"""Tests for the Knowledge Bundle Format (ADR-013, INV-13)."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

import pytest

from r4.knowledge_bundle import (
    BUNDLE_ACCEPTED_VERSIONS,
    BUNDLE_FORMAT,
    BUNDLE_VERSION,
    KnowledgeBundleManifest,
    KnowledgeBundleReader,
    validate_bundle,
)


def _write_flat_bundle(
    path: Path,
    *,
    manifest: KnowledgeBundleManifest | None = None,
    chunks: list[dict] | None = None,
    embeddings: list[dict] | None = None,
    entities: list[dict] | None = None,
    relations: list[dict] | None = None,
    catalog: list[dict] | None = None,
) -> Path:
    """Direct file-write replacement for the deleted KnowledgeBundleWriter."""
    path.mkdir(parents=True, exist_ok=True)
    manifest = manifest or KnowledgeBundleManifest(
        project_id="test-project",
        project_name="Test Project",
        created_at=KnowledgeBundleManifest.now(),
    )
    (path / "manifest.json").write_text(manifest.to_json(), encoding="utf-8")
    for rel, rows in {
        "documents/chunks.jsonl": chunks,
        "embeddings/embeddings.jsonl": embeddings,
    }.items():
        _write_jsonl(path / rel, rows)
    _write_graph_and_catalog(path, entities, relations, catalog)
    return path


def _write_jsonl(path: Path, rows: list[dict] | None) -> None:
    """Write rows as JSONL if any (no-op for empty/None)."""
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")


def _write_graph_and_catalog(
    path: Path,
    entities: list[dict] | None,
    relations: list[dict] | None,
    catalog: list[dict] | None,
) -> None:
    """Write graph JSON pair and catalog JSON (each conditional on content)."""
    if entities or relations:
        (path / "graph").mkdir()
        (path / "graph/entities.json").write_text(
            json.dumps(list(entities or [])), encoding="utf-8"
        )
        (path / "graph/relations.json").write_text(
            json.dumps(list(relations or [])), encoding="utf-8"
        )
    if catalog:
        (path / "catalog").mkdir()
        (path / "catalog/catalog.json").write_text(json.dumps(catalog), encoding="utf-8")


# ---------------------------------------------------------------------------
# Manifest Tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("version", "upgraded_from"),
    [("1.2", "1.2"), ("1.2", "1.3"), ("1.3", "1.3")],
)
def test_manifest_rejects_upgrade_provenance_from_a_newer_schema(
    version: str,
    upgraded_from: str,
) -> None:
    with pytest.raises(ValueError, match="upgraded_from.*older"):
        KnowledgeBundleManifest.from_dict({"version": version, "upgraded_from": upgraded_from})


class TestKnowledgeBundleManifest:
    def test_default_values(self) -> None:
        manifest = KnowledgeBundleManifest()
        assert manifest.format == BUNDLE_FORMAT
        assert manifest.version == BUNDLE_VERSION
        assert manifest.embedding_model == "intfloat/e5-base-v2"
        assert manifest.embedding_dimension == 768

    def test_to_dict(self) -> None:
        manifest = KnowledgeBundleManifest(
            project_id="test-project",
            project_name="Test Project",
            chunk_count=42,
        )
        d = manifest.to_dict()
        assert d["project_id"] == "test-project"
        assert d["chunk_count"] == 42
        assert d["format"] == BUNDLE_FORMAT

    def test_to_json(self) -> None:
        manifest = KnowledgeBundleManifest(project_id="test")
        j = manifest.to_json()
        data = json.loads(j)
        assert data["project_id"] == "test"

    def test_from_dict(self) -> None:
        data = {
            "format": "r4-kb",
            "version": "1.0",
            "project_id": "my-project",
            "project_name": "My Project",
            "created_at": "2026-07-05T12:00:00Z",
            "embedding_model": "intfloat/e5-base-v2",
            "embedding_dimension": 768,
            "document_count": 10,
            "chunk_count": 50,
            "entity_count": 20,
            "relation_count": 30,
            "catalog_object_count": 10,
        }
        manifest = KnowledgeBundleManifest.from_dict(data)
        assert manifest.project_id == "my-project"
        assert manifest.chunk_count == 50
        assert manifest.skills == []
        assert manifest.mcp_configs == []
        assert manifest.tables == {}

    @pytest.mark.parametrize("value", [[], "scalar", None], ids=["array", "scalar", "null"])
    def test_from_dict_rejects_non_object_root(self, value: object) -> None:
        with pytest.raises(ValueError, match="Manifest root must be a JSON object"):
            KnowledgeBundleManifest.from_dict(value)  # type: ignore[arg-type]

    @pytest.mark.parametrize("value", [[], "scalar", None], ids=["array", "scalar", "null"])
    def test_from_file_rejects_non_object_root(self, tmp_path: Path, value: object) -> None:
        manifest_path = tmp_path / "manifest.json"
        manifest_path.write_text(json.dumps(value), encoding="utf-8")

        with pytest.raises(ValueError, match="Manifest root must be a JSON object"):
            KnowledgeBundleManifest.from_file(manifest_path)

    @pytest.mark.parametrize(
        "field",
        ["document_count", "chunk_count", "entity_count", "relation_count", "catalog_object_count"],
    )
    @pytest.mark.parametrize("value", ["many", None, [], {}, 1.5, True, False])
    def test_from_dict_rejects_non_integer_counts(self, field: str, value: object) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}' must be an integer"):
            KnowledgeBundleManifest.from_dict({field: value})

    @pytest.mark.parametrize(
        "field",
        ["document_count", "chunk_count", "entity_count", "relation_count", "catalog_object_count"],
    )
    @pytest.mark.parametrize("value", [0, 1, 42])
    def test_from_dict_accepts_integer_counts(self, field: str, value: int) -> None:
        manifest = KnowledgeBundleManifest.from_dict({field: value})

        assert getattr(manifest, field) == value

    def test_from_dict_defaults_omitted_counts_to_zero(self) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"version": "1.0"})

        assert (
            manifest.document_count,
            manifest.chunk_count,
            manifest.entity_count,
            manifest.relation_count,
            manifest.catalog_object_count,
        ) == (0, 0, 0, 0, 0)

    def test_upgrade_provenance_roundtrip(self) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"version": "1.2", "upgraded_from": "1.0"})

        assert manifest.upgraded_from == "1.0"
        assert manifest.to_dict()["upgraded_from"] == "1.0"
        assert KnowledgeBundleManifest.from_dict(manifest.to_dict()).upgraded_from == "1.0"

    @pytest.mark.parametrize("version", ["1.0", "1.1"])
    def test_legacy_version_records_upgrade_provenance(self, version: str) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"version": version})

        assert manifest.upgraded_from == version
        assert manifest.to_dict()["upgraded_from"] == version

    def test_current_version_has_no_upgrade_provenance(self) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"version": BUNDLE_VERSION})

        assert manifest.upgraded_from == ""
        assert manifest.to_dict()["upgraded_from"] == ""

    @pytest.mark.parametrize("field", ["skills", "mcp_configs", "tables"])
    def test_from_dict_rejects_null_collections(self, field: str) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}' must not be null"):
            KnowledgeBundleManifest.from_dict({field: None})

    @pytest.mark.parametrize(
        "entry", [[], "nodes.jsonl", 1, None], ids=["array", "string", "integer", "null"]
    )
    def test_from_dict_rejects_non_object_table_entries(self, entry: object) -> None:
        with pytest.raises(ValueError, match="Manifest table 'nodes' must be an object"):
            KnowledgeBundleManifest.from_dict({"tables": {"nodes": entry}})

    @pytest.mark.parametrize(
        "entry",
        [
            {"count": 1},
            {"file": None},
            {"file": ""},
            {"file": "."},
            {"file": ".."},
            {"file": "../nodes.jsonl"},
            {"file": "nested/nodes.jsonl"},
            {"file": "/nodes.jsonl"},
            {"file": 7},
        ],
        ids=[
            "missing",
            "null",
            "empty",
            "dot",
            "dotdot",
            "parent",
            "nested",
            "absolute",
            "integer",
        ],
    )
    def test_from_dict_rejects_missing_or_unsafe_table_file_names(self, entry: dict) -> None:
        with pytest.raises(
            ValueError, match="Manifest table 'nodes' file must be a plain file name"
        ):
            KnowledgeBundleManifest.from_dict({"tables": {"nodes": entry}})

    @pytest.mark.parametrize(
        "digest",
        [None, 7, "", "0" * 63, "0" * 65, "g" * 64, "A" * 64, "0" * 64 + "\n"],
        ids=[
            "null",
            "integer",
            "empty",
            "short",
            "long",
            "non-hex",
            "uppercase",
            "trailing-newline",
        ],
    )
    def test_from_dict_rejects_malformed_table_digests(self, digest: object) -> None:
        entry = {"file": "nodes.jsonl", "sha256": digest}
        with pytest.raises(
            ValueError, match="Manifest table 'nodes' sha256 must be 64 lowercase hex"
        ):
            KnowledgeBundleManifest.from_dict({"tables": {"nodes": entry}})

    @pytest.mark.parametrize(
        "count",
        [None, -1, 1.5, "1", True, False],
        ids=["null", "negative", "float", "string", "true", "false"],
    )
    def test_from_dict_rejects_invalid_table_counts(self, count: object) -> None:
        entry = {"file": "nodes.jsonl", "count": count}
        with pytest.raises(
            ValueError, match="Manifest table 'nodes' count must be a nonnegative integer"
        ):
            KnowledgeBundleManifest.from_dict({"tables": {"nodes": entry}})

    def test_from_dict_accepts_pinned_and_legacy_table_entries(self) -> None:
        tables = {
            "nodes": {"file": "nodes.jsonl", "sha256": "0" * 64, "count": 0},
            "edges": {"file": "edges.jsonl"},
        }

        manifest = KnowledgeBundleManifest.from_dict({"tables": tables})

        assert manifest.tables == tables

    @pytest.mark.parametrize("version", ["0.9", "2.0", " 1.2", "1.2 ", "1.2\n"])
    def test_from_dict_rejects_unknown_upgrade_provenance(self, version: str) -> None:
        with pytest.raises(ValueError, match="upgraded_from.*accepted bundle version"):
            KnowledgeBundleManifest.from_dict({"upgraded_from": version})

    @pytest.mark.parametrize("version", ["1.0", "1.1", "1.2"])
    def test_from_dict_accepts_known_upgrade_provenance(self, version: str) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"version": "1.3", "upgraded_from": version})

        assert manifest.upgraded_from == version

    def test_from_dict_accepts_empty_upgrade_provenance(self) -> None:
        manifest = KnowledgeBundleManifest.from_dict({"upgraded_from": ""})

        assert manifest.upgraded_from == ""

    @pytest.mark.parametrize("field", ["skills", "mcp_configs"])
    @pytest.mark.parametrize("value", ["skill", 1, True, {}])
    def test_from_dict_rejects_non_array_collections(self, field: str, value: object) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}'"):
            KnowledgeBundleManifest.from_dict({field: value})

    @pytest.mark.parametrize("field", ["embedding", "tables", "catalog", "ownership", "identity"])
    @pytest.mark.parametrize("value", ["bad", [], 1, True, None])
    def test_from_dict_rejects_non_object_fields(self, field: str, value: object) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}'"):
            KnowledgeBundleManifest.from_dict({field: value})

    @pytest.mark.parametrize("field", ["unsigned", "chunk_text"])
    @pytest.mark.parametrize("value", ["false", 0, 1, None, [], {}])
    def test_from_dict_rejects_non_boolean_fields(self, field: str, value: object) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}'"):
            KnowledgeBundleManifest.from_dict({field: value})

    @pytest.mark.parametrize(
        "field",
        [
            "format",
            "version",
            "project_id",
            "project_name",
            "generator",
            "generator_version",
            "exported_at",
            "embedding_model",
            "upgraded_from",
            "signature",
        ],
    )
    @pytest.mark.parametrize("value", [None, 1, True, [], {}])
    def test_from_dict_rejects_non_string_scalar_fields(self, field: str, value: object) -> None:
        with pytest.raises(ValueError, match=rf"Manifest field '{field}' must be a string"):
            KnowledgeBundleManifest.from_dict({field: value})

    @pytest.mark.parametrize("value", [123, 1.5, True, False, None, [], {}])
    def test_from_dict_rejects_non_string_created_at(self, value: object) -> None:
        with pytest.raises(ValueError, match="Manifest field 'created_at' must be a string"):
            KnowledgeBundleManifest.from_dict({"created_at": value})

        valid = KnowledgeBundleManifest.from_dict({"created_at": "2026-12-18T00:00:00+00:00"})
        assert valid.created_at == "2026-12-18T00:00:00+00:00"

    @pytest.mark.parametrize("value", [None, 1, True, [], {}])
    def test_from_dict_rejects_non_string_embedding_model(self, value: object) -> None:
        with pytest.raises(ValueError, match="Manifest field 'embedding.model' must be a string"):
            KnowledgeBundleManifest.from_dict({"embedding": {"model": value}})

    @pytest.mark.parametrize("value", ["768", None, [], {}, 1.5, True, False])
    def test_from_dict_rejects_non_integer_embedding_dimensions(self, value: object) -> None:
        with pytest.raises(
            ValueError, match="Manifest field 'embedding.dimensions' must be an integer"
        ):
            KnowledgeBundleManifest.from_dict({"embedding": {"dimensions": value}})

    @pytest.mark.parametrize("value", ["768", None, [], {}, 1.5, True, False])
    def test_from_dict_rejects_non_integer_legacy_embedding_dimension(self, value: object) -> None:
        with pytest.raises(
            ValueError, match="Manifest field 'embedding_dimension' must be an integer"
        ):
            KnowledgeBundleManifest.from_dict({"embedding_dimension": value})

    @pytest.mark.parametrize("dimensions", [-1, -768])
    def test_from_dict_rejects_negative_legacy_embedding_dimensions(self, dimensions: int) -> None:
        """Reject negatives; zero remains valid legacy unpinned metadata."""
        with pytest.raises(
            ValueError, match="Manifest field 'embedding_dimension' must be a nonnegative integer"
        ):
            KnowledgeBundleManifest.from_dict({"embedding_dimension": dimensions})

        unpinned = KnowledgeBundleManifest.from_dict({"embedding_dimension": 0})
        assert unpinned.embedding_dimension == 0

    @pytest.mark.parametrize("dimensions", [0, -1])
    def test_from_dict_rejects_non_positive_non_pending_embedding_dimensions(
        self, dimensions: int
    ) -> None:
        with pytest.raises(
            ValueError,
            match="Manifest field 'embedding.dimensions' must be greater than zero",
        ):
            KnowledgeBundleManifest.from_dict(
                {
                    "embedding": {
                        "model": "e5-base-v2",
                        "dimensions": dimensions,
                        "pending": False,
                    }
                }
            )

    @pytest.mark.parametrize(
        ("dimensions", "pending"),
        [(0, True), (1, False), (1, True)],
    )
    def test_from_dict_accepts_valid_embedding_dimensions(
        self, dimensions: int, pending: bool
    ) -> None:
        manifest = KnowledgeBundleManifest.from_dict(
            {
                "embedding": {
                    "model": "e5-base-v2",
                    "dimensions": dimensions,
                    "pending": pending,
                }
            }
        )

        assert manifest.embedding["dimensions"] == dimensions
        assert manifest.embedding["pending"] is pending

    @pytest.mark.parametrize("value", ["false", 0, 1, None, [], {}])
    def test_from_dict_rejects_non_boolean_embedding_pending(self, value: object) -> None:
        with pytest.raises(
            ValueError, match="Manifest field 'embedding.pending' must be a boolean"
        ):
            KnowledgeBundleManifest.from_dict({"embedding": {"pending": value}})

    def test_from_dict_preserves_valid_embedding_pin_and_roundtrip(self) -> None:
        data = {
            "embedding_model": "legacy-model",
            "embedding_dimension": 123,
            "embedding": {"model": "intfloat/e5-base-v2", "dimensions": 768, "pending": False},
        }

        manifest = KnowledgeBundleManifest.from_dict(data)

        assert manifest.embedding == data["embedding"]
        assert manifest.embedding_model == "intfloat/e5-base-v2"
        assert manifest.embedding_dimension == 768
        assert KnowledgeBundleManifest.from_dict(manifest.to_dict()).to_dict() == manifest.to_dict()

    def test_from_dict_without_embedding_pin_retains_legacy_values(self) -> None:
        data = {"embedding_model": "legacy-model", "embedding_dimension": 123}

        manifest = KnowledgeBundleManifest.from_dict(data)

        assert manifest.embedding == {}
        assert manifest.embedding_model == "legacy-model"
        assert manifest.embedding_dimension == 123
        assert KnowledgeBundleManifest.from_dict(manifest.to_dict()).to_dict() == manifest.to_dict()

    @pytest.mark.parametrize("version", sorted(BUNDLE_ACCEPTED_VERSIONS))
    def test_from_dict_accepts_valid_optional_scalar_fields(self, version: str) -> None:
        data = {
            "version": version,
            "generator_version": "1.2.3",
            "exported_at": "2026-09-06T00:00:00+00:00",
            "embedding_model": "legacy-model",
            "embedding_dimension": 123,
        }

        manifest = KnowledgeBundleManifest.from_dict(data)

        assert manifest.generator_version == "1.2.3"
        assert manifest.exported_at == "2026-09-06T00:00:00+00:00"
        assert manifest.embedding_model == "legacy-model"
        assert manifest.embedding_dimension == 123

    @pytest.mark.parametrize("version", sorted(BUNDLE_ACCEPTED_VERSIONS))
    def test_from_dict_omitted_optional_scalar_fields_keep_defaults(self, version: str) -> None:
        defaults = KnowledgeBundleManifest(version=version)

        manifest = KnowledgeBundleManifest.from_dict({"version": version})

        assert manifest.generator_version == defaults.generator_version
        assert manifest.exported_at == defaults.exported_at
        assert manifest.embedding_model == defaults.embedding_model
        assert manifest.embedding_dimension == defaults.embedding_dimension

    @pytest.mark.parametrize("version", sorted(BUNDLE_ACCEPTED_VERSIONS))
    def test_from_dict_roundtrips_accepted_versions(self, version: str) -> None:
        original = KnowledgeBundleManifest(
            version=version,
            project_id="test-project",
            unsigned=True,
            skills=[{"ref": "skill", "version_pin": "1"}],
            mcp_configs=[{"ref": "mcp", "version_pin": "1"}],
            embedding={"model": "intfloat/e5-base-v2", "dimensions": 768, "pending": False},
            tables={"nodes": {"count": 1, "file": "nodes.jsonl"}},
            chunk_text=version == "1.3",
        )

        restored = KnowledgeBundleManifest.from_dict(original.to_dict())

        assert restored.to_dict() == original.to_dict()

    def test_roundtrip(self) -> None:
        manifest = KnowledgeBundleManifest(
            project_id="test-project",
            project_name="Test Project",
            chunk_count=42,
            entity_count=10,
            relation_count=15,
        )
        data = manifest.to_dict()
        restored = KnowledgeBundleManifest.from_dict(data)
        assert restored.project_id == "test-project"
        assert restored.chunk_count == 42
        assert restored.entity_count == 10
        assert restored.relation_count == 15

    def test_schema_final_manifest_fields_round_trip(self) -> None:
        metadata = {
            "raw": {"included": True, "count": 1, "bytes": 12, "skipped": {}},
            "catalog": {
                "catalog_id": "catalog-1",
                "name": "Example catalog",
                "provenance": {"source": "test"},
            },
            "ownership": {
                "contributors": [{"name": "Example contributor"}],
                "licence": "CC-BY-4.0",
            },
            "identity": {"contract": "contract-1", "normalizations": {"text-v1": 2}},
        }

        manifest = KnowledgeBundleManifest.from_dict(metadata)
        serialized = manifest.to_dict()

        for name, value in metadata.items():
            assert serialized[name] == value

        restored = KnowledgeBundleManifest.from_dict(serialized)
        for name, value in metadata.items():
            assert getattr(restored, name) == value
        assert restored.to_dict() == serialized

    def test_nested_metadata_object_entries_round_trip(self) -> None:
        metadata = {
            "ownership": {"contributors": [{"name": "Example contributor"}]},
            "catalog": {
                "provenance": {"source": "test"},
                "redaction_rules": [{"pattern": "example", "replacement": "redacted"}],
                "change_notes": [{"note": "Example change"}],
                "members": {
                    "graphs": [{"ref": "graph-1"}],
                    "skills": [{"ref": "skill-1"}],
                    "mcp_servers": [{"ref": "mcp-1"}],
                    "embedding_models": ["example-model"],
                },
            },
        }

        manifest = KnowledgeBundleManifest.from_dict(metadata)
        serialized = manifest.to_dict()

        assert serialized["ownership"] == metadata["ownership"]
        assert serialized["catalog"] == metadata["catalog"]
        assert KnowledgeBundleManifest.from_dict(serialized).to_dict() == serialized

    def test_d41_schema_final_nested_metadata_types(self) -> None:
        metadata = {
            "catalog": {
                "catalog_id": "catalog-1",
                "origin_fingerprint": "installation-1",
                "name": "Example catalog",
                "version": "1.0.0",
                "description": "Example description",
                "ontology": "Example ontology",
                "licence": "CC-BY-4.0",
                "contributors": [{"name": "Example contributor"}],
                "provenance": {"source": "test"},
                "redaction_rules": [{"target": "raw"}],
                "change_notes": [{"version": "1.0.0", "change_note": "initial"}],
                "members": {
                    "graphs": [],
                    "skills": [],
                    "mcp_servers": [],
                    "embedding_models": [],
                    "unresolved": 0,
                    "extension": {"preserved": True},
                },
                "extension": {"preserved": True},
            },
            "ownership": {
                "generator_site": "site-1",
                "owner_id": "owner-1",
                "contributors": [{"name": "Example contributor"}],
                "licence": "CC-BY-4.0",
                "extension": "preserved",
            },
            "identity": {
                "contract": "cid-1",
                "normalizations": {"text-v1": 2},
                "extension": ["preserved"],
            },
        }
        empty_collections = {
            "catalog": {
                "contributors": [],
                "provenance": {},
                "redaction_rules": [],
                "change_notes": [],
                "members": {},
            },
            "ownership": {"contributors": []},
            "identity": {"normalizations": {}},
        }

        for payload in (metadata, empty_collections):
            serialized = KnowledgeBundleManifest.from_dict(payload).to_dict()
            for name, block in payload.items():
                assert json.dumps(serialized[name], sort_keys=True) == json.dumps(
                    block, sort_keys=True
                )
            restored = KnowledgeBundleManifest.from_dict(serialized)
            assert json.dumps(restored.to_dict(), sort_keys=True) == json.dumps(
                serialized, sort_keys=True
            )

        invalid_cases = [
            (("catalog", "catalog_id"), 1, "a string"),
            (("catalog", "origin_fingerprint"), 1, "a string"),
            (("catalog", "name"), 1, "a string"),
            (("catalog", "version"), 1, "a string"),
            (("catalog", "description"), 1, "a string"),
            (("catalog", "ontology"), 1, "a string"),
            (("catalog", "licence"), [], "a string"),
            (("catalog", "contributors"), {}, "an array"),
            (("catalog", "provenance"), [], "an object"),
            (("catalog", "redaction_rules"), {}, "an array"),
            (("catalog", "change_notes"), {}, "an array"),
            (("catalog", "members"), [], "an object"),
            (("catalog", "members", "graphs"), None, "an array"),
            (("catalog", "members", "graphs"), 1, "an array"),
            (("catalog", "members", "graphs"), {}, "an array"),
            (("catalog", "members", "graphs"), "graphs", "an array"),
            (("catalog", "members", "skills"), None, "an array"),
            (("catalog", "members", "skills"), 1, "an array"),
            (("catalog", "members", "skills"), {}, "an array"),
            (("catalog", "members", "skills"), "skills", "an array"),
            (("catalog", "members", "mcp_servers"), None, "an array"),
            (("catalog", "members", "mcp_servers"), 1, "an array"),
            (("catalog", "members", "mcp_servers"), {}, "an array"),
            (("catalog", "members", "mcp_servers"), "mcp_servers", "an array"),
            (("catalog", "members", "embedding_models"), None, "an array"),
            (("catalog", "members", "embedding_models"), 1, "an array"),
            (("catalog", "members", "embedding_models"), {}, "an array"),
            (("catalog", "members", "embedding_models"), "embedding_models", "an array"),
            (("catalog", "members", "unresolved"), -1, "a nonnegative integer"),
            (("catalog", "members", "unresolved"), True, "a nonnegative integer"),
            (("catalog", "members", "unresolved"), 1.5, "a nonnegative integer"),
            (("catalog", "members", "unresolved"), "0", "a nonnegative integer"),
            (("catalog", "members", "unresolved"), None, "a nonnegative integer"),
            (("ownership", "generator_site"), 1, "a string"),
            (("ownership", "owner_id"), 1, "a string"),
            (("ownership", "contributors"), {}, "an array"),
            (("ownership", "licence"), [], "a string"),
            (("identity", "contract"), 1, "a string"),
            (("identity", "normalizations"), [], "an object"),
            (("identity", "normalizations", "text-v1"), -1, "a nonnegative integer"),
            (("identity", "normalizations", "text-v1"), True, "a nonnegative integer"),
            (("identity", "normalizations", "text-v1"), 1.5, "a nonnegative integer"),
            (("identity", "normalizations", "text-v1"), "2", "a nonnegative integer"),
            (("identity", "normalizations", "text-v1"), None, "a nonnegative integer"),
        ]
        for path, value, requirement in invalid_cases:
            invalid = copy.deepcopy(metadata)
            target = invalid
            for part in path[:-1]:
                target = target[part]
            target[path[-1]] = value
            field_path = ".".join(path)

            with pytest.raises(ValueError) as exc_info:
                KnowledgeBundleManifest.from_dict(invalid)

            assert str(exc_info.value) == f"Manifest field '{field_path}' must be {requirement}"

    def test_d41_catalog_contributor_entries_are_names_or_objects(self) -> None:
        for entry in ("", 7, [], None):
            with pytest.raises(ValueError) as exc_info:
                KnowledgeBundleManifest.from_dict(
                    {
                        "catalog": {
                            "contributors": [{"name": "Example contributor"}, entry],
                        }
                    }
                )

            assert str(exc_info.value) == (
                "Manifest catalog.contributors entry 1 must be a non-empty string or an object"
            )

        contributors = [
            "Example name",
            {"name": "Example contributor"},
            {"name": "Extension contributor", "extension": {"preserved": True}},
        ]
        serialized = KnowledgeBundleManifest.from_dict(
            {"catalog": {"contributors": contributors}}
        ).to_dict()

        assert serialized["catalog"]["contributors"] == contributors
        assert KnowledgeBundleManifest.from_dict(serialized).to_dict() == serialized


def test_ownership_contributor_entries_are_names_or_objects() -> None:
    for entry in ("", 7, [], None):
        with pytest.raises(ValueError) as exc_info:
            KnowledgeBundleManifest.from_dict(
                {
                    "ownership": {
                        "contributors": [{"name": "Example contributor"}, entry],
                    }
                }
            )

        assert str(exc_info.value) == (
            "Manifest ownership.contributors entry 1 must be a non-empty string or an object"
        )

    contributors = [
        "Example name",
        {"name": "Example contributor"},
        {"name": "Extension contributor", "extension": {"preserved": True}},
    ]
    serialized = KnowledgeBundleManifest.from_dict(
        {"ownership": {"contributors": contributors}}
    ).to_dict()

    assert serialized["ownership"]["contributors"] == contributors
    assert KnowledgeBundleManifest.from_dict(serialized).to_dict() == serialized


@pytest.mark.parametrize(
    "field",
    ["document_count", "chunk_count", "entity_count", "relation_count", "catalog_object_count"],
)
def test_validate_manifest_rejects_negative_counts(field: str) -> None:
    with pytest.raises(
        ValueError, match=rf"Manifest field '{field}' must be a nonnegative integer"
    ):
        KnowledgeBundleManifest.from_dict({field: -1})


def test_validate_manifest_rejects_non_string_skill_reference() -> None:
    with pytest.raises(
        ValueError, match=r"Manifest skills entry 0 field 'ref' must be a non-empty string"
    ):
        KnowledgeBundleManifest.from_dict({"skills": [{"ref": 7, "version_pin": "1"}]})


@pytest.mark.parametrize("collection", ["skills", "mcp_configs"])
@pytest.mark.parametrize(
    "entry", [None, "skill", 1, []], ids=["null", "string", "integer", "array"]
)
def test_validate_manifest_rejects_non_object_reference_entries(
    collection: str, entry: object
) -> None:
    with pytest.raises(ValueError, match=rf"Manifest {collection} entry 0 must be an object"):
        KnowledgeBundleManifest.from_dict({collection: [entry]})


@pytest.mark.parametrize(
    "collection",
    [
        "catalog.redaction_rules",
        "catalog.change_notes",
        "catalog.members.graphs",
        "catalog.members.skills",
        "catalog.members.mcp_servers",
    ],
)
@pytest.mark.parametrize(
    "entry", [None, "entry", 1, []], ids=["null", "string", "integer", "array"]
)
def test_validate_manifest_rejects_non_object_nested_metadata_entries(
    collection: str, entry: object
) -> None:
    parts = collection.split(".")
    manifest = {parts[0]: {}}
    target = manifest[parts[0]]
    for part in parts[1:-1]:
        target[part] = {}
        target = target[part]
    target[parts[-1]] = [entry]

    with pytest.raises(ValueError, match=rf"Manifest {collection} entry 0 must be an object"):
        KnowledgeBundleManifest.from_dict(manifest)


@pytest.mark.parametrize("entry", [None, "", 1, {"model": "m"}])
def test_validate_manifest_rejects_embedding_members_that_are_not_ids(entry: object) -> None:
    manifest = {"catalog": {"members": {"embedding_models": [entry]}}}

    with pytest.raises(ValueError, match="embedding_models entry 0 must be a non-empty string"):
        KnowledgeBundleManifest.from_dict(manifest)


@pytest.mark.parametrize("collection", ["skills", "mcp_configs"])
@pytest.mark.parametrize("field", ["ref", "version_pin"])
@pytest.mark.parametrize("value", [None, "", 1], ids=["missing", "empty", "non-string"])
def test_validate_manifest_rejects_invalid_reference_fields(
    collection: str, field: str, value: object
) -> None:
    reference = {"ref": "skill", "version_pin": "1"}
    if value is None:
        reference.pop(field)
    else:
        reference[field] = value

    with pytest.raises(
        ValueError,
        match=rf"Manifest {collection} entry 0 field '{field}' must be a non-empty string",
    ):
        KnowledgeBundleManifest.from_dict({collection: [reference]})


@pytest.mark.parametrize("collection", ["skills", "mcp_configs"])
@pytest.mark.parametrize(
    ("field", "value", "requirement"),
    [
        ("scope", "", "a non-empty string"),
        ("scope", None, "a non-empty string"),
        ("scope", 1, "a non-empty string"),
        ("scope", [], "a non-empty string"),
        ("scope", {}, "a non-empty string"),
        ("enabled", None, "a boolean"),
        ("enabled", 0, "a boolean"),
        ("enabled", 1, "a boolean"),
        ("enabled", "true", "a boolean"),
        ("enabled", [], "a boolean"),
        ("enabled", {}, "a boolean"),
    ],
    ids=[
        "scope-empty",
        "scope-null",
        "scope-integer",
        "scope-array",
        "scope-object",
        "enabled-null",
        "enabled-zero",
        "enabled-one",
        "enabled-string",
        "enabled-array",
        "enabled-object",
    ],
)
def test_validate_manifest_rejects_invalid_reference_metadata(
    collection: str, field: str, value: object, requirement: str
) -> None:
    reference = {"ref": "skill", "version_pin": "1", field: value}
    with pytest.raises(
        ValueError, match=rf"Manifest {collection} entry 0 field '{field}' must be {requirement}"
    ):
        KnowledgeBundleManifest.from_dict({collection: [reference]})


def test_validate_manifest_reference_metadata_roundtrip() -> None:
    references = {
        "skills": [{"ref": "skill", "version_pin": "1", "scope": "project", "enabled": True}],
        "mcp_configs": [
            {"ref": "mcp", "version_pin": "1", "scope": "user", "options": {"offline": True}}
        ],
    }

    manifest = KnowledgeBundleManifest.from_dict(references)
    restored = KnowledgeBundleManifest.from_dict(manifest.to_dict())

    assert restored.skills == references["skills"]
    assert restored.mcp_configs == references["mcp_configs"]


# ---------------------------------------------------------------------------
# Bundle Writer/Reader Tests
# ---------------------------------------------------------------------------


class TestKnowledgeBundleWriterReader:
    @pytest.fixture
    def tmp_bundle_dir(self, tmp_path: Path) -> Path:
        return tmp_path / "test-project.kb.d"

    @pytest.fixture
    def sample_chunks(self) -> list[dict]:
        return [
            {
                "chunk_id": "chunk-1",
                "document_id": "doc-1",
                "content": "This is a test chunk about machine learning.",
                "metadata": {"page": 1, "source": "test.pdf"},
            },
            {
                "chunk_id": "chunk-2",
                "document_id": "doc-1",
                "content": "Another chunk about neural networks.",
                "metadata": {"page": 2, "source": "test.pdf"},
            },
        ]

    @pytest.fixture
    def sample_embeddings(self) -> list[dict]:
        return [
            {
                "chunk_id": "chunk-1",
                "embedding": [0.1, 0.2, 0.3],
                "document_id": "doc-1",
            },
            {
                "chunk_id": "chunk-2",
                "embedding": [0.4, 0.5, 0.6],
                "document_id": "doc-1",
            },
        ]

    @pytest.fixture
    def sample_graph(self) -> tuple[list[dict], list[dict]]:
        entities = [
            {"id": "entity-1", "type": "concept", "name": "Machine Learning"},
            {"id": "entity-2", "type": "concept", "name": "Neural Networks"},
        ]
        relations = [
            {
                "id": "relation-1",
                "source": "entity-1",
                "target": "entity-2",
                "type": "related_to",
            },
        ]
        return entities, relations

    @pytest.fixture
    def sample_catalog(self) -> list[dict]:
        return [
            {
                "object_id": "obj-1",
                "s3_key": "data/test.csv",
                "detected_modality": "structured",
                "summary": "Test dataset",
            },
        ]

    def _write_sample_bundle(
        self,
        tmp_bundle_dir: Path,
        sample_chunks: list[dict],
        sample_embeddings: list[dict],
        sample_graph: tuple,
        sample_catalog: list[dict],
    ) -> Path:
        """Write a flat-layout bundle with every table populated."""
        return _write_flat_bundle(
            tmp_bundle_dir,
            manifest=KnowledgeBundleManifest(
                project_id="test-project",
                project_name="Test Project",
                created_at=KnowledgeBundleManifest.now(),
                document_count=1,
                chunk_count=2,
                entity_count=2,
                relation_count=1,
                catalog_object_count=1,
            ),
            chunks=sample_chunks,
            embeddings=sample_embeddings,
            entities=list(sample_graph[0]),
            relations=list(sample_graph[1]),
            catalog=sample_catalog,
        )

    def test_write_and_read_directory_layout(
        self,
        tmp_bundle_dir: Path,
        sample_chunks: list[dict],
        sample_embeddings: list[dict],
        sample_graph: tuple,
        sample_catalog: list[dict],
    ) -> None:
        bundle_path = self._write_sample_bundle(
            tmp_bundle_dir, sample_chunks, sample_embeddings, sample_graph, sample_catalog
        )
        expected = (
            "manifest.json",
            "documents/chunks.jsonl",
            "embeddings/embeddings.jsonl",
            "graph/entities.json",
            "graph/relations.json",
            "catalog/catalog.json",
        )
        for rel in expected:
            assert (bundle_path / rel).exists(), rel

    def test_write_and_read_directory_contents(
        self,
        tmp_bundle_dir: Path,
        sample_chunks: list[dict],
        sample_embeddings: list[dict],
        sample_graph: tuple,
        sample_catalog: list[dict],
    ) -> None:
        bundle_path = self._write_sample_bundle(
            tmp_bundle_dir, sample_chunks, sample_embeddings, sample_graph, sample_catalog
        )
        reader = KnowledgeBundleReader(bundle_path)
        manifest = reader.read_manifest()
        assert manifest.project_id == "test-project"
        assert manifest.chunk_count == 2
        assert reader.read_chunks()[0]["chunk_id"] == "chunk-1"
        assert reader.read_embeddings()[0]["embedding"] == [0.1, 0.2, 0.3]
        entities, relations = reader.read_graph()
        assert len(entities) == 2
        assert len(relations) == 1
        assert len(reader.read_catalog()) == 1
        reader.cleanup()

    def test_read_flat_kb_archive(
        self,
        tmp_path: Path,
        sample_chunks: list[dict],
        sample_embeddings: list[dict],
    ) -> None:
        """Reader must still open a legacy flat .kb zip written by hand."""
        import zipfile

        bundle_dir = _write_flat_bundle(
            tmp_path / "work",
            chunks=sample_chunks,
            embeddings=sample_embeddings,
        )
        kb_path = tmp_path / "test-project.kb"
        with zipfile.ZipFile(kb_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for path in bundle_dir.rglob("*"):
                if path.is_file():
                    zf.write(path, path.relative_to(bundle_dir))

        assert kb_path.exists()
        assert kb_path.suffix == ".kb"

        reader = KnowledgeBundleReader(kb_path)
        read_manifest = reader.read_manifest()
        assert read_manifest.project_id == "test-project"

        read_chunks = reader.read_chunks()
        assert len(read_chunks) == 2

        reader.cleanup()

    @pytest.mark.parametrize(
        ("member_name", "mode", "message"),
        [
            ("/absolute.txt", 0o100644, "unsafe path"),
            ("../escape.txt", 0o100644, "unsafe path"),
            ("link", 0o120777, "unsupported member"),
        ],
    )
    def test_zip_rejects_unsafe_members_before_extraction(
        self,
        tmp_path: Path,
        monkeypatch,
        member_name: str,
        mode: int,
        message: str,
    ) -> None:
        import zipfile

        archive = tmp_path / "hostile.kb"
        with zipfile.ZipFile(archive, "w") as zf:
            manifest = KnowledgeBundleManifest(project_id="test-project")
            zf.writestr("manifest.json", manifest.to_json())
            info = zipfile.ZipInfo(member_name)
            info.create_system = 3
            info.external_attr = mode << 16
            zf.writestr(info, b"member")

        def fail_extractall(*args, **kwargs):
            raise AssertionError("ZIP members must be validated before extraction")

        monkeypatch.setattr(zipfile.ZipFile, "extractall", fail_extractall)
        with pytest.raises(ValueError, match=message):
            KnowledgeBundleReader(archive)

    def test_validate_bundle(
        self,
        tmp_bundle_dir: Path,
        sample_chunks: list[dict],
    ) -> None:
        _write_flat_bundle(
            tmp_bundle_dir,
            manifest=KnowledgeBundleManifest(
                project_id="test-project",
                project_name="Test Project",
                created_at=KnowledgeBundleManifest.now(),
                document_count=1,
                chunk_count=2,
            ),
            chunks=sample_chunks,
        )

        validated_manifest = validate_bundle(tmp_bundle_dir)
        assert validated_manifest.project_id == "test-project"
        assert validated_manifest.format == BUNDLE_FORMAT

    def test_validate_bundle_rejects_non_integer_declared_count(self, tmp_path: Path) -> None:
        bundle = _write_flat_bundle(tmp_path / "kb")
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["document_count"] = "many"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        with pytest.raises(ValueError, match="Manifest field 'document_count' must be an integer"):
            validate_bundle(bundle)

    def test_validate_archive_cleans_up_after_validation_failure(self, tmp_path: Path) -> None:
        import zipfile

        source = _write_flat_bundle(
            tmp_path / "invalid",
            manifest=KnowledgeBundleManifest(version="0.9"),
        )
        archive = tmp_path / "invalid.kb"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
            for file in sorted(source.rglob("*")):
                if file.is_file():
                    zf.write(file, file.relative_to(source))
        extracted = tmp_path / ".invalid.extracted"

        for _ in range(2):
            with pytest.raises(ValueError, match="Unsupported bundle schema version"):
                validate_bundle(archive)
            assert not extracted.exists()

        assert archive.is_file()
        assert source.is_dir()

    def test_reader_nonexistent_bundle(self, tmp_path: Path) -> None:
        with pytest.raises(FileNotFoundError):
            KnowledgeBundleReader(tmp_path / "nonexistent.kb")

    def test_reader_missing_manifest(self, tmp_path: Path) -> None:
        bundle_dir = tmp_path / "incomplete.kb.d"
        bundle_dir.mkdir()
        with pytest.raises(FileNotFoundError):
            reader = KnowledgeBundleReader(bundle_dir)
            reader.read_manifest()


class TestGtwop1AndGtwop4BundleContract:
    """r4 side of the v1.2 bundle contract (G-P2-1/G-P2-4)."""

    def _write_8_table_dir(self, tmp_path: Path, version: str = "1.2") -> Path:
        bundle = tmp_path / "server-bd"
        bundle.mkdir()
        (bundle / "nodes.jsonl").write_text(
            "".join(json.dumps({"node_id": f"n{i}", "label": "X"}) + "\n" for i in range(2)),
            encoding="utf-8",
        )
        (bundle / "edges.jsonl").write_text(json.dumps({"edge_id": "e1"}) + "\n", encoding="utf-8")
        manifest = {
            "format": "r4-kb",
            "version": version,
            "project_id": "p",
            "generator": "umrs",
            "exported_at": "2026-09-06T00:00:00+00:00",
            "unsigned": False,
            "embedding": {
                "model": "e5-base-v2",
                "dimensions": 1024,
                "distance": "cosine",
                "normalization": "unknown",
                "pending": False,
            },
            "tables": {"nodes": {"count": 2, "file": "nodes.jsonl"}},
        }
        (bundle / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        return bundle

    def test_read_graph_falls_back_to_8_table_layout(self, tmp_path: Path) -> None:
        bundle = self._write_8_table_dir(tmp_path)
        entities, relations = KnowledgeBundleReader(bundle).read_graph()
        assert len(entities) == 2
        assert relations == [{"edge_id": "e1"}]

    def test_validate_accepts_v1_2_manifest(self, tmp_path: Path) -> None:
        bundle = self._write_8_table_dir(tmp_path)
        manifest = validate_bundle(bundle)
        assert manifest.version == "1.2"
        assert manifest.unsigned is False

    def test_validate_rejects_unknown_version(self, tmp_path: Path) -> None:
        bundle = self._write_8_table_dir(tmp_path, version="0.9")
        with pytest.raises(ValueError, match="version"):
            validate_bundle(bundle)

    def test_manifest_from_dict_maps_embedding_pin(self, tmp_path: Path) -> None:
        bundle = self._write_8_table_dir(tmp_path)
        manifest = KnowledgeBundleManifest.from_file(bundle / "manifest.json")
        assert manifest.embedding_model == "e5-base-v2"
        assert manifest.embedding_dimension == 1024
        assert manifest.embedding["pending"] is False
        assert manifest.generator == "umrs"


# ---------------------------------------------------------------------------
# The flat v1.2 / v1.3 layout umrs writes (ADR-093 C15, D-12)
# ---------------------------------------------------------------------------
#
# The rows below mirror umrs/src/umrs/knowledge/bundle_export.py byte for
# byte in shape: ``_serialize_artifact`` (+ ``canonical_identity``),
# ``_serialize_node`` over a KNOWLEDGE_EMBED chunk node
# (``jobs/knowledge_adapters._write_embedded_chunks``), ``_node_vector_row``,
# ``bundle_raw.write_raw`` and ``_build_manifest``. v1.3 (``--chunk-text``)
# adds the chunk text to each chunk node row.

_STAMP = "2026-10-10T00:00:00+00:00"
_E5_PATH = "/models/e5-base-v2"
# Chunk 0's body runs past the 500-character excerpt; the word
# "magnetotelluric" sits beyond it, so only whole chunk text can find it.
_DOC_A = (
    "Seismic phase picking on dense arrays. " * 14
    + "The magnetotelluric survey constrains the crust."
)
_DOC_B = "Pasta carbonara uses eggs, pecorino and guanciale."


def _md5(text: str) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def _artifact_row(artifact_id: str, raw: bytes, metadata: dict) -> dict:
    digest = hashlib.sha256(raw).hexdigest()
    return {
        "artifact_id": artifact_id,
        "content_hash": digest,
        "kind": "document",
        "project_id": "p",
        "source_ref": f"s3://umrs-knowledge/p/{digest}",
        "size_bytes": len(raw),
        "mime_type": "text/plain",
        "status": "active",
        "metadata": metadata,
        "created_at": _STAMP,
        "updated_at": _STAMP,
        "canonical_identity": {
            "contract": "cid-1",
            "document_id": f"kdoc-{digest[:32]}",
            "identity": digest,
            "normalization": "text-v1",
        },
    }


def _chunk_node(artifact_id: str, index: int, document: str, start: int, end: int) -> dict:
    body = document[start:end]
    return {
        "node_id": f"node-chunk-{artifact_id}-{index}",
        "project_id": "p",
        "label": f"chunk {index} of {artifact_id}",
        "node_type": "entity",
        "content": {
            "kind": "chunk",
            "artifact_id": artifact_id,
            "chunk_index": index,
            "chunk_start": start,
            "chunk_end": end,
            "chunk_md5": _md5(body),
            "excerpt": body[:500],
            "origin": "knowledge_embed",
        },
        "content_hash": _md5(body),
        "source_ir": None,
        "created_at": _STAMP,
        "updated_at": _STAMP,
    }


def _other_nodes() -> list[dict]:
    """A file node and an entity node: never offline chunks."""
    return [
        {
            "node_id": "node-file-art-a",
            "project_id": "p",
            "label": "seismic.txt",
            "node_type": "file",
            "content": {"kind": "file", "artifact_id": "art-a"},
            "content_hash": "x",
            "source_ir": None,
        },
        {
            "node_id": "ent-1",
            "project_id": "p",
            "label": "Seismic phase",
            "node_type": "entity",
            "content": {"kind": "entity", "name": "Seismic phase"},
            "content_hash": "y",
            "source_ir": None,
        },
    ]


def _bundle_nodes(chunk_text: bool) -> list[dict]:
    chunks = [
        _chunk_node("art-a", 0, _DOC_A, 0, len(_DOC_A) - 20),
        _chunk_node("art-a", 1, _DOC_A, len(_DOC_A) - 20, len(_DOC_A)),
        _chunk_node("art-b", 0, _DOC_B, 0, len(_DOC_B)),
    ]
    if chunk_text:
        for row in chunks:
            content = row["content"]
            document = _DOC_A if content["artifact_id"] == "art-a" else _DOC_B
            row["text"] = document[content["chunk_start"] : content["chunk_end"]]
    return [_other_nodes()[0], *chunks, _other_nodes()[1]]


def _pin(model: str = "e5-base-v2", dims: int = 3, pending: bool = False) -> dict:
    return {
        "model": model,
        "model_path": _E5_PATH,
        "revision": "",
        "dimensions": dims,
        "distance": "cosine",
        "normalization": "unknown",
        "pending": pending,
    }


def _write_rows(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), "utf-8")


def _write_umrs_bundle(
    root: Path,
    *,
    version: str = "1.2",
    nodes: list[dict] | None = None,
    vectors: list[dict] | None = None,
    raw: dict[str, bytes] | None = None,
    pin: dict | None = None,
) -> Path:
    """A bundle directory in the exact umrs KNOWLEDGE_EXPORT layout."""
    root.mkdir(parents=True, exist_ok=True)
    artifacts = [
        _artifact_row("art-a", _DOC_A.encode(), {"source_name": "seismic.txt"}),
        _artifact_row("art-b", _DOC_B.encode(), {"staged_from": "uploads/p/recipes.md"}),
    ]
    tables = {
        "artifacts.jsonl": artifacts,
        "documents.jsonl": [],
        "nodes.jsonl": nodes if nodes is not None else _bundle_nodes(version == "1.3"),
        "edges.jsonl": [],
        # memory_vectors rows: never chunk vectors (no node_id, "vector" key).
        "embeddings.jsonl": [{"id": "7", "vector": [9.0, 9.0, 9.0], "document_id": "d"}],
        "node_embeddings.jsonl": vectors or [],
        "catalog.jsonl": [],
        "a2l_links.jsonl": [],
        "a2l_refs.jsonl": [],
    }
    for name, rows in tables.items():
        _write_rows(root / name, rows)
    raw_block = _write_raw(root, artifacts, raw) if raw else {"included": False}
    manifest = {
        "format": "r4-kb",
        "version": version,
        "project_id": "p",
        "generator": "umrs",
        "generator_version": "0.0.0",
        "exported_at": _STAMP,
        "unsigned": True,
        "skills": [],
        "mcp_configs": [],
        "catalog": {},
        "ownership": {"contributors": [], "licence": ""},
        "collision_policy": "abort",
        "provenance_canonical": False,
        "identity": {"contract": "cid-1", "normalizations": {"text-v1": 2}},
        "reconciliation_snapshot": None,
        "embedding": pin if pin is not None else _pin(),
        "tables": {
            name.removesuffix(".jsonl"): {"count": len(rows), "file": name}
            for name, rows in tables.items()
        },
        "raw": raw_block,
    }
    if version == "1.3":
        manifest["chunk_text"] = True
    (root / "manifest.json").write_text(json.dumps(manifest, sort_keys=True, indent=2), "utf-8")
    (root / "signature.sig").write_text("", "utf-8")
    return root


def _pin_table(bundle: Path, table: str = "nodes", *, count: int | None = None) -> None:
    """Pin one manifest table to the bytes currently on disk."""
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    entry = manifest["tables"][table]
    entry["sha256"] = hashlib.sha256((bundle / entry["file"]).read_bytes()).hexdigest()
    if count is not None:
        entry["count"] = count
    manifest_path.write_text(json.dumps(manifest, sort_keys=True, indent=2), "utf-8")


@pytest.mark.parametrize(
    ("table", "vector_field"),
    [("embeddings", "vector"), ("node_embeddings", "embedding")],
)
def test_validate_bundle_rejects_embedding_row_dimension_mismatch(
    tmp_path: Path, table: str, vector_field: str
) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    table_path = bundle / f"{table}.jsonl"
    row = {"id": "vector-1", "node_id": "node-chunk-art-a-0", vector_field: [0.1, 0.2, 0.3]}
    _write_rows(table_path, [row])
    _pin_table(bundle, table, count=1)

    assert validate_bundle(bundle).embedding_dimension == 3

    row[vector_field] = [0.1, 0.2]
    _write_rows(table_path, [row])
    _pin_table(bundle, table, count=1)

    with pytest.raises(
        ValueError,
        match=(
            rf"table '{table}' line 1: embedding dimension mismatch "
            r"\(manifest declares 3, found 2\)"
        ),
    ):
        validate_bundle(bundle)


@pytest.mark.parametrize(
    ("table", "vector_field"),
    [("embeddings", "vector"), ("node_embeddings", "embedding")],
)
@pytest.mark.parametrize("pinned", [True, False], ids=["typed", "legacy-unpinned"])
@pytest.mark.parametrize(
    "invalid_value",
    ["bad", True, None, float("nan"), float("inf")],
    ids=["string", "boolean", "null", "nan", "infinity"],
)
def test_validate_bundle_rejects_non_numeric_embedding_values(
    tmp_path: Path,
    table: str,
    vector_field: str,
    pinned: bool,
    invalid_value: object,
) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", version="1.2" if pinned else "1.1")
    table_path = bundle / f"{table}.jsonl"
    row = {"id": "vector-1", "node_id": "node-chunk-art-a-0", vector_field: [0, 1.5, -2]}
    _write_rows(table_path, [row])
    _pin_table(bundle, table, count=1)
    if not pinned:
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text("utf-8"))
        manifest.pop("embedding")
        manifest.pop("embedding_dimension", None)
        manifest["tables"][table] = {"file": f"{table}.jsonl", "count": 1}
        manifest_path.write_text(json.dumps(manifest), "utf-8")

    validate_bundle(bundle)

    row[vector_field] = [0.1, invalid_value, 0.3]
    _write_rows(table_path, [row])
    if pinned:
        _pin_table(bundle, table, count=1)

    with pytest.raises(
        ValueError,
        match=(
            rf"Bundle table '{table}' line 1: "
            r"embedding value at index 1 must be a finite real number"
        ),
    ):
        validate_bundle(bundle)


@pytest.mark.parametrize(
    ("table", "vector_field"),
    [("embeddings", "vector"), ("node_embeddings", "embedding")],
)
def test_validate_bundle_accepts_embedding_rows_without_dimension_declaration(
    tmp_path: Path, table: str, vector_field: str
) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", version="1.1")
    row = {"id": "vector-1", "node_id": "node-chunk-art-a-0", vector_field: [0.1, 0.2]}
    _write_rows(bundle / f"{table}.jsonl", [row])
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    manifest.pop("embedding")
    manifest.pop("embedding_dimension", None)
    manifest["tables"][table] = {"file": f"{table}.jsonl", "count": 1}
    manifest_path.write_text(json.dumps(manifest), "utf-8")

    validate_bundle(bundle)


def _rewrite_raw_row(bundle: Path, **changes: object) -> dict:
    """Replace the single raw-object row in a test bundle."""
    path = bundle / "raw_objects.jsonl"
    row = json.loads(path.read_text(encoding="utf-8").splitlines()[0])
    row.update(changes)
    _write_rows(path, [row])
    return row


def _write_raw(root: Path, artifacts: list[dict], raw: dict[str, bytes]) -> dict:
    """``bundle_raw.write_raw``: raw/<sha256> objects + raw_objects.jsonl."""
    (root / "raw").mkdir()
    rows = []
    for artifact in artifacts:
        data = raw.get(artifact["artifact_id"])
        if data is None:
            continue
        digest = hashlib.sha256(data).hexdigest()
        (root / "raw" / digest).write_bytes(data)
        rows.append(
            {
                "artifact_id": artifact["artifact_id"],
                "content_hash": digest,
                "size_bytes": len(data),
                "mime_type": "text/plain",
                "file": f"raw/{digest}",
            }
        )
    (root / "raw_objects.jsonl").write_text(
        "".join(json.dumps(r, sort_keys=True) + "\n" for r in rows), "utf-8"
    )
    return {
        "included": True,
        "count": len(rows),
        "bytes": sum(row["size_bytes"] for row in rows),
        "skipped": {},
    }


@pytest.mark.parametrize(
    "raw",
    [
        pytest.param([], id="empty-array"),
        pytest.param("not-an-object", id="string"),
        pytest.param(1, id="number"),
        pytest.param(True, id="boolean"),
        pytest.param(None, id="null"),
    ],
)
def test_validate_bundle_rejects_non_object_raw_manifest(tmp_path: Path, raw: object) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    manifest["raw"] = raw
    manifest_path.write_text(json.dumps(manifest), "utf-8")

    with pytest.raises(ValueError, match="Manifest field 'raw' must be an object"):
        validate_bundle(bundle)


@pytest.mark.parametrize(
    ("field", "value", "requirement"),
    [
        ("included", None, "a boolean"),
        ("included", 1, "a boolean"),
        ("included", "true", "a boolean"),
        ("included", [], "a boolean"),
        ("included", {}, "a boolean"),
        ("count", True, "a nonnegative integer"),
        ("count", False, "a nonnegative integer"),
        ("count", -1, "a nonnegative integer"),
        ("count", 1.5, "a nonnegative integer"),
        ("count", "1", "a nonnegative integer"),
        ("count", None, "a nonnegative integer"),
        ("count", [], "a nonnegative integer"),
        ("count", {}, "a nonnegative integer"),
        ("bytes", True, "a nonnegative integer"),
        ("bytes", False, "a nonnegative integer"),
        ("bytes", -1, "a nonnegative integer"),
        ("bytes", 1.5, "a nonnegative integer"),
        ("bytes", "1", "a nonnegative integer"),
        ("bytes", None, "a nonnegative integer"),
        ("bytes", [], "a nonnegative integer"),
        ("bytes", {}, "a nonnegative integer"),
    ],
    ids=[
        "included-null",
        "included-integer",
        "included-string",
        "included-array",
        "included-object",
        "count-true",
        "count-false",
        "count-negative",
        "count-float",
        "count-string",
        "count-null",
        "count-array",
        "count-object",
        "bytes-true",
        "bytes-false",
        "bytes-negative",
        "bytes-float",
        "bytes-string",
        "bytes-null",
        "bytes-array",
        "bytes-object",
    ],
)
def test_validate_bundle_rejects_invalid_raw_manifest_scalars(
    tmp_path: Path, field: str, value: object, requirement: str
) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["raw"][field] = value
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(ValueError, match=rf"Manifest field 'raw.{field}' must be {requirement}"):
        validate_bundle(bundle)


def test_validate_bundle_accepts_object_or_omitted_raw_manifest(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb")
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    manifest["raw"] = {"included": False}
    manifest_path.write_text(json.dumps(manifest), "utf-8")

    assert isinstance(validate_bundle(bundle), KnowledgeBundleManifest)

    del manifest["raw"]
    manifest_path.write_text(json.dumps(manifest), "utf-8")
    assert isinstance(validate_bundle(bundle), KnowledgeBundleManifest)


def test_validate_bundle_rejects_unlisted_raw_object(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)

    payload = b"unlisted raw payload\n"
    content_hash = hashlib.sha256(payload).hexdigest()
    (bundle / "raw" / content_hash).write_bytes(payload)

    with pytest.raises(ValueError, match=f"unlisted raw object: raw/{content_hash}"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_unlisted_broken_raw_symlink(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)

    broken_link = bundle / "raw" / "unlisted-broken"
    broken_link.symlink_to("missing-target")

    with pytest.raises(ValueError, match="raw object is a symlink: raw/unlisted-broken"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_raw_directory_symlink(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)

    raw_dir = bundle / "raw"
    outside_raw = tmp_path / "outside-raw"
    raw_dir.rename(outside_raw)
    raw_dir.symlink_to(outside_raw, target_is_directory=True)

    with pytest.raises(ValueError, match="raw directory is a symlink"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_duplicate_raw_object_rows(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)

    raw_table = bundle / "raw_objects.jsonl"
    row = raw_table.read_text(encoding="utf-8")
    raw_table.write_text(row + row, encoding="utf-8")
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["raw"]["count"] = 2
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(ValueError, match="duplicate raw object row"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_raw_count_mismatch(tmp_path: Path) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)

    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["raw"]["count"] += 1
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(ValueError, match="raw object count mismatch: manifest declares 2, found 1"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_raw_byte_count_mismatch(tmp_path: Path) -> None:
    payload = _DOC_A.encode()
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": payload})
    validate_bundle(bundle)

    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["raw"]["bytes"] += 1
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(ValueError, match="raw byte-count mismatch"):
        validate_bundle(bundle)


def test_validate_bundle_rejects_missing_raw_table_when_raw_is_included(
    tmp_path: Path,
) -> None:
    bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
    validate_bundle(bundle)
    (bundle / "raw_objects.jsonl").unlink()

    with pytest.raises(
        ValueError, match="raw objects are included but raw_objects.jsonl is missing"
    ):
        validate_bundle(bundle)


def _node_vector(node_id: str, vector: list[float], model: str = _E5_PATH) -> dict:
    return {
        "node_id": node_id,
        "model_name": model,
        "dimension": len(vector),
        "embedding": vector,
        "content_hash": "h",
    }


def _by_node(chunks: list[dict]) -> dict[str, dict]:
    return {row["node_id"]: row for row in chunks}


class TestFlatLayoutChunks:
    """``read_chunks`` on the v1.2/v1.3 layout: one row per chunk node."""

    def test_v12_loads_every_chunk_node_and_nothing_else(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        chunks = KnowledgeBundleReader(bundle).read_chunks()
        assert sorted(_by_node(chunks)) == [
            "node-chunk-art-a-0",
            "node-chunk-art-a-1",
            "node-chunk-art-b-0",
        ]

    def test_v12_text_is_the_excerpt_marked_as_such(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-0"]
        assert (row["text_source"], len(row["content"])) == ("excerpt", 500)
        assert row["metadata"]["text_source"] == "excerpt"

    def test_v13_text_is_the_whole_chunk_from_the_node(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", version="1.3")
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-0"]
        assert row["text_source"] == "node"
        assert row["content"] == _DOC_A[: len(_DOC_A) - 20]

    def test_raw_slice_is_used_only_when_its_md5_matches(self, tmp_path: Path) -> None:
        nodes = _bundle_nodes(chunk_text=False)
        nodes[2]["content"]["chunk_md5"] = "0" * 32  # art-a chunk 1: a stale md5
        bundle = _write_umrs_bundle(tmp_path / "kb", nodes=nodes, raw={"art-a": _DOC_A.encode()})
        rows = _by_node(KnowledgeBundleReader(bundle).read_chunks())
        verified, stale = rows["node-chunk-art-a-0"], rows["node-chunk-art-a-1"]
        assert (verified["text_source"], verified["content"]) == ("artifact", _DOC_A[:-20])
        assert stale["text_source"] == "excerpt"

    def test_flat_rows_carry_passage_fields(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", version="1.3")
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-1"]
        fields = ("chunk_id", "document_id", "artifact_id", "chunk_index", "chunk_count", "span")
        assert tuple(row[k] for k in fields) == (
            "node-chunk-art-a-1",
            "art-a",
            "art-a",
            1,
            2,
            [len(_DOC_A) - 20, len(_DOC_A)],
        )

    def test_source_name_comes_from_artifacts_jsonl(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        rows = _by_node(KnowledgeBundleReader(bundle).read_chunks())
        names = (
            rows["node-chunk-art-a-0"]["source_name"],
            rows["node-chunk-art-b-0"]["source_name"],
        )
        assert names == ("seismic.txt", "recipes.md")  # source_name, staged_from basename

    def test_rag_upload_chunk_finds_its_artifact_by_document_id(self, tmp_path: Path) -> None:
        node = _chunk_node("art-b", 0, _DOC_B, 0, len(_DOC_B))
        content = node["content"]
        del content["artifact_id"], content["excerpt"]
        content["document_id"] = "doc-9"
        bundle = _write_umrs_bundle(tmp_path / "kb", nodes=[node])
        artifacts = [
            _artifact_row("artifact-rag-doc-9", b"", {"document_id": "doc-9", "filename": "x.pdf"})
        ]
        _write_rows(bundle / "artifacts.jsonl", artifacts)
        row = KnowledgeBundleReader(bundle).read_chunks()[0]
        assert (row["artifact_id"], row["source_name"], row["text_source"]) == (
            "artifact-rag-doc-9",
            "x.pdf",
            "",
        )

    def test_canonized_legacy_chunk_text_counts_as_node_text(self, tmp_path: Path) -> None:
        node = _chunk_node("art-b", 0, _DOC_B, 0, len(_DOC_B))
        node["content"]["text"] = "legacy passage about guanciale"
        bundle = _write_umrs_bundle(tmp_path / "kb", nodes=[node])
        row = KnowledgeBundleReader(bundle).read_chunks()[0]
        assert (row["content"], row["text_source"]) == ("legacy passage about guanciale", "node")

    def test_raw_object_outside_the_raw_table_is_never_read(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        _write_rows(bundle / "raw_objects.jsonl", [])  # the object is no longer listed
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-0"]
        assert row["text_source"] == "excerpt"

    def test_server_archive_loads_its_chunks(self, tmp_path: Path) -> None:
        import tarfile

        bundle = _write_umrs_bundle(tmp_path / "work" / "bundle", version="1.3")
        archive = tmp_path / "job-1.kb.tar.gz"
        with tarfile.open(archive, "w:gz") as tf:
            tf.add(bundle, arcname="bundle")
        reader = KnowledgeBundleReader(archive)
        assert len(reader.read_chunks()) == 3
        reader.cleanup()


def _bundle_with_raw_a(root: Path, raw: bytes, document: str) -> Path:
    """A v1.2 bundle whose art-a raw object is ``raw`` and whose chunks index
    ``document`` (the text the embed job chunked from it)."""
    nodes = [_chunk_node("art-a", 0, document, 0, len(document))]
    bundle = _write_umrs_bundle(root, nodes=nodes, raw={"art-a": raw})
    artifacts = [_artifact_row("art-a", raw, {"source_name": "seismic.txt"})]
    _write_rows(bundle / "artifacts.jsonl", artifacts)
    return bundle


class TestOfflineRawDecoding:
    """The offline reader decodes a raw object as the embed job chunked it
    (umrs ``hydrate.decode_chunked``; review chunk-data-12, 2026-10-10)."""

    def test_a_text_object_holding_a_nul_still_gives_its_verified_slice(
        self, tmp_path: Path
    ) -> None:
        raw = _DOC_A.encode().replace(b"phase", b"ph\x00ase", 1)
        bundle = _bundle_with_raw_a(tmp_path / "kb", raw, _DOC_A)
        (row,) = KnowledgeBundleReader(bundle).read_chunks()
        assert (row["text_source"], row["content"]) == ("artifact", _DOC_A)

    @pytest.mark.parametrize("magic", [b"%PDF-1.7\n", b"PK\x03\x04"])
    def test_a_pdf_or_pptx_object_is_never_decoded_as_text(self, magic: bytes) -> None:
        from r4.knowledge_bundle import decode_chunked

        assert decode_chunked(magic + _DOC_B.encode()) is None
        assert decode_chunked(b"  plain\x00 text \n") == "plain text"

    def test_a_pdf_chunk_falls_back_to_its_excerpt(self, tmp_path: Path) -> None:
        raw = b"%PDF-1.7\n" + _DOC_A.encode()
        bundle = _bundle_with_raw_a(tmp_path / "kb", raw, raw.decode())
        (row,) = KnowledgeBundleReader(bundle).read_chunks()
        assert row["text_source"] == "excerpt"


class TestFlatLayoutEmbeddings:
    """``read_embeddings`` keys node_embeddings.jsonl by node id."""

    def test_rows_are_keyed_by_node_id_with_their_space(self, tmp_path: Path) -> None:
        vectors = [_node_vector("node-chunk-art-b-0", [0.0, 1.0, 0.0])]
        bundle = _write_umrs_bundle(tmp_path / "kb", vectors=vectors)
        rows = KnowledgeBundleReader(bundle).read_embeddings()
        assert [(r["node_id"], r["space"], r["embedding"]) for r in rows] == [
            ("node-chunk-art-b-0", "e5-base-v2", [0.0, 1.0, 0.0])
        ]  # the memory_vectors dump (embeddings.jsonl) is not read

    def test_chunk_vectors_join_by_node_id(self, tmp_path: Path) -> None:
        vectors = [
            _node_vector("node-chunk-art-b-0", [0.0, 1.0, 0.0]),
            _node_vector("ent-1", [1.0, 1.0, 1.0]),  # not a chunk
            _node_vector("node-chunk-art-a-0", [1.0, 0.0, 0.0]),
        ]
        bundle = _write_umrs_bundle(tmp_path / "kb", vectors=vectors)
        reader = KnowledgeBundleReader(bundle)
        ids = [row["node_id"] for row in reader.read_chunks()]
        space, by_node = reader.chunk_vectors(ids)
        assert (space, {k: list(v) for k, v in by_node.items()}) == (
            "e5-base-v2",
            {"node-chunk-art-b-0": [0.0, 1.0, 0.0], "node-chunk-art-a-0": [1.0, 0.0, 0.0]},
        )

    def test_one_space_only_the_pinned_one(self, tmp_path: Path) -> None:
        vectors = [
            _node_vector("node-chunk-art-a-0", [1.0, 0.0, 0.0]),
            _node_vector("node-chunk-art-a-1", [1.0, 0.0], model="/models/bge-small"),
            _node_vector("node-chunk-art-b-0", [0.0, 1.0], model="/models/bge-small"),
        ]
        bundle = _write_umrs_bundle(tmp_path / "kb", vectors=vectors)
        space, by_node = KnowledgeBundleReader(bundle).chunk_vectors(
            ["node-chunk-art-a-0", "node-chunk-art-a-1", "node-chunk-art-b-0"]
        )
        assert (space, sorted(by_node)) == ("e5-base-v2", ["node-chunk-art-a-0"])

    def test_pending_pin_takes_the_space_most_chunks_are_in(self, tmp_path: Path) -> None:
        vectors = [
            _node_vector("node-chunk-art-a-0", [1.0, 0.0, 0.0]),
            _node_vector("node-chunk-art-a-1", [1.0, 0.0], model="/models/bge-small"),
            _node_vector("node-chunk-art-b-0", [0.0, 1.0], model="/models/bge-small"),
        ]
        pin = _pin(model="", dims=0, pending=True)
        bundle = _write_umrs_bundle(tmp_path / "kb", vectors=vectors, pin=pin)
        space, by_node = KnowledgeBundleReader(bundle).chunk_vectors(
            ["node-chunk-art-a-0", "node-chunk-art-a-1", "node-chunk-art-b-0"]
        )
        assert (space, len(by_node)) == ("bge-small", 2)


class TestFlatLayoutValidation:
    @pytest.mark.parametrize(
        "table",
        [
            "artifacts",
            "documents",
            "nodes",
            "edges",
            "embeddings",
            "node_embeddings",
            "catalog",
            "raw_objects",
            "a2l_links",
            "a2l_refs",
        ],
    )
    @pytest.mark.parametrize(
        ("row", "diagnostic"),
        [
            ("{not json", "invalid JSON"),
            ("[]", "expected a JSON object"),
        ],
    )
    def test_validate_rejects_invalid_json_rows(
        self, tmp_path: Path, table: str, row: str, diagnostic: str
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        if table == "raw_objects":
            manifest_path = bundle / "manifest.json"
            manifest = json.loads(manifest_path.read_text("utf-8"))
            manifest["tables"][table] = {"count": 1, "file": "raw_objects.jsonl"}
            manifest_path.write_text(json.dumps(manifest), "utf-8")
        (bundle / f"{table}.jsonl").write_text(f'{{"valid": true}}\n\n{row}\n', encoding="utf-8")

        with pytest.raises(ValueError, match=rf"Bundle table '{table}' line 3: {diagnostic}"):
            validate_bundle(bundle)

    @pytest.mark.parametrize(
        ("row", "diagnostic"),
        [("{not json", "invalid JSON"), ("[]", "expected a JSON object")],
        ids=["invalid-json", "non-object"],
    )
    def test_validate_rejects_non_object_rows_in_pinned_tables(
        self, tmp_path: Path, row: str, diagnostic: str
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        (bundle / "documents.jsonl").write_text(f'{{"id": "valid"}}\n\n{row}\n', encoding="utf-8")
        _pin_table(bundle, "documents", count=2)

        with pytest.raises(ValueError, match=rf"Bundle table 'documents' line 3: {diagnostic}"):
            validate_bundle(bundle)

    @pytest.mark.parametrize("row", ['"text"', "1", "true", "null"])
    def test_validate_rejects_non_object_json_scalars(self, tmp_path: Path, row: str) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        (bundle / "documents.jsonl").write_text(f"{row}\n", encoding="utf-8")

        with pytest.raises(
            ValueError, match="Bundle table 'documents' line 1: expected a JSON object"
        ):
            validate_bundle(bundle)

    def test_validate_accepts_objects_and_blank_lines_in_all_tables(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        manifest = KnowledgeBundleManifest.from_file(bundle / "manifest.json")
        for entry in manifest.tables.values():
            path = bundle / entry["file"]
            path.write_text("\n  \n" + path.read_text(encoding="utf-8"), encoding="utf-8")

        validated = validate_bundle(bundle)

        assert isinstance(validated, KnowledgeBundleManifest)
        assert validated.tables == manifest.tables

    def test_validate_accepts_a_matching_table_digest(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle)

        manifest = validate_bundle(bundle)

        assert len(manifest.tables["nodes"]["sha256"]) == 64

    def test_validate_accepts_a_matching_pinned_table_count(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        table = bundle / "nodes.jsonl"
        table.write_text("\n  \n" + table.read_text(encoding="utf-8"), encoding="utf-8")
        actual = sum(1 for line in table.read_text(encoding="utf-8").splitlines() if line.strip())
        _pin_table(bundle, count=actual)

        manifest = validate_bundle(bundle)

        assert manifest.tables["nodes"]["count"] == actual

    def test_validate_rejects_a_pinned_table_count_mismatch(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        table = bundle / "nodes.jsonl"
        actual = sum(1 for line in table.read_text(encoding="utf-8").splitlines() if line.strip())
        declared = actual + 1
        _pin_table(bundle, count=declared)

        with pytest.raises(
            ValueError,
            match=rf"table 'nodes' count mismatch: manifest declares {declared}, found {actual}",
        ):
            validate_bundle(bundle)

    @pytest.mark.parametrize("delta", [-1, 1], ids=["overlong", "truncated"])
    def test_validate_rejects_an_unsigned_table_count_mismatch(
        self, tmp_path: Path, delta: int
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        table = bundle / "nodes.jsonl"
        actual = sum(1 for line in table.read_text(encoding="utf-8").splitlines() if line.strip())
        declared = actual + delta
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text("utf-8"))
        assert "sha256" not in manifest["tables"]["nodes"]
        manifest["tables"]["nodes"]["count"] = declared
        manifest_path.write_text(json.dumps(manifest, sort_keys=True, indent=2), "utf-8")

        with pytest.raises(
            ValueError,
            match=rf"table 'nodes' count mismatch: manifest declares {declared}, found {actual}",
        ):
            validate_bundle(bundle)

    def test_validate_accepts_an_unsigned_table_with_matching_count_and_blank_lines(
        self, tmp_path: Path
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        table = bundle / "nodes.jsonl"
        rows = table.read_text(encoding="utf-8")
        declared = sum(1 for line in rows.splitlines() if line.strip())
        table.write_text(f"\n{rows}  \n", encoding="utf-8")

        manifest = validate_bundle(bundle)

        assert manifest.tables["nodes"]["count"] == declared
        assert "sha256" not in manifest.tables["nodes"]

    def test_validate_checks_pinned_digest_before_its_count(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle, count=0)
        table = bundle / "nodes.jsonl"
        table.write_text(table.read_text(encoding="utf-8") + "{}\n", encoding="utf-8")

        with pytest.raises(ValueError, match="digest mismatch.*nodes.jsonl"):
            validate_bundle(bundle)

    @pytest.mark.parametrize(
        ("field", "count_name", "actual"),
        [
            ("chunk_count", "chunks", 3),
            ("entity_count", "entities", 5),
            ("relation_count", "relations", 1),
            ("catalog_object_count", "catalog objects", 1),
        ],
    )
    def test_validate_rejects_false_schema_final_legacy_count_claim(
        self, tmp_path: Path, field: str, count_name: str, actual: int
    ) -> None:
        declared = actual + 1
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _write_rows(bundle / "edges.jsonl", [{"edge_id": "edge-1"}])
        _write_rows(bundle / "catalog.jsonl", [{"catalog_id": "catalog-1"}])
        _pin_table(bundle, "edges", count=1)
        _pin_table(bundle, "catalog", count=1)
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest[field] = declared
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        with pytest.raises(
            ValueError,
            match=(
                rf"Bundle count mismatch: manifest reports {declared} {count_name}, "
                rf"found {actual}"
            ),
        ):
            validate_bundle(bundle)

    def test_validate_accepts_matching_schema_final_legacy_count_claims(
        self, tmp_path: Path
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _write_rows(bundle / "edges.jsonl", [{"edge_id": "edge-1"}])
        _write_rows(bundle / "catalog.jsonl", [{"catalog_id": "catalog-1"}])
        _pin_table(bundle, "edges", count=1)
        _pin_table(bundle, "catalog", count=1)
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest.update(chunk_count=3, entity_count=5, relation_count=1, catalog_object_count=1)
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        validated = validate_bundle(bundle)

        assert (
            validated.chunk_count,
            validated.entity_count,
            validated.relation_count,
            validated.catalog_object_count,
        ) == (3, 5, 1, 1)

    def test_validate_legacy_top_level_count_mismatch_only_warns(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        manifest = KnowledgeBundleManifest(version="1.1", project_id="test-project", chunk_count=2)
        bundle = _write_flat_bundle(
            tmp_path / "kb", manifest=manifest, chunks=[{"chunk_id": "chunk-1"}]
        )

        with caplog.at_level("WARNING", logger="r4.knowledge_bundle"):
            validated = validate_bundle(bundle)

        assert validated.chunk_count == 2
        assert "manifest reports 2 chunks, found 1" in caplog.text

    def test_validate_rejects_a_modified_pinned_table(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle)
        _write_rows(bundle / "nodes.jsonl", [])

        with pytest.raises(ValueError, match="digest mismatch.*nodes.jsonl"):
            validate_bundle(bundle)

    @pytest.mark.parametrize("pinned", [False, True], ids=["unpinned", "digest-pinned"])
    def test_validate_accepts_raw_object_payloads(self, tmp_path: Path, pinned: bool) -> None:
        raw = {"art-a": _DOC_A.encode(), "art-b": _DOC_B.encode()}
        bundle = _write_umrs_bundle(tmp_path / "kb", raw=raw)
        if pinned:
            manifest_path = bundle / "manifest.json"
            manifest = json.loads(manifest_path.read_text("utf-8"))
            manifest["tables"]["raw_objects"] = {
                "count": len(raw),
                "file": "raw_objects.jsonl",
            }
            manifest_path.write_text(json.dumps(manifest, sort_keys=True, indent=2), "utf-8")
            _pin_table(bundle, "raw_objects")

        validated = validate_bundle(bundle)

        assert isinstance(validated, KnowledgeBundleManifest)

    def test_validate_rejects_unlisted_raw_object_in_subdirectory(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        validate_bundle(bundle)

        unlisted = bundle / "raw" / "nested" / "payload"
        unlisted.parent.mkdir()
        unlisted.write_bytes(b"unlisted raw payload\n")

        with pytest.raises(ValueError, match="unlisted raw object: raw/nested/payload"):
            validate_bundle(bundle)

    def test_validate_rejects_a_missing_raw_object(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        row = json.loads((bundle / "raw_objects.jsonl").read_text(encoding="utf-8"))
        (bundle / row["file"]).unlink()

        with pytest.raises(ValueError, match="raw object missing.*raw/"):
            validate_bundle(bundle)

    def test_validate_rejects_symlinked_raw_object(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        row = json.loads((bundle / "raw_objects.jsonl").read_text(encoding="utf-8"))
        raw_path = bundle / row["file"]
        target = tmp_path / "raw-payload"
        raw_path.rename(target)
        raw_path.symlink_to(target)

        with pytest.raises(ValueError, match=f"raw object is a symlink: raw/{row['content_hash']}"):
            validate_bundle(bundle)

    def test_validate_rejects_symlinked_digest_pinned_table(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle)
        validate_bundle(bundle)

        table_path = bundle / "nodes.jsonl"
        external_target = tmp_path / "external-nodes.jsonl"
        table_path.rename(external_target)
        table_path.symlink_to(external_target)

        with pytest.raises(ValueError, match="table 'nodes'.*symlink"):
            validate_bundle(bundle)

    def test_validate_rejects_a_raw_object_size_mismatch(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        row = _rewrite_raw_row(bundle, size_bytes=len(_DOC_A.encode()) + 1)

        with pytest.raises(ValueError, match="raw object size mismatch.*raw/") as caught:
            validate_bundle(bundle)

        assert row["content_hash"] in str(caught.value)

    def test_validate_rejects_same_size_raw_object_corruption(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        row = json.loads((bundle / "raw_objects.jsonl").read_text(encoding="utf-8"))
        path = bundle / row["file"]
        original = path.read_bytes()
        path.write_bytes(bytes([original[0] ^ 1]) + original[1:])

        with pytest.raises(ValueError, match="raw object hash mismatch.*raw/") as caught:
            validate_bundle(bundle)

        assert row["content_hash"] in str(caught.value)

    @pytest.mark.parametrize(
        "file_name",
        ["../outside", f"raw/{'0' * 64}"],
        ids=["escapes-raw-directory", "disagrees-with-content-hash"],
    )
    def test_validate_rejects_a_raw_object_file_mismatch(
        self, tmp_path: Path, file_name: str
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", raw={"art-a": _DOC_A.encode()})
        _rewrite_raw_row(bundle, file=file_name)

        with pytest.raises(ValueError, match="raw object.*file must be") as caught:
            validate_bundle(bundle)

        assert file_name in str(caught.value)

    def test_validate_rejects_a_missing_pinned_table(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle)
        (bundle / "nodes.jsonl").unlink()

        with pytest.raises(ValueError, match="missing or not a regular file.*nodes.jsonl"):
            validate_bundle(bundle)

    def test_validate_rejects_an_unsafe_pinned_table_path(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        _pin_table(bundle)
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text("utf-8"))
        manifest["tables"]["nodes"]["file"] = "../nodes.jsonl"
        manifest_path.write_text(json.dumps(manifest), "utf-8")

        with pytest.raises(ValueError, match="plain file name"):
            validate_bundle(bundle)

    def test_validate_rejects_a_non_object_table_before_reading_content(
        self, tmp_path: Path
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        manifest_path = bundle / "manifest.json"
        manifest = json.loads(manifest_path.read_text("utf-8"))
        manifest["tables"]["nodes"] = []
        manifest_path.write_text(json.dumps(manifest), "utf-8")
        (bundle / "nodes.jsonl").write_text("not JSONL\n", "utf-8")

        with pytest.raises(ValueError, match="table 'nodes' must be an object"):
            validate_bundle(bundle)

    def test_validate_accepts_a_legacy_table_without_a_digest(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")

        manifest = validate_bundle(bundle)

        assert "sha256" not in manifest.tables["nodes"]

    def test_validate_accepts_v1_3(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", version="1.3")
        manifest = validate_bundle(bundle)
        assert (manifest.version, manifest.chunk_text) == ("1.3", True)

    def test_v1_3_is_an_accepted_version(self) -> None:
        assert {"1.2", "1.3"} <= BUNDLE_ACCEPTED_VERSIONS

    def test_validate_v12_does_not_warn_on_counts_it_never_declared(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb")
        with caplog.at_level("WARNING", logger="r4.knowledge_bundle"):
            validate_bundle(bundle)
        assert "count mismatch" not in caplog.text


class TestFlatLayoutTextOrder:
    """The umrs reader's order (``bundle_reader.chunk_passage``)."""

    def _cut_text_nodes(self) -> list[dict]:
        nodes = _bundle_nodes(chunk_text=True)
        nodes[1]["text"] = nodes[1]["text"][:100]  # art-a chunk 0, cut at the cap
        nodes[1]["text_truncated"] = True
        return nodes

    def test_cut_node_text_yields_to_the_verified_raw_slice(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(
            tmp_path / "kb",
            version="1.3",
            nodes=self._cut_text_nodes(),
            raw={"art-a": _DOC_A.encode()},
        )
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-0"]
        assert (row["text_source"], row["content"]) == ("artifact", _DOC_A[:-20])

    def test_cut_node_text_beats_the_excerpt(self, tmp_path: Path) -> None:
        bundle = _write_umrs_bundle(tmp_path / "kb", version="1.3", nodes=self._cut_text_nodes())
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-a-0"]
        assert (row["text_source"], len(row["content"]), row["metadata"]["text_truncated"]) == (
            "node",
            100,
            True,
        )

    def test_c9_header_rides_the_row(self, tmp_path: Path) -> None:
        nodes = _bundle_nodes(chunk_text=True)
        nodes[3]["text_header"] = "Recipes › Carbonara\n"
        nodes[3]["content"]["header_chars"] = len("Recipes › Carbonara\n")
        bundle = _write_umrs_bundle(tmp_path / "kb", version="1.3", nodes=nodes)
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-b-0"]
        assert (row["header"], row["content"]) == ("Recipes › Carbonara\n", _DOC_B)

    def test_a_c9_header_without_text_header_comes_from_the_node(self, tmp_path: Path) -> None:
        """A v1.2 bundle (or a v1.3 chunk exported through the artifact slice)
        carries no ``text_header``; the node's own ``content.header`` is
        searched with the body, as the server's ``search_text`` is."""
        nodes = _bundle_nodes(chunk_text=False)
        nodes[3]["content"]["header"] = "Recipes › Carbonara"
        nodes[3]["content"]["header_chars"] = len("Recipes › Carbonara\n")
        bundle = _write_umrs_bundle(tmp_path / "kb", nodes=nodes)
        row = _by_node(KnowledgeBundleReader(bundle).read_chunks())["node-chunk-art-b-0"]
        assert row["header"] == "Recipes › Carbonara"
