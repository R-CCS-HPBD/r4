"""Knowledge Bundle Format (ADR-013, INV-13; ADR-032 amendment 2026-09 = v1.2;
ADR-093 D-12 = v1.3).

A knowledge bundle (``.kb``) is a self-contained, portable archive of a
project's knowledge base.  It can be exported from the platform and imported
into a local inference environment.

Canonical producer layout (r4-kb v1.2/v1.3, written by the umrs durable
export job ``KNOWLEDGE_EXPORT`` — flat, all JSONL)::

    my-project.kb/
    ├── manifest.json           # Bundle metadata, schema version, pins, tables
    ├── artifacts.jsonl         # knowledge_artifacts rows (metadata)
    ├── documents.jsonl         # knowledge_ir rows
    ├── nodes.jsonl             # knowledge_nodes rows (chunks: content.kind == chunk)
    ├── edges.jsonl             # knowledge_edges rows
    ├── embeddings.jsonl        # memory_vectors rows (legacy RAG store)
    ├── node_embeddings.jsonl   # knowledge_node_embeddings rows, keyed by node_id
    ├── catalog.jsonl           # catalog rows
    ├── a2l_links.jsonl         # A2L lineage links
    ├── a2l_refs.jsonl          # A2L artifact refs
    ├── raw_objects.jsonl       # optional (include_raw): raw/<sha256> objects
    └── signature.sig

A chunk node stores its offsets, an md5 and a 500-character excerpt. v1.3
(``KNOWLEDGE_EXPORT --chunk-text``, by explicit opt-in) adds the md5-verified
chunk text to each chunk node. :meth:`KnowledgeBundleReader.read_chunks`
gives every chunk node one flat row whose text is, in order: the node's own
text (v1.3, or a canonized legacy chunk), the md5-verified slice of the
artifact's carried raw object, else the excerpt — ``text_source`` says which.

The manifest carries format ``r4-kb``, version ``1.2`` or ``1.3``, an
``embedding`` pin (model + dimensions), ``skills`` / ``mcp_configs``
reference lists and a ``tables`` map. A legacy layout (``chunks.jsonl``,
``graph/*.json``, ``catalog/catalog.json``, versions 1.0–1.1) is still
accepted on read — see ``BUNDLE_ACCEPTED_VERSIONS``; readers degrade
gracefully.

Manifest schema (fields shown; all beyond format/version/project_id are
optional on read)::

    {
      "format": "r4-kb",
      "version": "1.3",
      "project_id": "my-project",
      "project_name": "My Research Project",
      "created_at": "2026-07-05T12:00:00Z",
      "embedding": {"model": "e5-base-v2", "dimensions": 768, "pending": false},
      "embedding_model": "intfloat/e5-base-v2",
      "embedding_dimension": 768,
      "chunk_text": true,
      "tables": {"nodes": {"count": 318, "file": "nodes.jsonl"}},
      "skills": [{"ref": "…", "version_pin": "…", "scope": "…"}],
      "mcp_configs": [{"ref": "…", "version_pin": "…", "scope": "…"}]
    }
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import shutil
import stat
import tarfile
import zipfile
from array import array
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

BUNDLE_FORMAT = "r4-kb"
# Version emitted by the client-side manifest and the CLI projection. Matches
# the server's durable export job (ADR-032 amendment + WP-17 addendum): all
# portable-bundle producers emit v1.2 (v1.3 only with --chunk-text). The
# retired flat-layout writer was removed in WP-18; versions 1.0/1.1 remain
# accepted on read only.
BUNDLE_VERSION = "1.2"
# Readers accept all of these (ADR-032 amendment 2026-09; ADR-093 D-12 adds
# 1.3, the v1.2 layout with chunk text on chunk nodes).
BUNDLE_ACCEPTED_VERSIONS = {"1.0", "1.1", "1.2", "1.3"}
MANIFEST_FILENAME = "manifest.json"

DEFAULT_EMBEDDING_MODEL = "intfloat/e5-base-v2"
DEFAULT_EMBEDDING_DIMENSION = 768

# The umrs export's flat tables the offline reader uses (r4-kb v1.2/v1.3).
NODES_FILENAME = "nodes.jsonl"
NODE_EMBEDDINGS_FILENAME = "node_embeddings.jsonl"
ARTIFACTS_FILENAME = "artifacts.jsonl"
RAW_TABLE_FILENAME = "raw_objects.jsonl"
RAW_DIRNAME = "raw"

#: Where an offline chunk's text came from (``r4_contracts.retrieval.TEXT_SOURCES``):
#: the node's own text (v1.3 ``--chunk-text``, or a canonized legacy chunk),
#: the md5-verified slice of a carried raw object, else the excerpt.
TEXT_FROM_NODE = "node"
TEXT_FROM_ARTIFACT = "artifact"
TEXT_FROM_EXCERPT = "excerpt"

# Decoded raw objects kept while reading nodes.jsonl (an artifact's chunk
# nodes are adjacent there, so a few suffice).
_RAW_CACHE_ARTIFACTS = 8
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


# ---------------------------------------------------------------------------
# Manifest
# ---------------------------------------------------------------------------


def _validate_manifest_root(data: dict[str, Any]) -> None:
    """Reject non-object JSON roots before manifest field access."""
    if not isinstance(data, dict):
        raise ValueError("Manifest root must be a JSON object")


def _reject_null_manifest_collections(data: dict[str, Any]) -> None:
    for field_name in ("skills", "mcp_configs", "tables"):
        if field_name in data and data[field_name] is None:
            raise ValueError(f"Manifest field '{field_name}' must not be null")


def _validate_manifest_field_types(data: dict[str, Any]) -> None:
    """Reject JSON values whose types cannot satisfy the manifest contract."""
    field_types = {
        "format": (str, "a string"),
        "version": (str, "a string"),
        "project_id": (str, "a string"),
        "project_name": (str, "a string"),
        "generator": (str, "a string"),
        "generator_version": (str, "a string"),
        "created_at": (str, "a string"),
        "exported_at": (str, "a string"),
        "embedding_model": (str, "a string"),
        "upgraded_from": (str, "a string"),
        "signature": (str, "a string"),
        "skills": (list, "an array"),
        "mcp_configs": (list, "an array"),
        "embedding": (dict, "an object"),
        "tables": (dict, "an object"),
        "raw": (dict, "an object"),
        "catalog": (dict, "an object"),
        "ownership": (dict, "an object"),
        "identity": (dict, "an object"),
        "unsigned": (bool, "a boolean"),
        "chunk_text": (bool, "a boolean"),
    }
    for field_name, (field_type, type_name) in field_types.items():
        if field_name in data and not isinstance(data[field_name], field_type):
            raise ValueError(f"Manifest field '{field_name}' must be {type_name}")

    integer_fields = (
        "document_count",
        "chunk_count",
        "entity_count",
        "relation_count",
        "catalog_object_count",
        "embedding_dimension",
    )
    for field_name in integer_fields:
        value = data.get(field_name, 0)
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"Manifest field '{field_name}' must be an integer")
        if value < 0:
            raise ValueError(f"Manifest field '{field_name}' must be a nonnegative integer")


def _validate_manifest_reference_metadata(
    collection: str, index: int, entry: dict[str, Any]
) -> None:
    """Validate optional metadata without restricting unknown fields."""
    if "scope" in entry:
        scope = entry["scope"]
        if not isinstance(scope, str) or not scope:
            raise ValueError(
                f"Manifest {collection} entry {index} field 'scope' must be a non-empty string"
            )
    if "enabled" in entry and not isinstance(entry["enabled"], bool):
        raise ValueError(f"Manifest {collection} entry {index} field 'enabled' must be a boolean")


def _validate_manifest_reference_entries(data: dict[str, Any]) -> None:
    """Reject malformed skill and MCP registry references at the boundary."""
    for collection in ("skills", "mcp_configs"):
        for index, entry in enumerate(data.get(collection, [])):
            if not isinstance(entry, dict):
                raise ValueError(f"Manifest {collection} entry {index} must be an object")
            for field_name in ("ref", "version_pin"):
                value = entry.get(field_name)
                if not isinstance(value, str) or not value:
                    raise ValueError(
                        f"Manifest {collection} entry {index} field '{field_name}' "
                        "must be a non-empty string"
                    )
            _validate_manifest_reference_metadata(collection, index, entry)


def _validate_nested_manifest_field_types(data: dict[str, Any]) -> None:
    """Validate the declared fields in the schema-final metadata blocks."""
    field_types = {
        "catalog": {
            "catalog_id": (str, "a string"),
            "origin_fingerprint": (str, "a string"),
            "name": (str, "a string"),
            "version": (str, "a string"),
            "description": (str, "a string"),
            "ontology": (str, "a string"),
            "licence": (str, "a string"),
            "contributors": (list, "an array"),
            "provenance": (dict, "an object"),
            "redaction_rules": (list, "an array"),
            "change_notes": (list, "an array"),
            "members": (dict, "an object"),
        },
        "ownership": {
            "generator_site": (str, "a string"),
            "owner_id": (str, "a string"),
            "contributors": (list, "an array"),
            "licence": (str, "a string"),
        },
        "identity": {
            "contract": (str, "a string"),
            "normalizations": (dict, "an object"),
        },
    }
    for block_name, fields in field_types.items():
        block = data.get(block_name)
        if not isinstance(block, dict):
            continue
        for name, (expected_type, requirement) in fields.items():
            if name in block and not isinstance(block[name], expected_type):
                raise ValueError(f"Manifest field '{block_name}.{name}' must be {requirement}")


def _validate_nested_manifest_count(value: Any, field_path: str) -> None:
    """Require a nonnegative integer, excluding JSON booleans."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"Manifest field '{field_path}' must be a nonnegative integer")


