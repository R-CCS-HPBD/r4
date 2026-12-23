"""ADR-128 D-1: the R4 documentation landing page names the model sandbox."""

from __future__ import annotations

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_R4_INDEX = _REPO_ROOT / "docs/r4/index.md"


def test_r4_index_introduction_names_model_sandbox() -> None:
    document = _R4_INDEX.read_text(encoding="utf-8")
    introduction = document.split("# R4 Documentation\n\n", 1)[1]
    paragraph = " ".join(introduction.split("\n\n", 1)[0].split())

    assert "mini-RiVault is the model sandbox provisioned by UMRS" in paragraph
    assert "Gateway, UMRS, and RiVault" not in paragraph


def test_r4_index_names_model_sandbox() -> None:
    document = _R4_INDEX.read_text(encoding="utf-8")
    mental_model = document.split("## Platform Mental Model\n\n", 1)[1]
    paragraph = " ".join(mental_model.split("\n\n", 1)[0].split())

    assert "mini-RiVault is the model sandbox provisioned by UMRS" in paragraph
    assert "isolated inference runtime" not in paragraph
