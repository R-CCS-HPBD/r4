"""ADR-128 D-1: current administration guides name UMRS as the platform."""

from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_GUIDES = (
    "docs/admin/security/SYSTEM_AUTHORITY_TRUST_MODEL.md",
    "docs/admin/security/EGRESS_INFRASTRUCTURE.md",
    "docs/admin/operations/SECRET_LIFECYCLE.md",
    "docs/admin/operations/OPERATOR_RUNBOOK.md",
    "docs/admin/operations/DISASTER_RECOVERY.md",
)


def test_admin_docs_name_umrs_as_platform() -> None:
    documents = {guide: (_ROOT / guide).read_text(encoding="utf-8") for guide in _GUIDES}

    for guide, document in documents.items():
        assert "UMRS platform" in document, guide
        assert "R4 platform" not in document, guide
