"""ADR-128 D-1: the manual identifies GenAI as a UMRS deployment name."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_INTRODUCTION = _REPO_ROOT / "docs/user-manual/01-introduction.md"
_GLOSSARY = _REPO_ROOT / "docs/user-manual/appendix-e-glossary.md"


def test_genai_is_an_umrs_deployment_name() -> None:
    introduction = _INTRODUCTION.read_text(encoding="utf-8")
    glossary = _GLOSSARY.read_text(encoding="utf-8")

    assert "| **genai** | UMRS deployment artifact name |" in introduction
    assert "| **GenAI** | UMRS deployment name |" in glossary
    assert "Deployment artifact name (same project as RiVault)" not in introduction
    assert "Deployment name for the platform (same project as RiVault)" not in glossary
