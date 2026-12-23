"""ADR-128 D-1: the glossary distinguishes current platform components."""

from pathlib import Path

_GLOSSARY = Path(__file__).resolve().parents[2] / "docs/user-manual/appendix-e-glossary.md"


def _table_row(document: str, term: str) -> str:
    prefix = f"| **{term}** |"
    return next((line for line in document.splitlines() if line.startswith(prefix)), "")


def test_glossary_names_only_current_components() -> None:
    glossary = _GLOSSARY.read_text(encoding="utf-8")

    r4 = _table_row(glossary, "R4")
    assert all(
        (
            "client for UMRS" in r4,
            "not the UMRS server" in r4,
            "server" in _table_row(glossary, "UMRS"),
            _table_row(glossary, "GenAI") == "| **GenAI** | UMRS deployment name |",
        )
    )

    mini_rivault = _table_row(glossary, "mini-RiVault")
    assert all(
        (
            "model sandbox" in mini_rivault,
            "not a general execution sandbox" in mini_rivault,
            "model sandbox" in _table_row(glossary, "Mini-RiVault"),
        )
    )

    rivault = _table_row(glossary, "RiVault")
    assert all(("Legacy identifier" in rivault, "not the platform" in rivault))
    assert "Logical role/identity of the platform" not in glossary
    assert "Older spelling for the execution sandbox" not in glossary
