"""Regression tests for the Jupyter RAG collection control."""

from unittest.mock import MagicMock, patch

from r4.jupyter.widgets import RAGWidget


def test_collection_control_names_umrs_knowledge_service():
    injected = MagicMock()

    with patch("r4.jupyter.widgets.R4Client") as client_class:
        widget = RAGWidget(client=injected, collection="research-notes")

    assert widget._collection_input.description == ("UMRS knowledge service collection:")
    assert widget._collection_input.value == "research-notes"
    assert widget._collection_input.layout.width == "300px"
    assert widget._query_input.description == ""
    assert widget._topk_slider.description == "Results:"
    assert widget._search_button.description == "Search"
    assert widget._synthesize_checkbox.description == "Include LLM synthesis"
    assert widget._status.value == "Ready"
    injected.rag.query.assert_not_called()
    client_class.assert_not_called()
