"""Store a research round's result through the publication artifact route."""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any


class ResultStorageError(ValueError):
    """A storage receipt cannot support a truthful round-result reference."""


def store_round_result(
    client: Any,
    publication: Mapping[str, Any],
    doc: Mapping[str, Any],
    *,
    owner_id: str,
) -> str:
    """Upload and register a round result, returning its uploaded content URI.

    The recorded ``result_path`` is authoritative when present. Otherwise the
    supplied document is serialized deterministically. Registration must
    succeed before the URI is returned; no URI or job id is synthesized.
    """
    publication_id = publication["id"]
    name = f"team-run-result-{publication_id}.json"
    result_path = doc.get("result_path")
    content = (
        Path(str(result_path)).read_bytes()
        if result_path
        else json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True, default=str).encode(
            "utf-8"
        )
    )
    receipt = client.upload_file_bytes(
        name,
        content,
        content_type="application/json",
        purpose="publications",
    )
    uri = receipt.get("uri") or receipt.get("content_uri")
    if not isinstance(uri, str) or not uri:
        raise ResultStorageError(
            f"upload receipt carries no uri for team run result {publication_id!r}"
        )
    artifact = client.artifacts.register(
        "result",
        name,
        owner_id,
        uri,
        project_id=publication.get("project_id") or None,
        metadata={
            "publication_id": publication_id,
            "run_id": str(doc.get("run_id") or "").strip(),
            "kind": "team_run_result",
        },
    )
    artifact_id = artifact.get("id") or artifact.get("artifact_id")
    if not artifact_id:
        raise ResultStorageError(
            f"artifact registration for team run result {publication_id!r} is missing artifact id"
        )
    return uri


__all__ = ["ResultStorageError", "store_round_result"]
