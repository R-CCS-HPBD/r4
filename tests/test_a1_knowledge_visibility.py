"""D-12/A1: endpoint knowledge belongs to the UMRS knowledge service."""

from pathlib import Path

_MANUAL = (
    Path(__file__).resolve().parents[1]
    / "docs"
    / "user-manual"
    / "28-knowledge-catalogue-visibility.md"
)


def _endpoint_corpus_row() -> str:
    rows = [
        line
        for line in _MANUAL.read_text(encoding="utf-8").splitlines()
        if line.startswith("| 6 | Endpoint corpus |")
    ]
    assert len(rows) == 1
    return rows[0]


def test_endpoint_corpus_belongs_to_umrs_knowledge_service() -> None:
    row = _endpoint_corpus_row()

    assert "UMRS knowledge service" in row
    assert "endpoint-scoped indexing and vectors" in row
    assert "mini-RiVault" not in row
    assert "rag_service" not in row
    assert "endpoint-scoped index, project/user lifetime" in row
    assert "per-endpoint, **read-only while dual-corpus dwell is live**" in row
