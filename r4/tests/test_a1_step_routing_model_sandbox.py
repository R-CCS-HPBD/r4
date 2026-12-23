"""ADR-128 D-1: affinity rationale keeps knowledge ownership with UMRS."""

from pathlib import Path

_STEP_ROUTING = Path(__file__).resolve().parents[2] / "docs/architecture/boundaries/STEP_ROUTING.md"


def test_affinity_does_not_assign_rag_indices_to_model_sandbox() -> None:
    document = " ".join(_STEP_ROUTING.read_text(encoding="utf-8").split())
    affinity = document.split("## Execution affinity", 1)[1].split("### Where it applies", 1)[0]

    assert "same mini-RiVault model sandbox" in affinity
    assert "mini-RiVault instance" not in affinity
    assert "RAG indices" not in affinity
    assert "KV-cache and any in-process endpoint state warm" in affinity
    assert "object pipeline and knowledge service belong to UMRS" in affinity
    assert "best-effort" in affinity
    assert "tiebreaker" in affinity
