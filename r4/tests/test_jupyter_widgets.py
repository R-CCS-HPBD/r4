"""Regression tests for Jupyter RAG widget client construction."""

from unittest.mock import MagicMock, patch

from r4.jupyter.widgets import RAGWidget


def test_rag_widget_uses_configured_gateway_by_default():
    with patch("r4.jupyter.widgets.R4Client") as client_class:
        RAGWidget()

    client_class.assert_called_once_with(gateway_url=None)


def test_rag_widget_preserves_explicit_gateway_url():
    with patch("r4.jupyter.widgets.R4Client") as client_class:
        RAGWidget(gateway_url="http://example.test")

    client_class.assert_called_once_with(gateway_url="http://example.test")


def test_rag_widget_preserves_injected_client():
    injected = MagicMock()

    with patch("r4.jupyter.widgets.R4Client") as client_class:
        widget = RAGWidget(client=injected)

    assert widget._client is injected
    client_class.assert_not_called()
