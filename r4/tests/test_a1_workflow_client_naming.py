"""ADR-128 D-37: WorkflowClient documentation names UMRS workflows."""

from __future__ import annotations

from r4 import workflows


def test_workflow_client_docstring_names_umrs() -> None:
    """Public workflow documentation uses platform names, not implementation names."""
    for docstring in (workflows.__doc__, workflows.WorkflowClient.__doc__):
        assert docstring is not None
        assert "UMRS workflow management" in docstring
        assert "n8n" not in docstring.lower()