def _validate_catalog_member_metadata(data: dict[str, Any]) -> None:
    """Validate the declared member collections and unresolved count."""
    catalog = data.get("catalog")
    if not isinstance(catalog, dict):
        return
    members = catalog.get("members")
    if not isinstance(members, dict):
        return
    for field_name in ("graphs", "skills", "mcp_servers", "embedding_models"):
        if field_name in members and not isinstance(members[field_name], list):
            raise ValueError(f"Manifest field 'catalog.members.{field_name}' must be an array")
    if "unresolved" in members:
        _validate_nested_manifest_count(members["unresolved"], "catalog.members.unresolved")


def _validate_manifest_object_entries(entries: Any, field_path: str) -> None:
    """Require every entry in an optional metadata array to be an object."""
    if not isinstance(entries, list):
        return
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ValueError(f"Manifest {field_path} entry {index} must be an object")


def _validate_embedding_model_ids(entries: Any) -> None:
    """Require model ids: UMRS exports an embedding member as its id string."""
    if not isinstance(entries, list):
        return
    for index, entry in enumerate(entries):
        if not isinstance(entry, str) or not entry:
            raise ValueError(
                f"Manifest catalog.members.embedding_models entry {index} "
                "must be a non-empty string"
            )


def _validate_contributors(entries: Any, field_path: str) -> None:
    """Require names, which UMRS exports, or objects that describe one."""
    if not isinstance(entries, list):
        return
    for index, entry in enumerate(entries):
        if not isinstance(entry, (str, dict)) or not entry:
            raise ValueError(
                f"Manifest {field_path} entry {index} must be a non-empty string or an object"
            )


def _validate_nested_manifest_object_entries(data: dict[str, Any]) -> None:
    """Validate object entries in ownership, catalog provenance, and member arrays."""
    ownership = data.get("ownership")
    if isinstance(ownership, dict):
        _validate_contributors(ownership.get("contributors"), "ownership.contributors")

    catalog = data.get("catalog")
    if not isinstance(catalog, dict):
        return
    _validate_contributors(catalog.get("contributors"), "catalog.contributors")
    for field_name in ("redaction_rules", "change_notes"):
        _validate_manifest_object_entries(catalog.get(field_name), f"catalog.{field_name}")
    members = catalog.get("members")
    if isinstance(members, dict):
        for field_name in ("graphs", "skills", "mcp_servers"):
            _validate_manifest_object_entries(
                members.get(field_name), f"catalog.members.{field_name}"
            )
        _validate_embedding_model_ids(members.get("embedding_models"))


def _validate_identity_normalizations(data: dict[str, Any]) -> None:
    """Normalization names map to non-negative artifact counts (ADR-032)."""
    identity = data.get("identity")
    if not isinstance(identity, dict):
        return
    normalizations = identity.get("normalizations")
    if not isinstance(normalizations, dict):
        return
    for name, count in normalizations.items():
        if not isinstance(count, int) or isinstance(count, bool) or count < 0:
            raise ValueError(
                f"Manifest field 'identity.normalizations.{name}' must be a nonnegative integer"
            )


def _validate_table_metadata(table_name: str, entry: dict[str, Any]) -> None:
    """Check the optional digest and count on one schema-final table entry."""
    if "sha256" in entry:
        digest = entry["sha256"]
        if not isinstance(digest, str) or not _HEX64.fullmatch(digest):
            raise ValueError(
                f"Manifest table {table_name!r} sha256 must be 64 lowercase hex characters"
            )
    if "count" in entry:
        count = entry["count"]
        if isinstance(count, bool) or not isinstance(count, int) or count < 0:
            raise ValueError(f"Manifest table {table_name!r} count must be a nonnegative integer")


def _validate_table_entry(table_name: str, entry: Any) -> None:
    """Reject malformed table metadata before the reader trusts its file."""
    if not isinstance(entry, dict):
        raise ValueError(f"Manifest table {table_name!r} must be an object")
    file_name = entry.get("file")
    if (
        not isinstance(file_name, str)
        or file_name in {"", ".", ".."}
        or Path(file_name).name != file_name
    ):
        raise ValueError(
            f"Manifest table {table_name!r} file must be a plain file name (invalid table path)"
        )
    _validate_table_metadata(table_name, entry)


def _validate_manifest_tables(data: dict[str, Any]) -> None:
    for table_name, entry in data.get("tables", {}).items():
        _validate_table_entry(table_name, entry)


