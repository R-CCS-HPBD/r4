"""R4 reads the bundle manifest the REAL UMRS exporter writes.

R4's validator and its fixtures were once written from a guess of the shape:
task 3388 required every ``catalog.members.embedding_models`` entry to be an
object, while UMRS writes model ids, so R4 refused a genuine export
(2027-01-01). Here the manifest comes from ``KnowledgeExportEngine`` itself,
over registry rows with every member kind filled.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

from umrs.knowledge.bundle_export import KnowledgeExportEngine
from umrs.knowledge.graph_registry import default_graph_id

from r4.knowledge_bundle import KnowledgeBundleManifest

PROJECT = "proj-a"
CATALOG = {
    "catalog_id": "scat-1",
    "name": "mof-defects",
    "version": "0.2.0",
    "description": "defects",
    "ontology": "r4-default",
    "contributors": '["alice"]',
    "licence": "CC-BY-4.0",
    "provenance": '{"source": "lab-ingest"}',
    "redaction_rules": "[]",
    "change_note": "added spectra",
    "owner_id": "alice",
    "member_graph_ids": [default_graph_id(PROJECT), "g-spectra"],
    "skill_ids": ["sk-fit"],
    "mcp_server_ids": ["mcp-1"],
    "embedding_model_ids": ["example/embed-v2"],
}
ROWS = {
    "FROM umrs_installation": [{"installation_id": "installation-a"}],
    "SELECT version, change_note": [{"version": "0.2.0", "change_note": "added spectra"}],
    "FROM scientific_catalogs": [CATALOG],
    "FROM knowledge_graphs": [{"graph_id": "g-spectra", "name": "spectra"}],
    "FROM skills": [{"skill_id": "sk-fit", "scope": "project", "name": "fit", "version": "1.0.0"}],
    "FROM mcp_servers": [{"server_id": "mcp-1", "name": "microscope", "version": "0.2.0"}],
}


class _Pool:
    """The registry rows the exporter asks for, by table."""

    async def fetch(self, query: str, *_args: Any) -> list[dict[str, Any]]:
        return next((rows for table, rows in ROWS.items() if table in query), [])

    async def fetchrow(self, query: str, *args: Any) -> dict[str, Any] | None:
        return next(iter(await self.fetch(query, *args)), None)


async def _exported(output: Path) -> dict[str, Any]:
    store = MagicMock()
    store._pool = _Pool()
    engine = KnowledgeExportEngine(store=store, output_dir=str(output), secret_key="")
    record = await engine._resolve_catalog_record(PROJECT)
    manifest = engine._build_manifest(PROJECT, {}, {}, catalog_record=record)
    return json.loads(json.dumps(manifest))


def test_r4_reads_the_manifest_umrs_exports(tmp_path: Path) -> None:
    manifest = asyncio.run(_exported(tmp_path))
    members = manifest["catalog"]["members"]
    filled = ("graphs", "skills", "mcp_servers", "embedding_models")
    assert all(members[kind] for kind in filled), members

    read = KnowledgeBundleManifest.from_dict(manifest)

    assert read.to_dict()["catalog"] == manifest["catalog"]
