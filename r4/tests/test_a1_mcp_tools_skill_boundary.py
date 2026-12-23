"""D-12/A1: the MCP skill distinguishes local and mounted server ownership."""

from pathlib import Path

_SKILL = (
    Path(__file__).resolve().parents[1]
    / "src"
    / "r4"
    / "companion"
    / "builtin"
    / "mcp_tools"
    / "SKILL.md"
)


def test_mcp_tools_skill_names_current_owners() -> None:
    skill = _SKILL.read_text(encoding="utf-8")

    assert "Local custom servers belong to the R4 session add-on, not mini-RiVault." in skill
    assert "UMRS-mounted servers in the mini-RiVault model sandbox" in skill
    assert "Local companion tools follow the local tool sandbox's web access policy" in skill
    assert "(`none`, `allowlist`, or `public`)" in skill
    assert "inside mini-RiVault" not in skill
    assert "endpoint's egress allowlist" not in skill
