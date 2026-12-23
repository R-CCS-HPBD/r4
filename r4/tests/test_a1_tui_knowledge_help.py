"""A1: console RAG help names the UMRS knowledge service."""

from types import SimpleNamespace

from r4.tui.commands import _render_rag_help


class _RecordingRenderer:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def info(self, text: str) -> None:
        self.lines.append(text)


def test_rag_help_names_umrs_knowledge_service() -> None:
    renderer = _RecordingRenderer()
    app = SimpleNamespace(renderer=renderer)

    _render_rag_help(app)

    assert renderer.lines == [
        "UMRS knowledge service commands (/rag):",
        "  /rag query <text>    — query documents",
        "  /rag upload <file|dir> [-r] — upload a document or a folder",
        "  /rag router [off|auto|on|default] — pre-retrieval for this session",
        "  /rag docs [project]  — list indexed documents",
        "  /rag docs delete <id> --yes — delete a document",
    ]
