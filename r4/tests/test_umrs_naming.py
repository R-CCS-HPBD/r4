"""D-12/A1: user-facing wording assigns the platform role to UMRS."""

from pathlib import Path

from r4._cli import explain
from r4.ui_brand import brand_banner_text

_ROOT = Path(__file__).resolve().parents[2]
_SURFACES = {
    "r4/src/r4/_cli/explain.py": "UMRS gateway",
    "r4/src/r4/providers/litellm.py": "UMRS gateway",
    "r4/src/r4/tui/mcp_manager.py": "UMRS gateway",
    "r4/tests/test_hpc_gateway_e2e.py": "UMRS gateway",
    "packages/r4-tui-v3/PHASE0_LITERATURE_SURVEY.md": "UMRS backend",
}
_STALE_WORDING = ("r4 gateway", "r4 backend")


def test_gateway_help_names_umrs(capsys) -> None:
    """The CLI explanation and every named surface use UMRS terminology."""
    assert explain._explain("gateway.unreachable") == 0
    output = capsys.readouterr().out
    assert "The UMRS gateway is not responding." in output

    for relative_path, expected_wording in _SURFACES.items():
        text = (_ROOT / relative_path).read_text(encoding="utf-8")
        assert expected_wording in text, relative_path
        normalized_text = text.casefold()
        for stale_wording in _STALE_WORDING:
            assert stale_wording not in normalized_text, f"{relative_path}: {stale_wording}"


def test_remaining_client_surfaces_do_not_call_r4_the_platform() -> None:
    """The terminal wordmark and TUI guidance distinguish R4 from UMRS."""
    banner = brand_banner_text("tui")
    assert "R4 Console" in banner
    assert "R4 Platform" not in banner

    source_path = _ROOT / "packages/r4-tui-v3/src/stores/index.ts"
    source = source_path.read_text(encoding="utf-8")
    assert "Do not describe the UMRS platform unless the user asks." in source
    assert "Do not describe the R4 platform unless the user asks." not in source
