"""D-12/A1: onboarding distinguishes local MCP execution from the model sandbox."""

from pathlib import Path

_ONBOARDING = Path(__file__).resolve().parents[2] / "docs/user-manual/00-onboarding.md"


def test_onboarding_distinguishes_local_mcp_from_model_sandbox() -> None:
    document = _ONBOARDING.read_text(encoding="utf-8")
    overview = document.partition("\n---\n")[0]

    assert "Model execution and MCP tools run in UMRS's mini-RiVault model sandbox." not in document
    assert (
        "Model execution and MCP servers mounted into mini-RiVault run in UMRS's "
        "mini-RiVault model sandbox."
    ) in overview
    assert (
        "Local agent processes and local stdio MCP servers run on the workstation, "
        "not inside mini-RiVault."
    ) in overview
