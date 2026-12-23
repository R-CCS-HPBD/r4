"""D-12/A1: the manual limits mini-RiVault MCP ownership to mounted servers."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_ENDPOINTS = _REPO_ROOT / "docs/user-manual/06-endpoints.md"
_GLOSSARY = _REPO_ROOT / "docs/user-manual/appendix-e-glossary.md"


def _assert_mcp_boundary(document: str) -> None:
    assert "MCP servers explicitly mounted into an endpoint" in document
    assert "Local stdio MCP servers belong to the R4 session add-on" in document
    assert "hardware MCP servers run on trusted hosts and are reached through UMRS" in document
    assert "Workflow jobs and agent sessions have their own sandboxes" in document


def test_model_sandbox_does_not_claim_all_mcp() -> None:
    endpoints = _ENDPOINTS.read_text(encoding="utf-8")
    glossary = _GLOSSARY.read_text(encoding="utf-8")
    mini_rivault = next(
        line for line in glossary.splitlines() if line.startswith("| **mini-RiVault** |")
    )

    _assert_mcp_boundary(endpoints)
    _assert_mcp_boundary(mini_rivault)
    assert "mini-RiVault model-serving sandbox" in endpoints
    assert "model-serving sandbox" in mini_rivault
    assert "model-execution and MCP environment" not in endpoints
    assert "model execution and MCP tools, not a general execution sandbox" not in mini_rivault
