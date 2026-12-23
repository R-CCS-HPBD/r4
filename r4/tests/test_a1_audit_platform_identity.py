"""D-12/A1: audit reconstruction assigns platform ownership to UMRS."""

from pathlib import Path

_AUDIT_GUIDE = (
    Path(__file__).resolve().parents[2]
    / "docs/admin/operations/AUDIT_AND_INCIDENT_RECONSTRUCTION.md"
)


def test_audit_names_umrs_as_platform() -> None:
    opening = _AUDIT_GUIDE.read_text(encoding="utf-8").split("\n---\n", 1)[0]
    normalized = " ".join(opening.split())

    assert "for the UMRS platform" in normalized
    assert "R4 is the client" in normalized
    assert "R4 platform" not in normalized
