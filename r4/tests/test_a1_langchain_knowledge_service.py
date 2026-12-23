"""D-14/A1: LangChain retriever help names the UMRS knowledge service."""

from __future__ import annotations

from r4.integrations.langchain import R4Retriever


def test_retriever_docstring_names_umrs_knowledge_service() -> None:
    docstring = R4Retriever.__doc__

    assert docstring is not None
    normalized_docstring = " ".join(docstring.split())

    assert "LangChain-compatible retriever for the UMRS knowledge service." in normalized_docstring
    assert "R4 Platform RAG" not in normalized_docstring
    assert "Platform's semantic search" not in normalized_docstring
    assert "Platform semantic search" not in normalized_docstring
