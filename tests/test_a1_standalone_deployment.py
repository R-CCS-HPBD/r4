"""ADR-128 A1 terminology checks for stand-alone deployment."""

import re
from pathlib import Path

MANUAL = (
    Path(__file__).resolve().parents[1] / "docs" / "user-manual" / "29-standalone-deployment.md"
)


def test_standalone_names_umrs_knowledge_service():
    """Name UMRS knowledge as the owner while retaining the operator alias."""
    manual = MANUAL.read_text(encoding="utf-8")
    component_list = manual.split("for one scientist:\n", 1)[1].split("\n\nIt is the same UMRS", 1)[
        0
    ]
    match = re.search(
        r"^- .*RAG service.*?(?=^- |\Z)",
        component_list,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, "the RAG component must remain a list bullet"

    entry = " ".join(match.group(0).split())
    assert entry.endswith(";")
    assert "UMRS knowledge service" in entry
    assert "indexing" in entry and "retrieval" in entry
    assert "umrs.api.rag_service" in entry
    assert "alias" in entry or "implementation" in entry
