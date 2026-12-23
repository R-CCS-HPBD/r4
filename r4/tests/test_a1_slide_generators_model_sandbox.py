"""ADR-128 D-1: slide generators name mini-RiVault's model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEMO_DAY_GENERATOR = _REPO_ROOT / "docs/slides/build_demo_day_deck.py"
_AIMON_GENERATOR = _REPO_ROOT / "docs/slides/build_aimon_overview.py"
_TECHNICAL_DECK_GENERATOR = _REPO_ROOT / "docs/slides/build_umrs_technical_deck.py"


def test_generators_name_model_sandbox() -> None:
    demo_day_source = _DEMO_DAY_GENERATOR.read_text(encoding="utf-8")
    aimon_source = _AIMON_GENERATOR.read_text(encoding="utf-8")

    assert "mini-RiVault: the model sandbox" in demo_day_source
    assert "mini-RiVault: the isolated inference runtime" not in demo_day_source
    assert "mini-RiVault   (model sandbox: vLLM + LiteLLM + MCP)" in aimon_source
    assert (
        "mini-RiVault   (per-job sandboxed runtime: vLLM + LiteLLM + RAG + MCP)" not in aimon_source
    )
    assert "isolated inference runtime" not in demo_day_source + aimon_source


def test_technical_deck_names_model_sandbox() -> None:
    technical_deck_source = _TECHNICAL_DECK_GENERATOR.read_text(encoding="utf-8")

    assert "mini-RiVault: The Model Sandbox" in technical_deck_source
    assert "mini-RiVault: The Isolated Inference Runtime" not in technical_deck_source


def test_technical_deck_separates_knowledge_service_from_model_sandbox() -> None:
    technical_deck_source = _TECHNICAL_DECK_GENERATOR.read_text(encoding="utf-8")
    architecture = technical_deck_source.split("# ── Slide: mini-RiVault Architecture ──", 1)[1]
    architecture = architecture.split("# ── Slide: Startup Sequence ──", 1)[0]
    components = architecture.split("components = [", 1)[1].split("]\nfor label", 1)[0]

    assert "RAG" not in components
    assert "pgvector" not in components
    assert "UMRS knowledge service (RAG + pgvector)" in architecture

    container = architecture.split("# Draw the container boundary", 1)[1].split(
        "# Internal components", 1
    )[0]
    external_service = architecture.split("# External UMRS knowledge service", 1)[1].split(
        "# Mount points", 1
    )[0]
    # The sandbox starts at x=1.0 and is 6.5 inches wide; the service starts at x=8.0.
    assert "Inches(6.5)" in container
    assert "Inches(8.0)" in external_service


def test_aimon_separates_knowledge_service_from_model_sandbox() -> None:
    aimon_source = _AIMON_GENERATOR.read_text(encoding="utf-8")

    assert "UMRS knowledge service: RAG, pgvector, portable .kb bundles" in aimon_source
    assert (
        "UMRS          (orchestration, durable jobs, model registry, context, knowledge service)"
        in aimon_source
    )
    mini_rivault_summary = next(
        line for line in aimon_source.splitlines() if "mini-RiVault   (model sandbox:" in line
    )
    assert "mini-RiVault   (model sandbox: vLLM + LiteLLM + MCP)" in mini_rivault_summary
    assert "RAG" not in mini_rivault_summary
    assert "vLLM + LiteLLM + RAG + MCP" not in aimon_source
