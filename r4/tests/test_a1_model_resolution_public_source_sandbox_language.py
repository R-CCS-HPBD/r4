"""ADR-128 D-1: public-source fallback names the model sandbox."""

from __future__ import annotations

from r4.companion.model_resolution import _provisioned_default_model


def test_public_source_docstring_names_model_sandbox() -> None:
    docstring = _provisioned_default_model.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())
    assert "A public source serves no endpoint in the mini-RiVault model sandbox" in normalized
    assert "A public source serves no mini-RiVault endpoint" not in normalized
