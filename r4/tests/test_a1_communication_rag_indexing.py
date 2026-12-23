"""D-12/A1: RAG indexing belongs to UMRS, not the model sandbox."""

from pathlib import Path

_COMMUNICATION_ARCHITECTURE = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "architecture"
    / "runtime"
    / "COMMUNICATION_ARCHITECTURE.md"
)


def test_rag_indexing_is_owned_by_umrs_knowledge_service() -> None:
    document = _COMMUNICATION_ARCHITECTURE.read_text(encoding="utf-8")
    indexing = document.split("#### 4.2.2 RAG Indexing\n", 1)[1]
    indexing = indexing.split("\n#### 4.2.3 RAG Document Management", 1)[0]
    explanation = " ".join(indexing.split("**Explanation:**\n\n", 1)[1].split())

    assert "UMRS knowledge service owns indexing and embedding" in explanation
    assert "runs the embedding pipeline" in explanation
    assert "mini-RiVault model-serving sandbox remains limited to model inference" in explanation
    assert "embedding worker inside mini-RiVault" not in explanation
