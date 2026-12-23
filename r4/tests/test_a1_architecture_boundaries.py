"""A1: the architecture appendix assigns RAG execution to UMRS."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def test_architecture_appendix_assigns_rag_execution_to_umrs() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    lines = appendix.splitlines()
    umrs_row = next(line for line in lines if line.startswith("| **UMRS** |"))
    mini_rivault_row = next(line for line in lines if line.startswith("| **mini-RiVault** |"))

    assert "RAG execution" in umrs_row
    assert mini_rivault_row == "| **mini-RiVault** | Model execution, mounted MCP servers |"

    rag_query = appendix.split("### RAG Query\n", 1)[1].split("\n## ", 1)[0]
    assert (
        "User → r4 CLI → Gateway → UMRS knowledge service → pgvector → LLM → Response" in rag_query
    )
    assert "mini-RiVault RAG" not in rag_query