def _validate_upgrade_provenance(data: dict[str, Any]) -> None:
    upgraded_from = data.get("upgraded_from", "")
    if not upgraded_from:
        return
    if upgraded_from not in BUNDLE_ACCEPTED_VERSIONS:
        raise ValueError("Manifest field 'upgraded_from' must name an accepted bundle version")

    version = data.get("version", BUNDLE_VERSION)
    if version in BUNDLE_ACCEPTED_VERSIONS and tuple(
        int(part) for part in upgraded_from.split(".")
    ) >= tuple(int(part) for part in version.split(".")):
        raise ValueError(
            "Manifest field 'upgraded_from' must name an older bundle version "
            "than the manifest version"
        )


def _validate_embedding_pin_types(data: dict[str, Any]) -> None:
    """Reject malformed values inside the optional embedding trust pin."""
    embedding = data.get("embedding", {})
    if not isinstance(embedding, dict):
        return

    field_types = {
        "model": (str, "a string"),
        "dimensions": (int, "an integer"),
        "pending": (bool, "a boolean"),
    }
    for field_name, (field_type, type_name) in field_types.items():
        if field_name not in embedding:
            continue
        value = embedding[field_name]
        if (field_name == "dimensions" and isinstance(value, bool)) or not isinstance(
            value, field_type
        ):
            raise ValueError(f"Manifest field 'embedding.{field_name}' must be {type_name}")

    if embedding.get("dimensions", 1) <= 0 and not embedding.get("pending", False):
        raise ValueError("Manifest field 'embedding.dimensions' must be greater than zero")


def _optional_manifest_object(data: dict[str, Any], name: str) -> dict[str, Any] | None:
    if name not in data:
        return None
    return dict(data[name])


@dataclass
class KnowledgeBundleManifest:
    """Manifest describing a knowledge bundle."""

    format: str = BUNDLE_FORMAT
    version: str = BUNDLE_VERSION
    project_id: str = ""
    project_name: str = ""
    created_at: str = ""
    embedding_model: str = DEFAULT_EMBEDDING_MODEL
    embedding_dimension: int = DEFAULT_EMBEDDING_DIMENSION
    document_count: int = 0
    chunk_count: int = 0
    entity_count: int = 0
    relation_count: int = 0
    catalog_object_count: int = 0
    # v1.2 fields (ADR-032 amendment 2026-09); all optional, absent in legacy
    # flat-layout manifests generated by the legacy writer below this class.
    upgraded_from: str = ""
    generator: str = ""
    generator_version: str = ""
    exported_at: str = ""
    unsigned: bool = False
    skills: list = field(default_factory=list)
    mcp_configs: list = field(default_factory=list)
    embedding: dict = field(default_factory=dict)
    tables: dict = field(default_factory=dict)
    # Schema-final portability and provenance objects. ``None`` means the
    # optional object was absent, keeping legacy/default output unchanged.
    raw: dict[str, Any] | None = None
    catalog: dict[str, Any] | None = None
    ownership: dict[str, Any] | None = None
    identity: dict[str, Any] | None = None
    # v1.3 (ADR-093 D-12): chunk nodes carry their text.
    chunk_text: bool = False

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        for name in ("raw", "catalog", "ownership", "identity"):
            if data[name] is None:
                del data[name]
        return data

    def to_json(self, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, sort_keys=True)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "KnowledgeBundleManifest":
        _validate_manifest_root(data)
        _reject_null_manifest_collections(data)
        _validate_manifest_field_types(data)
        _validate_nested_manifest_field_types(data)
        _validate_catalog_member_metadata(data)
        _validate_nested_manifest_object_entries(data)
        _validate_identity_normalizations(data)
        _validate_manifest_reference_entries(data)
        _validate_manifest_tables(data)
        _validate_upgrade_provenance(data)
        _validate_embedding_pin_types(data)
        # Trust pin (v1.2): if present and not pending, it is authoritative
        # for the legacy alias fields instead of the hardcoded defaults.
        embedding = data.get("embedding") or {}
        pin_model = str(embedding.get("model", "")) if isinstance(embedding, dict) else ""
        pin_dims = int(embedding.get("dimensions") or 0) if isinstance(embedding, dict) else 0
        version = data.get("version", BUNDLE_VERSION)
        upgraded_from = data.get("upgraded_from", "")
        if "upgraded_from" not in data and version in {"1.0", "1.1"}:
            upgraded_from = version
        return cls(
            format=data.get("format", BUNDLE_FORMAT),
            version=version,
            project_id=data.get("project_id", ""),
            project_name=data.get("project_name", ""),
            created_at=data.get("created_at", ""),
            embedding_model=(
                pin_model if pin_model else data.get("embedding_model", DEFAULT_EMBEDDING_MODEL)
            ),
            embedding_dimension=(
                pin_dims
                if pin_dims
                else data.get("embedding_dimension", DEFAULT_EMBEDDING_DIMENSION)
            ),
            document_count=data.get("document_count", 0),
            chunk_count=data.get("chunk_count", 0),
            entity_count=data.get("entity_count", 0),
            relation_count=data.get("relation_count", 0),
            catalog_object_count=data.get("catalog_object_count", 0),
            upgraded_from=upgraded_from,
            generator=data.get("generator", ""),
            generator_version=data.get("generator_version", ""),
            exported_at=data.get("exported_at", ""),
            unsigned=data.get("unsigned", False),
            skills=list(data.get("skills", [])),
            mcp_configs=list(data.get("mcp_configs", [])),
            embedding=dict(embedding),
            tables=dict(data.get("tables", {})),
            raw=_optional_manifest_object(data, "raw"),
            catalog=_optional_manifest_object(data, "catalog"),
            ownership=_optional_manifest_object(data, "ownership"),
            identity=_optional_manifest_object(data, "identity"),
            chunk_text=data.get("chunk_text", False),
        )

    @classmethod
    def from_file(cls, path: Path) -> "KnowledgeBundleManifest":
        """Load a manifest from a ``manifest.json`` file."""
        data = json.loads(path.read_text(encoding="utf-8"))
        return cls.from_dict(data)

    @staticmethod
    def now() -> str:
        """Return current UTC time in ISO 8601 format."""
        return datetime.now(timezone.utc).isoformat()

    def pinned_space(self) -> str:
        """The embedding space the manifest names (ADR-083: the model's
        basename): the trust pin unless it is pending, else the legacy
        ``embedding_model`` field of a manifest without a pin."""
        if self.embedding:
            pending = bool(self.embedding.get("pending"))
            return "" if pending else _basename(self.embedding.get("model"))
        return _basename(self.embedding_model)


# ---------------------------------------------------------------------------
# JSONL and row helpers
# ---------------------------------------------------------------------------


def _iter_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    """Stream a JSONL file row by row (blank lines skipped)."""
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                yield json.loads(line)


def _read_jsonl_rows(path: Path) -> list[dict[str, Any]]:
    """Read a JSONL file into a list of dicts (tolerating blank lines)."""
    return list(_iter_jsonl(path))


def _iter_optional(path: Path) -> Iterator[dict[str, Any]]:
    """Rows of an optional table; none when the file is absent."""
    if path.is_file():
        yield from _iter_jsonl(path)


