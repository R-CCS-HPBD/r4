"""D-12/A1: the main deck and Kubernetes manual name the full platform."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_MAIN_DECK = _REPO_ROOT / "docs/slides/r4-umrs-main-deck.md"
_KUBERNETES_MANUAL = _REPO_ROOT / "docs/user-manual/19-k8s-deployment.md"


def test_remaining_current_docs_name_umrs() -> None:
    deck = _MAIN_DECK.read_text(encoding="utf-8")
    opening = deck.split("\n---\n", 1)[0]
    definition = deck.split("# What Is R4?\n\n", 1)[1].split("\n\n---", 1)[0]
    kubernetes_manual = _KUBERNETES_MANUAL.read_text(encoding="utf-8")

    assert "UMRS is the server platform" in opening
    assert "R4 is its optional client" in opening
    assert "R4 is the optional client for **UMRS**, the open server platform" in definition
    assert "full-stack R4 + UMRS deployment recipe" in kubernetes_manual

    assert "R4 turns your GPU clusters into" not in deck
    assert "R4 is an open platform" not in deck
    assert "full-stack R4 deployment" not in kubernetes_manual
