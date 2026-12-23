"""Keep the shared UMRS Python client boundary explicit in the manual."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "when-you-need-r4.md"


def test_umrs_alone_section_documents_shared_python_client() -> None:
    manual = _MANUAL.read_text(encoding="utf-8")
    umrs_alone = manual.split("### UMRS alone", 1)[1].split("### Full R4", 1)[0]
    umrs_alone = " ".join(umrs_alone.split())

    assert "`umrs` CLI" in umrs_alone
    assert "shared Python client" in umrs_alone
    assert "programmatic model, data, and workflow operations" in umrs_alone
    assert "without installing R4" in umrs_alone
    assert "R4 is the optional agent layer" in umrs_alone
