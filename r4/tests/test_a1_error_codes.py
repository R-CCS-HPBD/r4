"""Regression tests for stable CLI error contracts during terminology cleanup."""

from __future__ import annotations

from r4._cli.error_codes import RAG_UNAVAILABLE


def test_rag_unavailable_names_umrs_knowledge_service() -> None:
    assert RAG_UNAVAILABLE.message == "UMRS knowledge service is not available"
    assert RAG_UNAVAILABLE.error_id == "rag.unavailable"
    assert RAG_UNAVAILABLE.code == 13
    assert RAG_UNAVAILABLE.numeric == 1200
    assert RAG_UNAVAILABLE.retryable is True
