"""Regression tests for knowledge-service terminology in Jupyter widgets."""

from unittest.mock import patch

from r4.widgets import RAGWidget


def test_rag_widget_display_names_umrs_knowledge_service() -> None:
    widget = RAGWidget(collection="research-papers", top_k=7)

    with patch("r4.widgets.display") as mock_display:
        widget.display()

    mock_display.assert_called_once()
    html = mock_display.call_args[0][0].data
    assert "UMRS knowledge service" in html
    assert "<b>Collection:</b> research-papers" in html
    assert "<b>Top-K:</b> 7" in html
    assert 'rag.query("search terms")' in html
    assert 'rag.ask("question")' in html
