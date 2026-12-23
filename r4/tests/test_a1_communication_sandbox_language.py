"""ADR-128 D-1: inference discovery names mini-RiVault's model sandbox."""

from pathlib import Path

_COMMUNICATION_ARCHITECTURE = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "architecture"
    / "runtime"
    / "COMMUNICATION_ARCHITECTURE.md"
)


def test_inference_discovery_names_model_sandbox() -> None:
    document = _COMMUNICATION_ARCHITECTURE.read_text(encoding="utf-8")
    inference = document.split("### 4.1 LLM Inference (Chat / Completions)\n", 1)[1]
    inference = inference.split("\n### 4.2 RAG Operations", 1)[0]
    explanation = " ".join(inference.split("**Explanation:**\n\n", 1)[1].split())

    assert (
        "discovers the active endpoint in the mini-RiVault model sandbox through UMRS"
        in explanation
    )
    assert "model-sandbox node IP" in explanation
    assert "active mini-RiVault endpoint" not in explanation
    assert "mini-RiVault node IP" not in explanation
