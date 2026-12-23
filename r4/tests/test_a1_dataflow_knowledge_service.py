"""D-12/A1: RAG retrieval and generation have separate owners."""

from pathlib import Path

_DATAFLOW = Path(__file__).resolve().parents[2] / "docs" / "architecture" / "design" / "dataflow.md"


def _rag_diagram() -> str:
    document = _DATAFLOW.read_text(encoding="utf-8")
    assert "#### RAG query\n" in document
    rag_query = document.split("#### RAG query\n", 1)[1].split("\n### ", 1)[0]
    return rag_query.split("```mermaid\n", 1)[1].split("```", 1)[0]


def _model_retrieval_messages(messages: set[str]) -> set[str]:
    return {
        message
        for message in messages
        if "Retrieve relevant chunks" in message and (message.startswith("M") or "->>M:" in message)
    }


def test_rag_dataflow_separates_knowledge_and_model_execution() -> None:
    diagram = _rag_diagram()
    messages = {line.strip() for line in diagram.splitlines() if "->>" in line}

    participants = (
        "participant G as Gateway",
        "participant K as UMRS knowledge service",
        "participant M as mini-RiVault model sandbox",
    )
    assert all(participant in diagram for participant in participants)
    expected_messages = {
        "U->>G: POST /gw/rag/query",
        "G->>K: Forward query",
        "K->>K: Retrieve relevant chunks",
        "K->>M: Generate response",
    }
    assert expected_messages <= messages
    assert not _model_retrieval_messages(messages)
