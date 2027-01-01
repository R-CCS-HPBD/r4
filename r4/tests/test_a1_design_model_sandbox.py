"""D-12/A1: the design scopes MCP execution and sandbox profiles."""

from pathlib import Path

_DESIGN = Path(__file__).resolve().parents[2] / "docs" / "R4-UMRS-DESIGN.md"


def _line_with_prefix(document: str, prefix: str) -> str:
    return next(line for line in document.splitlines() if line.startswith(prefix))


def _assert_component_scope(design: str) -> None:
    component_row = _line_with_prefix(design, "| mini-RiVault |")
    assert "model serving and MCP servers explicitly mounted into an endpoint" in component_row
    assert "model serving and MCP tools" not in component_row
    assert "local stdio MCP servers" in design
    assert "MCP servers for hardware run on trusted hosts and are reached through UMRS" in design


def _assert_profile_scope(design: str) -> None:
    suggestions = design.split("## Design suggestions", 1)[1]
    decision = _line_with_prefix(suggestions, "6. **")
    assert decision.startswith("6. **Execution-sandbox profiles.**")
    assert "Sandbox profiles for mini-RiVault" not in decision
    assert "**model-server** is the mini-RiVault profile" in decision
    assert "Workflow jobs use scheduler-managed job isolation" in decision
    assert "agent sessions belong to the optional R4 session add-on" in decision


def test_design_scopes_mcp_tools_and_profiles() -> None:
    design = _DESIGN.read_text(encoding="utf-8")
    _assert_component_scope(design)
    _assert_profile_scope(design)
    assert "not workflow jobs or agent sessions" in design


def test_target_amendment_scopes_mini_rivault_to_model_serving() -> None:
    design = _DESIGN.read_text(encoding="utf-8")
    amendment = design.split("> **Target amendment, 2026-12-17:**", 1)[1].split("\n\n", 1)[0]
    amendment_text = amendment.replace("\n> ", " ")
    assert "mini-RiVault is the model-serving sandbox." in amendment_text
    assert "mini-RiVault is the execution sandbox." not in amendment_text
