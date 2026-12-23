"""D-12/A1: mounted and local stdio MCP servers have distinct owners."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def test_architecture_appendix_splits_mcp_ownership() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    mini_rivault_row = next(
        line for line in appendix.splitlines() if line.startswith("| **mini-RiVault** |")
    )

    assert mini_rivault_row == "| **mini-RiVault** | Model execution, mounted MCP servers |"
    assert "Local stdio MCP servers belong to the R4 session add-on, not mini-RiVault." in appendix
