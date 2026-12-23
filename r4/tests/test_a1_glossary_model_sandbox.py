"""ADR-128 D-1: the glossary assigns knowledge search to UMRS, not the sandbox."""

from __future__ import annotations

from pathlib import Path

_GLOSSARY = Path(__file__).resolve().parents[2] / "docs/user-manual/appendix-e-glossary.md"
_DESIGN_GLOSSARY = Path(__file__).resolve().parents[2] / "docs/architecture/design/glossary.md"


def _table_row(document: str, term: str) -> str:
    prefix = f"| **{term}** |"
    return next((line for line in document.splitlines() if line.startswith(prefix)), "")


def test_litellm_row_names_model_serving_sandbox() -> None:
    glossary = _DESIGN_GLOSSARY.read_text(encoding="utf-8")
    litellm = _table_row(glossary, "LiteLLM / vLLM / BentoML")

    assert "inside mini-RiVault, the model-serving sandbox" in litellm
    assert "compute mini-RiVault" not in litellm


def test_model_sandbox_does_not_own_rag() -> None:
    glossary = _GLOSSARY.read_text(encoding="utf-8")

    mini_rivault = _table_row(glossary, "mini-RiVault")
    assert "UMRS's model sandbox for model execution" in mini_rivault
    assert "model execution and MCP tools" in mini_rivault
    assert "RAG service" not in mini_rivault

    knowledge_service = _table_row(glossary, "Knowledge service")
    assert knowledge_service.startswith("| **Knowledge service** | UMRS-owned service")
    assert "turns documents into passages and knowledge graphs" in knowledge_service
    assert "provides search over them" in knowledge_service
