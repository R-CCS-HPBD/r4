"""ADR-128 D-1: canonical documents keep model and knowledge ownership separate."""

from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_ARCHITECTURE = _ROOT / "ARCHITECTURE.md"
_DATAFLOW = _ROOT / "docs" / "architecture" / "design" / "dataflow.md"


def _workload_row(architecture: str, workload: str) -> str:
    prefix = f"| {workload} |"
    return next(line for line in architecture.splitlines() if line.startswith(prefix))


def _assert_model_and_workflow_scope(architecture: str) -> None:
    model_row = next(
        line for line in architecture.splitlines() if line.startswith("| mini-RiVault | The")
    )
    assert "The model-serving sandbox" in model_row
    assert "around every job, agent session and model server" not in model_row

    workflow_row = _workload_row(architecture, "Workflow job")
    assert "Scheduler-managed job isolation on Slurm / Kubernetes / Podman" in workflow_row
    assert "mini-RiVault" not in workflow_row


def _assert_knowledge_scope(architecture: str) -> None:
    knowledge_rows = [
        _workload_row(architecture, workload)
        for workload in ("Docling + GLiNER ingest", "Text embedding", "Other knowledge extraction")
    ]
    assert all("UMRS knowledge service" in row for row in knowledge_rows)
    other_extraction_row = _workload_row(architecture, "Other knowledge extraction")
    assert "no universal mini-RiVault target" in other_extraction_row
    assert "Universal mini-RiVault coverage remains a target" not in architecture


def _assert_embedding_scope(architecture: str) -> None:
    for workload in ("Docling + GLiNER ingest", "Text embedding"):
        row = _workload_row(architecture, workload)
        assert "mini-RiVault `embedding-job`" in row
        assert "model compute" in row
        assert "UMRS knowledge service owns" in row
        assert "store I/O" in row


def _assert_rag_dataflow(dataflow: str) -> None:
    rag_query = dataflow.split("#### RAG query\n", 1)[1].split("\n### ", 1)[0]
    normalized_rag_query = " ".join(rag_query.split())
    assert "participant K as UMRS knowledge service" in rag_query
    assert "participant M as mini-RiVault model sandbox" in rag_query
    assert "K->>K: Retrieve relevant chunks" in rag_query
    assert "K->>M: Generate response" in rag_query
    assert "RAG indexing and retrieval belong to the UMRS knowledge service" in rag_query
    assert (
        "only response generation is delegated to the mini-RiVault model sandbox."
        in normalized_rag_query
    )
    assert "proxies to the RAG service of the active mini-RiVault" not in rag_query
    assert "M->>M: Retrieve relevant chunks" not in rag_query


def test_canonical_docs_scope_model_sandbox() -> None:
    architecture = _ARCHITECTURE.read_text(encoding="utf-8")
    dataflow = _DATAFLOW.read_text(encoding="utf-8")

    _assert_model_and_workflow_scope(architecture)
    _assert_knowledge_scope(architecture)
    _assert_embedding_scope(architecture)
    _assert_rag_dataflow(dataflow)
