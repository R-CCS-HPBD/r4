"""Keep the research-loop add-on boundary explicit in the user manual."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "26-autonomous-research.md"


def test_research_loop_names_optional_session_addon() -> None:
    manual = _MANUAL.read_text(encoding="utf-8")
    manual = " ".join(manual.replace("\n> ", " ").split())

    assert "R4 session add-on" in manual
    assert "`umrs-r4`" in manual
    assert "../adr/128-umrs-client-and-r4-separation.md#d-5-one-optional-loop-engine-c7" in manual
    assert "approved destination for the existing loop engine" in manual
    assert "The engine has not yet migrated" in manual
    assert "the existing UMRS loop engine remains the only engine" in manual