def _as_dict(value: Any) -> dict[str, Any]:
    """A JSONB column as exported: a dict, or its JSON text."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return {}
    return value if isinstance(value, dict) else {}


def _basename(value: Any) -> str:
    """The last path segment (``/models/e5-base-v2`` → ``e5-base-v2``)."""
    return str(value or "").rstrip("/").rsplit("/", 1)[-1]


def _md5(text: str) -> str:
    return hashlib.md5(text.encode("utf-8"), usedforsecurity=False).hexdigest()


def _chunk_span(content: dict[str, Any]) -> tuple[int, int, str] | None:
    """``(start, end, md5)`` when the chunk node records where its text sits."""
    start, end, md5 = (
        content.get("chunk_start"),
        content.get("chunk_end"),
        content.get("chunk_md5"),
    )
    if isinstance(start, int) and isinstance(end, int) and md5:
        return start, end, str(md5)
    return None


def _first_text(*values: Any) -> str:
    """The first non-blank string among ``values`` ("" when none)."""
    for value in values:
        if isinstance(value, str) and value.strip():
            return value
    return ""


def _artifact_label(row: dict[str, Any]) -> str:
    """An artifact's trusted name, in the server's order (``source_name``,
    the staged upload key, the title), then the upload's filename."""
    meta = _as_dict(row.get("metadata"))
    return _first_text(
        meta.get("source_name"),
        _basename(meta.get("staged_from")),
        meta.get("title"),
        row.get("title"),
        meta.get("filename"),
    ).strip()


# ---------------------------------------------------------------------------
# Chunk rows of the flat layout
# ---------------------------------------------------------------------------


@dataclass
class _ArtifactIndex:
    """``artifacts.jsonl`` and ``raw_objects.jsonl`` as the chunk reader
    needs them: labels, the artifact of a rag.upload document, raw objects."""

    root: Path
    labels: dict[str, str] = field(default_factory=dict)
    by_document: dict[str, str] = field(default_factory=dict)
    digests: dict[str, str] = field(default_factory=dict)
    raw_digests: set[str] = field(default_factory=set)

    @classmethod
    def load(cls, root: Path) -> "_ArtifactIndex":
        index = cls(root)
        for row in _iter_optional(root / ARTIFACTS_FILENAME):
            index._add(row)
        for row in _iter_optional(root / RAW_TABLE_FILENAME):
            index.raw_digests.add(str(row.get("content_hash") or ""))
        return index

    def _add(self, row: dict[str, Any]) -> None:
        artifact_id = str(row.get("artifact_id") or "")
        if not artifact_id:
            return
        self.labels[artifact_id] = _artifact_label(row)
        self.digests[artifact_id] = str(row.get("content_hash") or "")
        document_id = _as_dict(row.get("metadata")).get("document_id")
        if document_id:
            self.by_document.setdefault(str(document_id), artifact_id)

    def artifact_of(self, content: dict[str, Any]) -> str:
        """The chunk's artifact: its own ``artifact_id``, else the artifact
        its ``document_id`` names (chunks minted by a rag upload)."""
        artifact_id = str(content.get("artifact_id") or "")
        if artifact_id:
            return artifact_id
        return self.by_document.get(str(content.get("document_id") or ""), "")

    def raw_path(self, artifact_id: str) -> Path | None:
        """The artifact's carried raw object (``raw/<sha256>``), when the raw
        table lists it and the file is present. The path is built from the
        digest, never from a row's ``file`` field."""
        digest = self.digests.get(artifact_id, "")
        if digest not in self.raw_digests or not _HEX64.match(digest):
            return None
        path = self.root / RAW_DIRNAME / digest
        return path if path.is_file() else None


class _RawTexts:
    """Decoded raw objects, a few artifacts at a time, each read once."""

    def __init__(self, index: _ArtifactIndex) -> None:
        self._index = index
        self._cache: dict[str, str | None] = {}

    def text(self, artifact_id: str) -> str | None:
        if artifact_id not in self._cache:
            if len(self._cache) >= _RAW_CACHE_ARTIFACTS:
                self._cache.pop(next(iter(self._cache)))
            self._cache[artifact_id] = self._decode(artifact_id)
        return self._cache[artifact_id]

    def _decode(self, artifact_id: str) -> str | None:
        path = self._index.raw_path(artifact_id)
        if path is None:
            return None
        return decode_chunked(path.read_bytes())


#: A PDF, or a zip container (a PPTX): the embed job chunked the text its
#: extractor produced, which an offline reader cannot reproduce.
_EXTRACTED_MAGIC = (b"%PDF", b"PK\x03\x04")


def decode_chunked(raw: bytes) -> str | None:
    """The text the embed job chunked from a raw object, as umrs
    ``retrieval.hydrate.decode_chunked`` decodes it: UTF-8 with undecodable
    bytes dropped, NUL removed, outer whitespace stripped; chunk offsets index
    this string. ``None`` for a PDF or a PPTX, whose chunks index extracted
    text (their chunks fall back to the node text or the excerpt; review
    chunk-data-12, 2026-10-10)."""
    if raw.startswith(_EXTRACTED_MAGIC):
        return None
    return raw.decode("utf-8", errors="ignore").replace("\x00", "").strip()


def _raw_slice(content: dict[str, Any], texts: _RawTexts, artifact_id: str) -> str:
    """The chunk's text from its artifact's raw object, only when its md5
    matches the node's ``chunk_md5``."""
    span = _chunk_span(content)
    document = texts.text(artifact_id) if span is not None and artifact_id else None
    if span is None or not document:
        return ""
    piece = document[span[0] : span[1]]
    return piece if _md5(piece) == span[2] else ""


def _md5_matches(text: str, content: dict[str, Any]) -> bool:
    span = _chunk_span(content)
    return span is not None and _md5(text) == span[2]


def _chunk_text(
    row: dict[str, Any], content: dict[str, Any], texts: _RawTexts, artifact_id: str
) -> tuple[str, str]:
    """``(text, text_source)`` of a chunk node, the umrs reader's order
    (``bundle_reader.chunk_passage``): the node's own text when its md5
    matches (a v1.3 node's ``text``, else a canonized chunk's
    ``content.text``), the md5-verified raw slice, the node's text cut at
    4,096 characters or unverified, else the excerpt; ``("", "")`` when the
    node has none."""
    own = _first_text(row.get("text"), content.get("text"))
    if own and _md5_matches(own, content):
        return own, TEXT_FROM_NODE
    sliced = _raw_slice(content, texts, artifact_id)
    if sliced:
        return sliced, TEXT_FROM_ARTIFACT
    if own:
        return own, TEXT_FROM_NODE
    excerpt = _first_text(content.get("excerpt"))
    return (excerpt, TEXT_FROM_EXCERPT) if excerpt else ("", "")


def _chunk_position(content: dict[str, Any]) -> tuple[int, list[int] | None, str]:
    """``(chunk_index, [start, end] | None, section)`` of a chunk node."""
    index = content.get("chunk_index")
    span = _chunk_span(content)
    return (
        index if isinstance(index, int) else 0,
        [span[0], span[1]] if span else None,
        str(content.get("section") or ""),
    )


