"""Contract for the consolidated stand-alone offline model-staging runbook."""

from pathlib import Path

MANUAL = Path(__file__).resolve().parents[1] / "docs/user-manual/29-standalone-deployment.md"
SECTION_HEADING = "## Offline model staging before disconnecting"


def _offline_staging_section() -> str:
    text = MANUAL.read_text(encoding="utf-8")
    _, heading, remainder = text.partition(SECTION_HEADING)
    assert heading, "the stand-alone manual needs one offline model-staging section"
    return heading + remainder.split("\n## ", 1)[0]


def _assert_offline_runtime_distinction(section: str) -> None:
    # Staging is connected; the runtime loaders are deliberately offline.
    for phrase in (
        "network",
        "runtime",
        "offline",
        "HF_HUB_OFFLINE=1",
        "TRANSFORMERS_OFFLINE=1",
        "fresh air-gapped install",
    ):
        assert phrase.lower() in section.lower(), phrase


def _assert_existing_runtime_configuration(section: str) -> None:
    normalized = " ".join(section.split())
    for phrase in (
        "UMRS_RAG_RERANK_DEFAULT=on",
        "drops only the sidecar",
        "Docling and GLiNER run in `umrs`",
    ):
        assert phrase in normalized, phrase
    for phrase in (
        "UMRS_RAG_RERANKER=1",
        "rather than providing an offline Docling plane",
        "keep `STANDALONE_DOCMODELS=1`",
    ):
        assert phrase not in normalized, phrase


def test_offline_staging_runbook_covers_all_model_planes() -> None:
    section = _offline_staging_section()
    _assert_offline_runtime_distinction(section)
    _assert_existing_runtime_configuration(section)

    planes = (
        (
            "chat",
            "./standalone.sh model pull <model>",
            "STANDALONE_CHAT_MODEL",
            "/models/ollama",
        ),
        (
            "multilingual embeddings",
            "./standalone.sh embedder pull intfloat/multilingual-e5-base me5b",
            "UMRS_KNOWLEDGE_EMBED_MODEL",
            "/models/me5b",
        ),
        (
            "reranking",
            "./standalone.sh reranker pull",
            "UMRS_RAG_RERANKER_MODEL",
            "/models/ms-marco-MiniLM-L6-v2",
        ),
        (
            "Docling",
            "./standalone.sh docling pull docling",
            "UMRS_KNOWLEDGE_DOCLING_ARTIFACTS",
            "/models/docling",
        ),
        (
            "GLiNER",
            "./standalone.sh gliner pull urchade/gliner_medium-v2.1 gliner_medium-v2.1",
            "UMRS_KNOWLEDGE_GLINER_MODEL",
            "/models/gliner_medium-v2.1",
        ),
    )
    command_positions = []
    for plane, command, variable, path in planes:
        assert plane.lower() in section.lower(), plane
        assert command in section, command
        assert variable in section, variable
        assert path in section, path
        command_positions.append(section.index(command))

    assert command_positions == sorted(command_positions), "model planes must be ordered"
