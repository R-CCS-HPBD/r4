"""The artifact metadata contract consumed by the Publications web view."""

from __future__ import annotations

from typing import Any

import pytest

from r4.research_loop.publish import store_publication_record


class _FakeArtifacts:
    def __init__(self) -> None:
        self.registration: dict[str, Any] | None = None

    def register(
        self,
        artifact_type: str,
        name: str,
        owner_id: str,
        uri: str,
        **kwargs: Any,
    ) -> dict[str, str]:
        self.registration = {
            "artifact_type": artifact_type,
            "name": name,
            "owner_id": owner_id,
            "uri": uri,
            **kwargs,
        }
        return {
            "id": "artifact-publication-1",
            "uri": "s3://bucket/publications/pub-round-1.json",
        }


class _FakeClient:
    def __init__(self) -> None:
        self.artifacts = _FakeArtifacts()

    def upload_file_bytes(self, filename: str, content: bytes, **kwargs: Any) -> dict[str, str]:
        return {"uri": "s3://bucket/publications/pub-round-1.json"}


def test_store_publication_record_registers_display_metadata() -> None:
    client = _FakeClient()
    publication = {
        "id": "pub-round-1",
        "project_id": "project-1",
        "title": "A stored research round",
        "content_uri": "s3://bucket/publications/pub-round-1.md",
        "claims": [
            {"id": "claim-1", "evidence": [{"id": "evidence-1"}, {"id": "evidence-2"}]},
            {"id": "claim-2", "evidence": [{"id": "evidence-3"}]},
        ],
    }

    receipt = store_publication_record(client, publication, owner_id="owner-1")

    assert receipt == {
        "artifact_id": "artifact-publication-1",
        "content_uri": "s3://bucket/publications/pub-round-1.json",
    }
    assert client.artifacts.registration is not None
    registration = client.artifacts.registration
    assert registration["artifact_type"] == "result"
    assert registration["name"] == "publication record pub-round-1"
    assert registration["metadata"] == {
        "publication_id": "pub-round-1",
        "kind": "record",
        "title": "A stored research round",
        "content_uri": "s3://bucket/publications/pub-round-1.md",
        "claims": 2,
        "evidence": 3,
    }
    assert registration["uri"] == "s3://bucket/publications/pub-round-1.json"


def test_store_publication_record_requires_registration_content_uri() -> None:
    client = _FakeClient()
    client.artifacts.register = lambda *args, **kwargs: {"id": "artifact-publication-1"}
    publication = {
        "id": "pub-round-1",
        "title": "A stored research round",
        "content_uri": "s3://bucket/publications/pub-round-1.md",
    }

    with pytest.raises(ValueError, match="missing content uri"):
        store_publication_record(client, publication, owner_id="owner-1")