def _chunk_row(
    row: dict[str, Any], content: dict[str, Any], index: _ArtifactIndex, texts: _RawTexts
) -> dict[str, Any]:
    """One chunk node as an offline chunk row (the legacy chunk keys
    ``chunk_id``/``document_id``/``content``/``metadata`` plus the passage
    fields the retrieve verb returns)."""
    node_id = str(row.get("node_id") or "")
    artifact_id = index.artifact_of(content)
    text, text_source = _chunk_text(row, content, texts, artifact_id)
    document_id = artifact_id or str(content.get("document_id") or "")
    name = index.labels.get(artifact_id) or document_id or node_id
    position, span, section = _chunk_position(content)
    return {
        "chunk_id": node_id,
        "node_id": node_id,
        "document_id": document_id,
        "artifact_id": artifact_id,
        "content": text,
        # The C9 header: the exported prefix, else the node's own (a v1.2
        # bundle, or a v1.3 chunk exported through the artifact slice).
        "header": _first_text(row.get("text_header"), content.get("header")),
        "text_source": text_source,
        "source_name": name,
        "section": section,
        "chunk_index": position,
        "chunk_count": 0,
        "span": span,
        "metadata": {
            "node_id": node_id,
            "artifact_id": artifact_id,
            "source_name": name,
            "section": section,
            "chunk_index": position,
            "text_source": text_source,
            "text_truncated": bool(row.get("text_truncated")),
        },
    }


