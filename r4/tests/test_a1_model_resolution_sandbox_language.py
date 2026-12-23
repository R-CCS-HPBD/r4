"""ADR-128 D-1: ready-model discovery names mini-RiVault's model sandbox."""

from __future__ import annotations

from r4.companion.model_resolution import list_ready_endpoint_models


def test_ready_model_docs_name_model_sandbox() -> None:
    docstring = list_ready_endpoint_models.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())
    assert "models served by active ready endpoints in the mini-RiVault model sandbox" in normalized
    assert "model names served by active (ready) mini-RiVault endpoints" not in normalized
