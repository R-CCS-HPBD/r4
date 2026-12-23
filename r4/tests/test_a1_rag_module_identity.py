"""ADR-128 D-12/A1: RAG module documentation names the UMRS knowledge service."""

from __future__ import annotations

import r4.rag


def test_rag_module_names_umrs_knowledge_service() -> None:
    """The module presents R4 as the client of UMRS, not as the service."""
    docstring = r4.rag.__doc__

    assert docstring is not None
    assert "R4 client for the UMRS knowledge service" in docstring
    assert "R4 RAG Client" not in docstring
