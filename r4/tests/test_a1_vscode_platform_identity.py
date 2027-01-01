"""D-12/A1: VS Code labels and agent guidance name UMRS as the platform."""

from pathlib import Path

_SOURCE_ROOT = Path(__file__).resolve().parents[2] / "vscode-extension" / "src"


def _source(filename: str) -> str:
    return (_SOURCE_ROOT / filename).read_text(encoding="utf-8")


def test_model_picker_detail_names_umrs() -> None:
    source = _source("lm-provider.ts")

    assert 'return named ? `UMRS Platform (${sourceLabel})` : "UMRS Platform";' in source
    assert "R4 Platform" not in source


def test_platform_mcp_definition_names_umrs() -> None:
    source = _source("mcp-provider.ts")

    assert 'const PLATFORM_LABEL = "UMRS Platform";' in source
    assert "R4 Platform" not in source


def test_agent_prompt_names_umrs_and_its_services() -> None:
    source = _source("shared-constants.ts")

    assert "You are an R4 agent using the UMRS platform" in source
    assert "UMRS registry" in source
    assert "UMRS Gateway" in source
    assert "R4 Platform Agent" not in source
    assert "R4 Platform" not in source
