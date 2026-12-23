"""D-12/A1: gateway and backend wording assigns the platform role to UMRS."""

from pathlib import Path

from r4._cli import explain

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
