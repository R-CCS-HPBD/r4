"""ADR-128 D-1: RAG queries execute in UMRS's knowledge service."""

from pathlib import Path

_COMMUNICATION_ARCHITECTURE = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "architecture"
    / "runtime"
    / "COMMUNICATION_ARCHITECTURE.md"
)


def test_rag_query_is_umrs_knowledge_service() -> None:
    document = _COMMUNICATION_ARCHITECTURE.read_text(encoding="utf-8")
    rag_query = document.split("#### 4.2.1 RAG Query (Semantic Search + LLM Answer)\n", 1)[1]
    rag_query = rag_query.split("\n#### 4.2.2 RAG Indexing", 1)[0]
    explanation = " ".join(rag_query.split("**Explanation:**\n\n", 1)[1].split())

    assert "POST /gw/rag/query" in rag_query
    assert "UMRS knowledge service retrieves relevant chunks" in explanation
    assert "composes the answer" in explanation
    assert "model inference remains in the mini-RiVault model sandbox" in explanation
    assert "RAG runs inside the mini-RiVault container" not in explanation
