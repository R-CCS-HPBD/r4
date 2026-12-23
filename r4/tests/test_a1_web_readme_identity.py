"""D-16/D-32: the web README identifies UMRS as the platform."""

from pathlib import Path

_README = Path(__file__).resolve().parents[2] / "packages/r4-web/README.md"


def test_web_readme_names_umrs_platform() -> None:
    readme = _README.read_text(encoding="utf-8")

    assert "Authenticated R4 web shell for the UMRS platform" in readme
    assert "web shell for the R4 platform" not in readme
