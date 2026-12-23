"""A1: the main deck names the combined R4 + UMRS platform."""

from pathlib import Path

_MAIN_DECK = Path(__file__).resolve().parents[2] / "docs/slides/r4-umrs-main-deck.md"


def test_main_deck_names_the_combined_platform() -> None:
    deck = _MAIN_DECK.read_text(encoding="utf-8")

    assert "The same R4 + UMRS platform runs on different infrastructure" in deck
    assert "R4 + UMRS is built entirely on familiar, open interfaces" in deck
    assert "The same R4 platform runs on different infrastructure" not in deck
    assert "R4 is built entirely on familiar, open interfaces" not in deck
