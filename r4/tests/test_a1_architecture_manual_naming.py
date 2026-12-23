"""A1: the architecture diagram names UMRS as the workflow owner."""

from pathlib import Path

_APPENDIX = (
    Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "appendix-c-architecture.md"
)


def test_architecture_diagram_names_umrs_workflows() -> None:
    appendix = _APPENDIX.read_text(encoding="utf-8")
    architecture = appendix.split("## Platform Architecture\n", 1)[1].split(
        "\n## Component Responsibilities", 1
    )[0]
    diagram = architecture.split("```\n", 1)[1].split("```", 1)[0]

    assert "n8n" not in diagram.lower()
    assert "Client Layer" in diagram
    assert "Platform Gateway" in diagram
    assert "│   r4    │" in diagram

    umrs_start = diagram.index("│      UMRS       │")
    umrs_end = diagram.index("└─────────────────┘", umrs_start)
    umrs_box = diagram[umrs_start:umrs_end]
    assert "│ • Workflows" in umrs_box
    assert "│ • Durable Jobs" in umrs_box
