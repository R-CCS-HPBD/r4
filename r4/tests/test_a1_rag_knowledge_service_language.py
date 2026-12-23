"""ADR-128 D-1: RAG upload documentation names the UMRS knowledge service."""

from __future__ import annotations

from pathlib import Path

from r4.rag import RAGClient

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def test_rag_docstring_names_umrs_knowledge_service() -> None:
    docstring = RAGClient.upload.__doc__

    assert docstring is not None
    normalized_docstring = " ".join(docstring.split())

    assert "UMRS knowledge service" in normalized_docstring
    assert "mini-RiVault RAG service" not in normalized_docstring


def test_architecture_appendix_names_knowledge_service() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    rag_query = appendix.split("### RAG Query\n", 1)[1].split("\n## ", 1)[0]
    gateway_routes = appendix.split("## Gateway Routes\n", 1)[1].split("\n## ", 1)[0]

    assert "/gw/rag/*   → UMRS knowledge service" in gateway_routes
    assert "UMRS RAG service" not in gateway_routes
    assert (
        "User → r4 CLI → Gateway → UMRS knowledge service → pgvector → LLM → Response" in rag_query
    )
    assert "UMRS RAG execution" not in rag_query
