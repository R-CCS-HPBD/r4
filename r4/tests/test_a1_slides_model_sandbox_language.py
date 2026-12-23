"""ADR-128 D-1: slide decks name mini-RiVault's model sandbox."""

from __future__ import annotations

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_TECHNICAL_DECK = _REPO_ROOT / "docs/slides/r4-umrs-technical-deep-dive.md"
_MAIN_DECK = _REPO_ROOT / "docs/slides/r4-umrs-main-deck.md"


def test_slides_name_model_sandbox() -> None:
    technical_deck = _TECHNICAL_DECK.read_text(encoding="utf-8")
    main_deck = _MAIN_DECK.read_text(encoding="utf-8")

    assert "mini-RiVault = model sandbox" in technical_deck
    assert "mini-RiVault = isolated inference runtime" not in technical_deck
    assert "mini-RiVault is the model sandbox:" in main_deck
    assert "Mini-RiVault inference engine" not in main_deck
    assert "mini-RiVault is the isolated inference runtime:" not in main_deck
