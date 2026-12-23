"""ADR-128 D-1/A1: contributor onboarding names the combined platform."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CONTRIBUTOR_PATH = _REPO_ROOT / "docs/r4/contributor-path.md"


def test_contributor_path_names_the_combined_platform() -> None:
    document = _CONTRIBUTOR_PATH.read_text(encoding="utf-8")

    assert "# R4 + UMRS Platform — New Contributor Path" in document
    assert "understand, use, and extend the R4 + UMRS platform" in document
    assert "# R4 Platform — New Contributor Path" not in document
    assert "understand, use, and extend the R4 platform" not in document
