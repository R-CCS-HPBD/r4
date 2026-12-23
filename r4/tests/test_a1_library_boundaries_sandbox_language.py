"""ADR-128 D-1: library boundaries name the mini-RiVault model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_LIBRARY_BOUNDARIES = _REPO_ROOT / "docs/architecture/boundaries/LIBRARY_GROUP_STRUCTURE.md"


def test_library_boundaries_name_model_sandbox() -> None:
    document = _LIBRARY_BOUNDARIES.read_text(encoding="utf-8")
    api_edge_row = next(line for line in document.splitlines() if line.startswith("| API edge |"))

    assert "UMRS state machines or mini-RiVault model sandbox lifecycle" in api_edge_row
    assert "UMRS state machines or RiVault lifecycle" not in api_edge_row
