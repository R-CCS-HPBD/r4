"""ADR-128 D-1: the architecture diagram names the model sandbox."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def test_architecture_diagram_names_model_sandbox() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    architecture = appendix.split("## Platform Architecture\n", 1)[1].split(
        "\n## Component Boundaries", 1
    )[0]
    diagram = architecture.split("```\n", 1)[1].split("```", 1)[0]

    assert "mini-RiVault model sandbox (per endpoint)" in diagram
    assert "mini-RiVault (per endpoint)" not in diagram

    rag_query = appendix.split("### RAG Query\n", 1)[1].split("\n## ", 1)[0]
    assert (
        "User → r4 CLI → Gateway → UMRS knowledge service → pgvector → LLM → Response" in rag_query
    )
    assert "mini-RiVault RAG" not in rag_query
