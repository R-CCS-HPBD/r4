"""ADR-128 D-1/A1: the user manual title names R4 and UMRS."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs/user-manual/README.md"


def test_manual_title_names_r4_and_umrs() -> None:
    manual = _MANUAL.read_text(encoding="utf-8")

    assert manual.splitlines()[0] == "# R4 + UMRS — User Manual"
    assert "# R4 Platform — User Manual" not in manual
