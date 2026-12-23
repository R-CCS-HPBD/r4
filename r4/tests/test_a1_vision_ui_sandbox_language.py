"""ADR-128 D-1: vision UI names mini-RiVault's model sandbox."""

from __future__ import annotations

from r4 import vision_ui


def test_vision_ui_docstring_names_the_model_sandbox() -> None:
    docstring = vision_ui.__doc__

    assert docstring is not None
    assert "mini-RiVault model sandbox" in docstring
    assert "mini-RiVault endpoint" not in docstring
