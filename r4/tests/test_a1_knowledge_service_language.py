"""ADR-128 D-1: RAG setup belongs to UMRS, not the model sandbox."""

from __future__ import annotations

from pathlib import Path

_KNOWLEDGE_MANAGEMENT = (
    Path(__file__).resolve().parents[2] / "docs/user-manual/27-knowledge-management.md"
)


def test_rag_setup_names_umrs_knowledge_service() -> None:
    chapter = _KNOWLEDGE_MANAGEMENT.read_text(encoding="utf-8")

    assert "  - rag: RAG search requires the UMRS knowledge service's RAG backend" in chapter
    assert "RAG search requires a deployed mini-RiVault instance" not in chapter
