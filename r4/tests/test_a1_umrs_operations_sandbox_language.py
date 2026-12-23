"""ADR-128 D-1: the UMRS operations API names the model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_OPERATIONS_MANUAL = _REPO_ROOT / "docs/user-manual/21-umrs-operations.md"


def test_endpoint_table_names_model_sandbox() -> None:
    document = _OPERATIONS_MANUAL.read_text(encoding="utf-8")
    provision_row = next(
        line for line in document.splitlines() if line.startswith("| `/umrs/endpoints/provision` |")
    )

    assert "Provision an endpoint in the mini-RiVault model sandbox" in provision_row
    assert "Provision mini-RiVault endpoint" not in document
