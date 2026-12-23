"""Keep project-membership guidance on the UMRS server admin CLI."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "05-projects-models.md"


def test_project_manual_uses_umrs_server_admin_command() -> None:
    manual = _MANUAL.read_text(encoding="utf-8")

    assert "umrs admin user add-to-project" not in manual
    assert manual.count("umrs-server admin user add-to-project") == 2
