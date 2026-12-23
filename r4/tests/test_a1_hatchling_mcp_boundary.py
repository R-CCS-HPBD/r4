"""ADR-128 D-1: Hatchling distinguishes MCP execution boundaries."""

import ast
from pathlib import Path

_HATCHLING = Path(__file__).resolve().parents[1] / "src" / "r4" / "integrations" / "hatchling.py"


def test_hatchling_docstring_distinguishes_mcp_execution_boundaries() -> None:
    module = ast.parse(_HATCHLING.read_text(encoding="utf-8"))
    docstring = ast.get_docstring(module)

    assert docstring is not None
    assert "Hatchling-mounted MCP servers use the mini-RiVault model sandbox" in docstring
    assert "instead of local Ollama" in docstring
    assert "Local stdio MCP servers remain in the R4 session add-on" in docstring
    assert "All MCP servers connect to the mini-RiVault model sandbox" not in docstring
