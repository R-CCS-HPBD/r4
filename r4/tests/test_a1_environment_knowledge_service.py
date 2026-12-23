"""D-12/A1: registry documentation names the UMRS knowledge service."""

from pathlib import Path

_ENV_VARS = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-b-env-vars.md"


def test_registry_read_only_names_knowledge_service() -> None:
    rows = _ENV_VARS.read_text(encoding="utf-8").splitlines()
    row = next(line for line in rows if line.startswith("| `UMRS_REGISTRY_READ_ONLY` |"))

    assert "unset (`1` in the stand-alone UMRS knowledge service)" in row
    assert "standalone RAG service" not in row
