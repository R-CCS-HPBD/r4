"""ADR-128 D-1: the API design assigns RAG to the UMRS knowledge service."""

from pathlib import Path

_API_DESIGN = Path(__file__).resolve().parents[2] / "docs/architecture/design/apis.md"
_RAG_ENDPOINTS = (
    "/gw/rag/retrieve",
    "/gw/rag/query",
    "/gw/rag/upload",
    "/gw/rag/upload-url",
)


def test_api_table_assigns_rag_to_umrs() -> None:
    table = _API_DESIGN.read_text(encoding="utf-8")
    rag_row = next(
        (line for line in table.splitlines() if line.startswith("| RAG |")),
        None,
    )

    assert rag_row is not None, "API table must have a dedicated RAG row"
    assert "UMRS knowledge service" in rag_row
    assert "mini-RiVault RAG service" not in rag_row
    for endpoint in _RAG_ENDPOINTS:
        assert endpoint in rag_row
