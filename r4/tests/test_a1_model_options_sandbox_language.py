"""ADR-128 D-1: model option docs locate endpoints in mini-RiVault's sandbox."""

from __future__ import annotations

from r4.tui import model_options


def test_model_options_docstring_names_the_model_sandbox() -> None:
    docstring = model_options.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())
    assert "models served by endpoints in the mini-RiVault model sandbox" in normalized
    assert "models served by mini-RiVault endpoints" not in normalized
