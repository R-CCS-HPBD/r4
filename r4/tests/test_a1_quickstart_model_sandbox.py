"""ADR-128 D-1/A1: the quickstart names UMRS's model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_QUICKSTART = _REPO_ROOT / "docs/r4/quickstart.md"


def test_quickstart_install_boundary_names_model_sandbox() -> None:
    document = _QUICKSTART.read_text(encoding="utf-8")
    install_boundary = document.split("## 1. Install The Client\n", 1)[1].split("\n## 2.", 1)[0]

    assert (
        "Users do not install or run UMRS, Gateway, or mini-RiVault, the model "
        "sandbox provisioned by UMRS, when connecting to a shared deployment." in install_boundary
    )
    assert "UMRS, Gateway, or RiVault" not in install_boundary
