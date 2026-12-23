"""ADR-128 D-1: the manual assigns both pipeline capabilities to UMRS."""

from __future__ import annotations

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_INTRODUCTION = _REPO_ROOT / "docs/user-manual/01-introduction.md"
_GLOSSARY = _REPO_ROOT / "docs/user-manual/appendix-e-glossary.md"
_KNOWLEDGE_MANAGEMENT = _REPO_ROOT / "docs/user-manual/27-knowledge-management.md"
_BUILTIN_SKILLS = _REPO_ROOT / "r4/src/r4/companion/builtin"


def _table_row(document: str, term: str) -> str:
    prefix = f"| **{term}** |"
    return next((line for line in document.splitlines() if line.startswith(prefix)), "")


def test_introduction_and_glossary_name_pipeline_owners() -> None:
    introduction = _INTRODUCTION.read_text(encoding="utf-8")
    glossary = _GLOSSARY.read_text(encoding="utf-8")

    for term in ("Object pipeline", "Knowledge service"):
        for document_name, document in (
            ("introduction", introduction),
            ("glossary", glossary),
        ):
            row = _table_row(document, term)
            message = f"The {document_name} must name {term} as UMRS-owned"
            assert "UMRS-owned" in row, message

    for document in (introduction, glossary):
        assert "bucket" in _table_row(document, "Object pipeline")
        assert "documents" in _table_row(document, "Knowledge service")
    assert "Optional client" in _table_row(introduction, "R4")
    assert "optional client for UMRS" in _table_row(glossary, "R4")


def test_knowledge_management_names_umrs_pipeline_owners() -> None:
    chapter = " ".join(_KNOWLEDGE_MANAGEMENT.read_text(encoding="utf-8").split())

    assert "UMRS-owned Object pipeline processes bucket artifacts" in chapter
    assert "UMRS-owned Knowledge service turns project documents into derived knowledge" in chapter
    assert "R4 is the optional client/interface for UMRS" in chapter


def test_builtin_skill_descriptions_name_umrs_platform() -> None:
    for skill_name in ("autoresearch", "demo_prep"):
        path = _BUILTIN_SKILLS / skill_name / "SKILL.md"
        description = next(
            line
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.startswith("description:")
        )

        assert "UMRS platform" in description, path
        assert "R4 platform" not in description, path


def test_inference_skill_assigns_rag_indexing_to_umrs() -> None:
    path = _BUILTIN_SKILLS / "inference_env" / "SKILL.md"
    skill = " ".join(path.read_text(encoding="utf-8").split())

    assert (
        "The UMRS knowledge service owns retrieval, RAG indexing and embedding; "
        "mini-RiVault remains the model sandbox."
    ) in skill
    assert "RAG indexing and embedding run in mini-RiVault" not in skill
