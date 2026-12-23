"""ADR-128 C7: keep the full-R4 decision guide tied to the committed docs."""

from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_GUIDE = _ROOT / "docs" / "r4" / "when-you-need-full-r4.md"
_QUICKSTART = _ROOT / "docs" / "r4" / "quickstart.md"


def _read_markdown(path: Path) -> str:
    return " ".join(path.read_text(encoding="utf-8").split())


def test_full_r4_page_names_umrs_owned_capabilities() -> None:
    page = _read_markdown(_GUIDE)
    umrs_section = page.split("## Use UMRS without the full R4", 1)[1].split("## ", 1)[0]

    for capability in (
        "user management",
        "project quotas",
        "workflow scheduling",
        "pipeline result manifests",
    ):
        assert capability in umrs_section


def test_full_r4_page_explains_the_optional_session_addon() -> None:
    page = _read_markdown(_GUIDE)

    assert "research loop" in page
    assert "team-plan engine" in page
    assert "../adr/128-umrs-client-and-r4-separation.md#d-5-one-optional-loop-engine-c7" in page
    assert "session add-on has not yet been extracted" in page
    assert "stored runs remain readable" in page


def test_quickstart_links_to_the_full_r4_decision_guide() -> None:
    quickstart = _QUICKSTART.read_text(encoding="utf-8")

    assert "[When you need the full R4](when-you-need-full-r4.md)" in quickstart
