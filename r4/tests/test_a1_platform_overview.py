"""ADR-128 D-1: the platform overview assigns ownership correctly."""

from pathlib import Path

_OVERVIEW = Path(__file__).resolve().parents[2] / "docs/R4-UMRS-PLATFORM-OVERVIEW.md"


def test_overview_assigns_knowledge_service_to_umrs_and_agent_layer_to_r4() -> None:
    overview = _OVERVIEW.read_text(encoding="utf-8")
    normalized = " ".join(overview.split())

    assert "UMRS owns the knowledge service" in normalized
    assert "R4 is the optional agent and session layer" in normalized
    assert "R4 owns the knowledge service" not in normalized
    assert "R4 owns the knowledge spine" not in normalized
    assert "mini-RiVault" in overview
    assert "MiniRiVault" not in overview
