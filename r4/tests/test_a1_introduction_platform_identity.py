"""A1: the introduction names only current platform components."""

from pathlib import Path

_INTRODUCTION = Path(__file__).resolve().parents[2] / "docs/user-manual/01-introduction.md"


def test_introduction_names_only_current_components() -> None:
    introduction = _INTRODUCTION.read_text(encoding="utf-8")

    assert "| **RiVault** |" not in introduction
    assert "execution sandbox" not in introduction
    assert "mini-RiVault is the model sandbox." in introduction
    assert "| **mini-RiVault** | The model sandbox, not the whole platform |" in introduction
    assert "| **R4** | The optional client and its agents, not the UMRS server |" in introduction
    assert (
        "| **UMRS** | The server for data, orchestration, jobs, workflows, and models |"
        in introduction
    )
    assert "| **genai** | UMRS deployment artifact name |" in introduction
