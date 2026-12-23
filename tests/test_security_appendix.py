"""Keep the security appendix aligned with the actual sandbox boundaries.

Here, not under r4/tests: it reads only docs, and CI does not run the r4 suite on a
docs-only change (2026-12-19: task 2311 bounded the RAG wording, its
pull request skipped the r4 suite, and main went red).
"""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
_APPENDIX = _REPO_ROOT / "docs" / "user-manual" / "appendix-d-security.md"


def _invariants() -> str:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    assert "All RAG indexing and retrieval runs inside mini-RiVault containers." not in appendix
    assert "All MCP servers run inside mini-RiVault containers." not in appendix
    return appendix.split("## Security Invariants", 1)[1].split("## EgressGuard", 1)[0]


def test_rag_claims_match_placement() -> None:
    invariants = _invariants()
    assert (
        "Server-side RAG indexing and embedding run inside mini-RiVault containers."
        not in invariants
    )
    assert (
        "mini-RiVault is the model sandbox, not the blanket execution boundary for "
        "server-side RAG indexing or embedding."
    ) in invariants
    assert (
        "Retrieve-verb ranking—dense and lexical search, fusion, optional reranking, "
        "and the adaptive cut—runs in the UMRS retrieval core, not inside mini-RiVault."
    ) in invariants


def test_mcp_claims_match_placement() -> None:
    assert (
        "MCP servers mounted into mini-RiVault run inside its containers. Local agent "
        "processes and local stdio MCP servers run on the workstation, not inside "
        "mini-RiVault; local tools remain unconfined unless the announced opt-in local "
        "sandbox wrapper is enabled."
    ) in _invariants()