def _with_chunk_counts(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Fill each row's ``chunk_count`` (chunks of its document)."""
    counts = Counter(row["document_id"] for row in rows)
    for row in rows:
        row["chunk_count"] = counts[row["document_id"]]
    return rows


def _vector_row(row: dict[str, Any]) -> dict[str, Any] | None:
    """A node_embeddings.jsonl row keyed by its node id, with its space."""
    node_id = str(row.get("node_id") or "")
    vector = row.get("embedding")
    if not node_id or not isinstance(vector, list) or not vector:
        return None
    return {**row, "node_id": node_id, "space": _basename(row.get("model_name"))}


def _keyed_vector(row: dict[str, Any], pinned: str) -> tuple[str, str, list[float]] | None:
    """``(space, chunk id, vector)`` of an embedding row: a flat row's node id
    and space, a legacy row's chunk id in the manifest's space."""
    key = str(row.get("node_id") or row.get("chunk_id") or "")
    vector = row.get("embedding")
    if not key or not isinstance(vector, list) or not vector:
        return None
    return str(row.get("space") or pinned), key, vector


def _pick_space(by_space: dict[str, dict[str, array]], pinned: str) -> str:
    """The pinned space when the bundle has chunk vectors in it, else the
    space holding the most chunk vectors."""
    if pinned in by_space:
        return pinned
    if not by_space:
        return ""
    return max(by_space, key=lambda space: len(by_space[space]))


# ---------------------------------------------------------------------------
# Bundle Reader
# ---------------------------------------------------------------------------


def _safe_extract_zip(archive: Path, dest: Path) -> None:
    """Extract a ZIP archive after checking every member's path and type."""
    with zipfile.ZipFile(archive) as zf:
        members = zf.infolist()
        for member in members:
            parts = Path(member.filename).parts
            if member.filename.startswith("/") or ".." in parts:
                raise ValueError(f"unsafe path in bundle archive: {member.filename!r}")
            kind = stat.S_IFMT(member.external_attr >> 16)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError(f"unsupported member in bundle archive: {member.filename!r}")
        zf.extractall(dest, members=members)  # noqa: S202 — members checked above


def _safe_extract_tar(archive: Path, dest: Path) -> None:
    """Extract a bundle archive: regular files and directories only, no
    absolute or ``..`` paths (a hostile archive raises ValueError)."""
    with tarfile.open(archive, "r:gz") as tf:
        members = tf.getmembers()
        for member in members:
            parts = Path(member.name).parts
            if member.name.startswith("/") or ".." in parts:
                raise ValueError(f"unsafe path in bundle archive: {member.name!r}")
            if not (member.isfile() or member.isdir()):
                raise ValueError(f"unsupported member in bundle archive: {member.name!r}")
        tf.extractall(dest, members=members)  # noqa: S202 — members checked above


def _archive_root(dest: Path) -> Path:
    """The directory holding the manifest: the top level or its single child
    (the server packs the bundle under ``bundle/``)."""
    if (dest / MANIFEST_FILENAME).is_file():
        return dest
    children = [p for p in dest.iterdir() if p.is_dir()]
    if len(children) == 1 and (children[0] / MANIFEST_FILENAME).is_file():
        return children[0]
    return dest


@dataclass
class KnowledgeBundleReader:
    """Read a knowledge bundle from a directory or ``.kb`` zip archive.

    Usage::

        reader = KnowledgeBundleReader(Path("my-project.kb"))
        manifest = reader.read_manifest()
        chunks = reader.read_chunks()
        embeddings = reader.read_embeddings()
        entities, relations = reader.read_graph()
        catalog = reader.read_catalog()
    """

    bundle_path: Path
    _extracted_dir: Path | None = None
    _is_zip: bool = False
    _root: Path | None = None  # manifest directory inside an extracted archive

    def __post_init__(self) -> None:
        self.bundle_path = self.bundle_path.resolve()
        if not self.bundle_path.exists():
            raise FileNotFoundError(f"Knowledge bundle not found: {self.bundle_path}")

        if self.bundle_path.is_file() and self.bundle_path.suffix == ".kb":
            self._is_zip = True
            self._extracted_dir = self._fresh_extract_dir(self.bundle_path.stem)
            _safe_extract_zip(self.bundle_path, self._extracted_dir)
        elif self.bundle_path.is_file() and self.bundle_path.name.endswith(".tar.gz"):
            # The server export archive (D-40): <job>.kb.tar.gz.
            self._is_zip = True
            name = self.bundle_path.name.removesuffix(".tar.gz")
            self._extracted_dir = self._fresh_extract_dir(name)
            _safe_extract_tar(self.bundle_path, self._extracted_dir)
            self._root = _archive_root(self._extracted_dir)
        elif self.bundle_path.is_dir():
            self._extracted_dir = self.bundle_path
        else:
            raise ValueError(
                "Invalid bundle path (must be a .kb file, a .kb.tar.gz archive or "
                f"a directory): {self.bundle_path}"
            )

    def _fresh_extract_dir(self, stem: str) -> Path:
        extracted = self.bundle_path.parent / f".{stem}.extracted"
        if extracted.exists():
            shutil.rmtree(extracted)
        extracted.mkdir(parents=True)
        return extracted

    @property
    def _work_dir(self) -> Path:
        assert self._extracted_dir is not None
        return self._root or self._extracted_dir

    def _flat_layout(self) -> bool:
        """The umrs export layout (v1.2/v1.3): ``nodes.jsonl`` at the root."""
        return (self._work_dir / NODES_FILENAME).is_file()

    def read_manifest(self) -> KnowledgeBundleManifest:
        """Read and return the bundle manifest."""
        manifest_path = self._work_dir / MANIFEST_FILENAME
        if not manifest_path.exists():
            raise FileNotFoundError(f"Manifest not found in bundle: {manifest_path}")
        return KnowledgeBundleManifest.from_file(manifest_path)

    def read_chunks(self) -> list[dict[str, Any]]:
        """Document chunks: the legacy ``chunks.jsonl`` rows as stored, else
        one flat row per chunk node of ``nodes.jsonl`` (v1.2/v1.3).

        A flat row keeps the legacy keys (``chunk_id`` = node id,
        ``document_id`` = artifact id, ``content`` = text, ``metadata``) and
        adds ``node_id``, ``artifact_id``, ``source_name`` (from
        ``artifacts.jsonl``), ``header`` (a C9 chunk's header: the v1.3
        ``text_header``, else ``content.header``; "" without one),
        ``section``, ``chunk_index``, ``chunk_count``, ``span`` and
        ``text_source`` (``node`` | ``artifact`` | ``excerpt``, "" when the
        node has no text). nodes.jsonl is streamed: only chunk rows are kept.
        """
        legacy = self._first_existing(
            self._work_dir / "documents" / "chunks.jsonl",
            self._work_dir / "chunks.jsonl",  # legacy flat layout
        )
        if legacy is not None:
            return _read_jsonl_rows(legacy)
        if not self._flat_layout():
            return []
        return _with_chunk_counts(list(self._iter_flat_chunks()))

    def _iter_flat_chunks(self) -> Iterator[dict[str, Any]]:
        index = _ArtifactIndex.load(self._work_dir)
        texts = _RawTexts(index)
        for row in _iter_jsonl(self._work_dir / NODES_FILENAME):
            content = _as_dict(row.get("content"))
            if content.get("kind") == "chunk":
                yield _chunk_row(row, content, index, texts)

    def _first_existing(self, *paths: Path) -> Path | None:
        """Return the first path that exists, or None."""
        for path in paths:
            if path.exists():
                return path
        return None

    def read_embeddings(self) -> list[dict[str, Any]]:
        """Embedding rows (see :meth:`iter_embeddings`)."""
        return list(self.iter_embeddings())

    def iter_embeddings(self) -> Iterator[dict[str, Any]]:
        """Stream embedding rows: the legacy layout's rows as stored; for the
        flat layout ``node_embeddings.jsonl``, each row keyed by ``node_id``
        and carrying its ``space`` (the model's basename, ADR-083). The flat
        layout's ``embeddings.jsonl`` (the memory_vectors dump) holds no
        chunk vectors and is never read here."""
        canonical = self._work_dir / "embeddings" / "embeddings.jsonl"
        if canonical.exists():
            yield from _iter_jsonl(canonical)
        elif self._flat_layout():
            for raw in _iter_optional(self._work_dir / NODE_EMBEDDINGS_FILENAME):
                row = _vector_row(raw)
                if row is not None:
                    yield row
        else:
            yield from _iter_optional(self._work_dir / "embeddings.jsonl")  # legacy flat

    def chunk_vectors(self, chunk_ids: Iterable[str]) -> tuple[str, dict[str, array]]:
        """``(space, {node_id: vector})`` for the given chunks, in ONE space.

        Rows are keyed by ``node_id`` (legacy rows by ``chunk_id``), never by
        position. The space is the manifest's pin when the bundle has chunk
        vectors in it, else the space most chunk vectors are in. Vectors are
        kept as float32 arrays; the table is streamed.
        """
        wanted = {key for key in chunk_ids if key}
        pinned = self.read_manifest().pinned_space()
        by_space: dict[str, dict[str, array]] = {}
        for row in self.iter_embeddings():
            keyed = _keyed_vector(row, pinned)
            if keyed is not None and keyed[1] in wanted:
                by_space.setdefault(keyed[0], {})[keyed[1]] = array("f", keyed[2])
        space = _pick_space(by_space, pinned)
        return space, by_space.get(space, {})

    def read_graph(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Read knowledge graph rows (canonical, legacy flat, or 8-table layout)."""
        entities_path = self._first_existing(
            self._work_dir / "graph" / "entities.json",
            self._work_dir / "entities.json",  # legacy flat layout
        )
        relations_path = self._first_existing(
            self._work_dir / "graph" / "relations.json",
            self._work_dir / "relations.json",  # legacy flat layout
        )

        entities: list[dict[str, Any]] = []
        if entities_path is not None:
            entities = json.loads(entities_path.read_text(encoding="utf-8"))

        relations: list[dict[str, Any]] = []
        if relations_path is not None:
            relations = json.loads(relations_path.read_text(encoding="utf-8"))

        if not entities and not relations:
            nodes_path = self._work_dir / NODES_FILENAME  # 8-table (umrs) layout
            edges_path = self._work_dir / "edges.jsonl"
            if nodes_path.exists():
                entities = _read_jsonl_rows(nodes_path)
            if edges_path.exists():
                relations = _read_jsonl_rows(edges_path)

        return entities, relations

    def read_catalog(self) -> list[dict[str, Any]]:
        """Read science catalog metadata (canonical, legacy flat, or 8-table)."""
        cat_path = self._first_existing(
            self._work_dir / "catalog" / "catalog.json",
            self._work_dir / "catalog.json",  # legacy flat layout
        )
        if cat_path is not None:
            return json.loads(cat_path.read_text(encoding="utf-8"))
        cat_sql_path = self._work_dir / "catalog.jsonl"  # 8-table (umrs) layout
        if cat_sql_path.exists():
            return _read_jsonl_rows(cat_sql_path)
        return []

    def read_bm25_index(self) -> Any:
        """Read a serialized BM25 index."""
        import pickle

        bm25_path = self._work_dir / "bm25_index" / "bm25.pkl"
        if not bm25_path.exists():
            return None
        with bm25_path.open("rb") as f:
            return pickle.load(f)

    def cleanup(self) -> None:
        """Clean up extracted files (for zip bundles)."""
        if self._is_zip and self._extracted_dir and self._extracted_dir.exists():
            shutil.rmtree(self._extracted_dir)


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _file_sha256(path: Path) -> str:
    """Return a file's SHA-256 without loading the whole table into memory."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _reject_table_symlink(bundle_dir: Path, table_name: str, file_name: str) -> None:
    """Reject a digest-pinned table whose path contains a symbolic link."""
    path = bundle_dir / file_name
    current = bundle_dir
    for part in path.relative_to(bundle_dir).parts:
        current /= part
        if not current.is_symlink():
            continue
        if current == path:
            raise ValueError(f"table {table_name!r} is a symlink: {file_name}")
        raise ValueError(f"table {table_name!r} path traverses a symlink: {file_name}")


def _validate_table_digests(bundle_dir: Path, tables: dict[str, Any]) -> None:
    """Check digest-pinned tables and their counts; legacy entries still pass."""
    for name, entry in tables.items():
        if not isinstance(entry, dict) or "sha256" not in entry:
            continue
        file_name = entry.get("file")
        if (
            not isinstance(file_name, str)
            or file_name in {"", ".", ".."}
            or Path(file_name).name != file_name
        ):
            raise ValueError(f"Pinned table must use a plain file name: {file_name!r}")
        _reject_table_symlink(bundle_dir, name, file_name)
        path = bundle_dir / file_name
        if not path.is_file():
            raise ValueError(f"Pinned table is missing or not a regular file: {file_name}")
        if _file_sha256(path) != entry["sha256"]:
            raise ValueError(f"Bundle table digest mismatch: {file_name}")
        _validate_pinned_table_count(path, name, entry.get("count"))


def _validate_pinned_table_count(path: Path, name: str, declared: int | None) -> None:
    """Enforce a schema-final table count after its digest has matched."""
    if declared is None:
        return
    with path.open("r", encoding="utf-8") as handle:
        actual = sum(1 for line in handle if line.strip())
    if declared != actual:
        raise ValueError(
            f"Bundle table '{name}' count mismatch: manifest declares {declared}, found {actual}"
        )


def _table_path(bundle_dir: Path, table_name: str, entry: dict[str, Any]) -> Path:
    """Return a contained table path that names a regular file."""
    file_name = entry.get("file")
    if not isinstance(file_name, str) or not file_name or "\x00" in file_name:
        raise ValueError(f"Bundle table {table_name!r} has invalid table path: {file_name!r}")
    relative = Path(file_name)
    if relative.is_absolute() or relative.name != file_name or ".." in relative.parts:
        raise ValueError(f"Bundle table {table_name!r} has invalid table path: {file_name!r}")
    path = bundle_dir / relative
    try:
        path.relative_to(bundle_dir)
    except ValueError:
        raise ValueError(
            f"Bundle table {table_name!r} has invalid table path: {file_name!r}"
        ) from None
    if not path.is_file():
        raise ValueError(
            f"Bundle table {table_name!r} is missing or not a regular file: {file_name}"
        )
    return path


def _declared_embedding_dimension(
    manifest_data: dict[str, Any], manifest: KnowledgeBundleManifest
) -> int | None:
    """Return an explicit usable dimension, leaving legacy unpinned bundles exempt."""
    embedding = manifest_data.get("embedding")
    pin_dimensions = embedding.get("dimensions", 0) if isinstance(embedding, dict) else 0
    legacy_dimensions = manifest_data.get("embedding_dimension", 0)
    if manifest.embedding_dimension <= 0:
        return None
    if pin_dimensions > 0 or legacy_dimensions > 0:
        return manifest.embedding_dimension
    return None


def _is_finite_real(value: Any) -> bool:
    """Return whether a JSON value is an accepted embedding component."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return not isinstance(value, float) or math.isfinite(value)


def _validate_embedding_row(
    table_name: str,
    row: dict[str, Any],
    line_number: int,
    embedding_dimension: int | None,
) -> None:
    """Validate vector values and their length against an explicit declaration."""
    if table_name not in {"embeddings", "node_embeddings"}:
        return
    vector = (
        row.get("embedding")
        if table_name == "node_embeddings"
        else row.get("vector", row.get("embedding"))
    )
    if not isinstance(vector, list):
        return
    for index, value in enumerate(vector):
        if not _is_finite_real(value):
            raise ValueError(
                f"Bundle table '{table_name}' line {line_number}: "
                f"embedding value at index {index} must be a finite real number"
            )
    if embedding_dimension is not None and len(vector) != embedding_dimension:
        raise ValueError(
            f"Bundle table '{table_name}' line {line_number}: embedding dimension mismatch "
            f"(manifest declares {embedding_dimension}, found {len(vector)})"
        )


def _validate_table_rows(
    bundle_dir: Path, tables: dict[str, Any], embedding_dimension: int | None = None
) -> None:
    """Validate declared JSONL rows and counts for tables without digest pins."""
    for table_name, entry in tables.items():
        path = _table_path(bundle_dir, table_name, entry)
        actual = 0
        with path.open("r", encoding="utf-8") as handle:
            for line_number, line in enumerate(handle, start=1):
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        f"Bundle table '{table_name}' line {line_number}: invalid JSON ({exc.msg})"
                    ) from exc
                if not isinstance(row, dict):
                    raise ValueError(
                        f"Bundle table '{table_name}' line {line_number}: expected a JSON object"
                    )
                _validate_embedding_row(table_name, row, line_number, embedding_dimension)
                actual += 1
        declared = entry.get("count")
        if "sha256" not in entry and declared is not None and declared != actual:
            raise ValueError(
                f"Bundle table '{table_name}' count mismatch: "
                f"manifest declares {declared}, found {actual}"
            )


def _raw_object_path(bundle_dir: Path, row: dict[str, Any]) -> Path:
    """Check a raw row's address and size metadata; return its payload path."""
    content_hash = row.get("content_hash")
    file_name = row.get("file")
    if not isinstance(content_hash, str) or not _HEX64.fullmatch(content_hash):
        raise ValueError(
            f"raw object has an invalid content_hash: {content_hash!r} (file {file_name!r})"
        )
    if file_name != f"raw/{content_hash}":
        raise ValueError(f"raw object file must be 'raw/{content_hash}': {file_name!r}")
    size_bytes = row.get("size_bytes")
    if isinstance(size_bytes, bool) or not isinstance(size_bytes, int) or size_bytes < 0:
        raise ValueError(f"raw object size_bytes must be a nonnegative integer: {file_name}")

    return bundle_dir / "raw" / content_hash


def _validate_raw_object(bundle_dir: Path, row: dict[str, Any]) -> None:
    """Verify one raw row's content-addressed path, size, and payload digest."""
    path = _raw_object_path(bundle_dir, row)
    file_name = row["file"]
    if path.is_symlink():
        raise ValueError(f"raw object is a symlink: {file_name}")
    if not path.is_file():
        raise ValueError(f"raw object missing: {file_name}")
    actual_size = path.stat().st_size
    if actual_size != row["size_bytes"]:
        raise ValueError(
            f"raw object size mismatch: {file_name} "
            f"(declared {row['size_bytes']} bytes, found {actual_size})"
        )
    actual_hash = _file_sha256(path)
    if actual_hash != row["content_hash"]:
        raise ValueError(
            f"raw object hash mismatch: {file_name} "
            f"(expected SHA-256 {row['content_hash']}, found {actual_hash})"
        )


def _reject_duplicate_raw_row(row: dict[str, Any], seen_rows: set[str]) -> None:
    """Reject an exact duplicate without conflating rows sharing a digest."""
    row_key = json.dumps(row, sort_keys=True, separators=(",", ":"))
    if row_key in seen_rows:
        raise ValueError(f"duplicate raw object row: {row['file']}")
    seen_rows.add(row_key)


def _validate_raw_manifest_scalars(raw: Any) -> None:
    """Validate optional raw-manifest scalars before raw-object validation uses them."""
    if not isinstance(raw, dict):
        return
    if not isinstance(raw.get("included", False), bool):
        raise ValueError("Manifest field 'raw.included' must be a boolean")
    _validate_nested_manifest_count(raw.get("count", 0), "raw.count")
    if "bytes" in raw:
        _validate_nested_manifest_count(raw["bytes"], "raw.bytes")


def _require_raw_table_when_included(bundle_dir: Path, raw: Any) -> None:
    """Require the raw-object table whenever the manifest includes raw objects."""
    if (
        isinstance(raw, dict)
        and raw.get("included")
        and not (bundle_dir / RAW_TABLE_FILENAME).is_file()
    ):
        raise ValueError(f"raw objects are included but {RAW_TABLE_FILENAME} is missing")


def _reject_raw_symlink(path: Path) -> None:
    """Reject raw-object symlinks, including links whose targets are missing."""
    if path.is_symlink():
        raise ValueError(f"raw object is a symlink: raw/{path.name}")


def _raw_directory(bundle_dir: Path) -> Path:
    """Return the raw directory after rejecting a symlinked parent."""
    raw_dir = bundle_dir / "raw"
    if raw_dir.is_symlink():
        raise ValueError("raw directory is a symlink: raw")
    return raw_dir


def _validate_raw_totals(raw: Any, actual: int, actual_bytes: int) -> None:
    """Check the optional manifest totals against the raw-object rows."""
    declared = raw.get("count", 0) if isinstance(raw, dict) else 0
    if declared != actual:
        raise ValueError(f"raw object count mismatch: manifest declares {declared}, found {actual}")
    declared_bytes = raw.get("bytes") if isinstance(raw, dict) else None
    if declared_bytes is not None and declared_bytes != actual_bytes:
        raise ValueError(
            f"raw byte-count mismatch: manifest declares {declared_bytes}, found {actual_bytes}"
        )


def _validate_raw_objects(bundle_dir: Path) -> None:
    """Validate listed payloads and reject unlisted regular files under raw/."""
    raw_dir = _raw_directory(bundle_dir)

    listed = set()
    seen_rows: set[str] = set()
    actual = 0
    actual_bytes = 0
    for row in _iter_optional(bundle_dir / RAW_TABLE_FILENAME):
        if not isinstance(row, dict):
            raise ValueError("raw object row must be a JSON object")
        _validate_raw_object(bundle_dir, row)
        _reject_duplicate_raw_row(row, seen_rows)
        listed.add(row["content_hash"])
        actual += 1
        actual_bytes += row["size_bytes"]

    manifest_data = json.loads((bundle_dir / MANIFEST_FILENAME).read_text(encoding="utf-8"))
    raw = manifest_data.get("raw", {})
    _validate_raw_manifest_scalars(raw)
    _require_raw_table_when_included(bundle_dir, raw)
    _validate_raw_totals(raw, actual, actual_bytes)

    if not raw_dir.is_dir():
        return
    for path in sorted(raw_dir.rglob("*")):
        _reject_raw_symlink(path)
        relative_path = path.relative_to(raw_dir).as_posix()
        if path.is_file() and relative_path not in listed:
            raise ValueError(f"unlisted raw object: raw/{relative_path}")


def validate_bundle(bundle_path: Path) -> KnowledgeBundleManifest:
    """Validate a knowledge bundle and return its manifest.

    Performs comprehensive validation including:
    - Bundle format and schema version
    - Manifest completeness (required fields)
    - Content integrity (declared tables contain JSON objects and match digest pins)
    - Content counts (chunk count matches actual chunks)
    - Graph consistency (entity/relation count matches)

    Raises:
        FileNotFoundError: If the bundle or manifest doesn't exist.
        ValueError: If the bundle format, schema, or content is invalid.
    """
    reader = KnowledgeBundleReader(bundle_path)

    try:
        # 1. Validate bundle path
        if not reader.bundle_path.exists():
            raise FileNotFoundError(f"Knowledge bundle not found: {reader.bundle_path}")

        # 2. Validate manifest format and schema
        manifest_path = reader._work_dir / MANIFEST_FILENAME
        if not manifest_path.exists():
            raise FileNotFoundError(f"Manifest not found in bundle: {manifest_path}")
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest = KnowledgeBundleManifest.from_dict(manifest_data)
        _check_manifest_contract(manifest)
        _validate_table_digests(reader._work_dir, manifest.tables)
        _validate_table_rows(
            reader._work_dir,
            manifest.tables,
            _declared_embedding_dimension(manifest_data, manifest),
        )
        _validate_raw_objects(reader._work_dir)
        # 3. Validate content integrity (embeddings are counted, not held)
        entities, relations = reader.read_graph()
        actual = {
            "chunks": len(reader.read_chunks()),
            "embeddings": sum(1 for _row in reader.iter_embeddings()),
            "entities": len(entities),
            "relations": len(relations),
            "catalog objects": len(reader.read_catalog()),
        }
        if manifest.tables:
            _validate_schema_final_count_claims(manifest, actual)
        _warn_count_mismatches(manifest, actual)
        return manifest
    finally:
        reader.cleanup()


def _check_manifest_contract(manifest: KnowledgeBundleManifest) -> None:
    """Format / schema-version / required-field checks (raises ValueError)."""
    if manifest.format != BUNDLE_FORMAT:
        raise ValueError(
            f"Invalid bundle format: expected '{BUNDLE_FORMAT}', got '{manifest.format}'"
        )
    if manifest.version not in BUNDLE_ACCEPTED_VERSIONS:
        raise ValueError(
            f"Unsupported bundle schema version: got '{manifest.version}' "
            f"(accepted: {', '.join(sorted(BUNDLE_ACCEPTED_VERSIONS))}). Upgrade the "
            "knowledge bundle or use a compatible r4 version."
        )
    if not manifest.project_id:
        raise ValueError("Bundle manifest missing required field: 'project_id'")


def _declared_counts(manifest: KnowledgeBundleManifest) -> dict[str, int | None]:
    """The counts the manifest declares. A v1.2+ manifest declares its counts
    in ``tables``, so its unset legacy count fields (0) declare nothing."""
    legacy_only = not manifest.tables
    declared: dict[str, int | None] = {
        "chunks": manifest.chunk_count,
        "embeddings": getattr(manifest, "embedding_count", None),
        "entities": manifest.entity_count,
        "relations": manifest.relation_count,
        "catalog objects": getattr(manifest, "catalog_object_count", None),
    }
    return {name: n for name, n in declared.items() if n is not None and (n or legacy_only)}


def _validate_schema_final_count_claims(
    manifest: KnowledgeBundleManifest, actual: dict[str, int]
) -> None:
    """Reject nonzero legacy count claims that contradict schema-final tables."""
    for name, declared in _declared_counts(manifest).items():
        if declared != actual.get(name, 0):
            raise ValueError(
                f"Bundle count mismatch: manifest reports {declared} {name}, "
                f"found {actual.get(name, 0)}"
            )


def _warn_count_mismatches(manifest: KnowledgeBundleManifest, actual: dict[str, int]) -> None:
    """Warn (not fail) when manifest counts disagree with actual content."""
    for name, declared in _declared_counts(manifest).items():
        if declared != actual.get(name, 0):
            logger.warning(
                "Bundle count mismatch: manifest reports %d %s, found %d",
                declared,
                name,
                actual.get(name, 0),
            )
    if not actual.get("chunks") and not actual.get("entities"):
        logger.warning("Bundle is empty (0 chunks, 0 entities)")


__all__ = [
    "BUNDLE_ACCEPTED_VERSIONS",
    "BUNDLE_FORMAT",
    "BUNDLE_VERSION",
    "TEXT_FROM_ARTIFACT",
    "TEXT_FROM_EXCERPT",
    "TEXT_FROM_NODE",
    "KnowledgeBundleManifest",
    "KnowledgeBundleReader",
    "validate_bundle",
]
