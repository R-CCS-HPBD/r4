"""ADR-128 D-1: the TUI README assigns platform ownership to UMRS."""

from pathlib import Path

_README = Path(__file__).resolve().parents[2] / "packages/r4-tui-v3/README.md"


def test_tui_readme_names_umrs_platform() -> None:
    readme = _README.read_text(encoding="utf-8")
    normalized = " ".join(readme.split())

    assert "An R4 terminal interface for the UMRS platform" in normalized
    assert "console for the R4 platform" not in normalized
