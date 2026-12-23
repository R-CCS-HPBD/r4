"""A1: the technical deck names the combined R4 + UMRS platform."""

from pathlib import Path

_GENERATOR = Path(__file__).resolve().parents[2] / "docs/slides/build_umrs_technical_deck.py"


def test_technical_deck_names_the_combined_platform() -> None:
    generator_source = _GENERATOR.read_text(encoding="utf-8")

    assert (
        'section_divider(s, "01", "Overview", "Where UMRS fits in the R4 + UMRS platform")'
        in generator_source
    )
    assert "Where UMRS fits in the R4 platform" not in generator_source
