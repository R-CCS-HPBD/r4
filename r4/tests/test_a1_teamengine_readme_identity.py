"""ADR-128 D-1: the Team Engine SPI is an R4 client extension for UMRS."""

from pathlib import Path

_README = Path(__file__).resolve().parents[2] / "packages/r4-teamengine-spi/README.md"


def test_teamengine_readme_names_umrs_platform() -> None:
    readme = _README.read_text(encoding="utf-8")
    normalized = " ".join(readme.split())

    assert "Team Engine SPI: an R4 client extension interface for the UMRS platform" in normalized
    assert "Team Engine SPI for the R4 platform" not in readme
    assert "ADR-020, `docs/adr/020-team-engine-spi.md`" in normalized
