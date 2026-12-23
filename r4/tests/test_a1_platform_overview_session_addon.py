"""ADR-128 D-1: the platform overview names the optional session add-on."""

from pathlib import Path

_OVERVIEW = Path(__file__).resolve().parents[2] / "docs/R4-UMRS-PLATFORM-OVERVIEW.md"


def test_overview_names_r4_session_addon_and_model_sandbox() -> None:
    overview = _OVERVIEW.read_text(encoding="utf-8")
    opening = overview.split("## 1. What it is, in one paragraph", 1)[1].split("\n## 2.", 1)[0]
    normalized = " ".join(opening.split())

    assert "**R4** is an optional agent client" in normalized
    assert "optional R4 session add-on" in normalized
    assert "mini-RiVault model sandbox" in normalized
    assert "has not yet been extracted" in normalized
