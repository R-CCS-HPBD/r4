"""Regression tests for the client/UMRS separation in the architecture docs."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)
_DESIGN = Path(__file__).resolve().parents[2] / "docs" / "R4-UMRS-DESIGN.md"
_GAP_ANALYSIS = Path(__file__).resolve().parents[2] / "docs" / "R4-UMRS-GAP-ANALYSIS-2026-09-22.md"
_GLOSSARY = Path(__file__).resolve().parents[2] / "docs" / "architecture" / "design" / "glossary.md"


def test_architecture_upload_flow_is_direct() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    upload_flow = appendix.split("### File Upload\n", 1)[1].split("\n### RAG Query", 1)[0]

    assert "UMRS → r4 CLI: authorized object-scoped upload URL" in upload_flow
    assert "r4 CLI → S3: direct object upload" in upload_flow
    assert "no storage credentials" in upload_flow
    assert "vLLM" not in upload_flow
    assert "LiteLLM" not in upload_flow


def test_glossary_mini_rivault_is_the_model_sandbox_not_universal_isolation() -> None:
    glossary = _GLOSSARY.read_text(encoding="utf-8")
    entry = next(line for line in glossary.splitlines() if line.startswith("| **mini-RiVault** |"))

    assert "UMRS's model-serving sandbox" in entry
    assert "not a universal isolation boundary for jobs or agent sessions" in entry
    assert "runs every job, agent session and model server" not in entry
    assert "D-12" in entry
    assert "remains Partial" in entry


def test_security_intent_distinguishes_model_and_job_sandboxes() -> None:
    design = _DESIGN.read_text(encoding="utf-8")
    security_intent = design.split("The intent is that an institution's security team", 1)[1].split(
        "\n\n## End-to-end scenario", 1
    )[0]
    gap_analysis = _GAP_ANALYSIS.read_text(encoding="utf-8")
    d12_requirement = gap_analysis.split("| D-12 |", 1)[1].split("|", 1)[0]

    assert "sandbox type" not in security_intent
    assert "sandbox around every job, agent session and model server" not in d12_requirement
    isolation_contexts = (
        "scheduler-managed workflow-job isolation",
        "frontend-venue agent-session sandboxes",
        "mini-RiVault model-serving sandboxes",
    )
    assert all(text in security_intent for text in isolation_contexts)
    assert all(text in d12_requirement for text in isolation_contexts)
    assert "opt-in local tool sandbox" in security_intent
    assert "not a mini-RiVault or a sixth ADR-061 profile" in security_intent


def test_design_process_model_names_optional_session_add_on() -> None:
    design = _DESIGN.read_text(encoding="utf-8")
    process_model = design.split("**Process model.**", 1)[1].split(
        "\n\n**Why self-deployed models.**", 1
    )[0]
    isolation_row = next(
        line for line in design.splitlines() if line.startswith("| Execution isolation |")
    )

    assert all(
        text in process_model
        for text in (
            "optional R4 session add-on",
            "owns agent sessions",
            "mini-RiVault is the model-serving sandbox",
            "workflow isolation is independent of agent-session ownership",
        )
    )
    assert "agent session it starts a mini-RiVault" not in process_model
    assert "sandbox per model server" in isolation_row
    assert "Workflow jobs:" in isolation_row
    assert "session" not in isolation_row
