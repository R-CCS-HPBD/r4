"""ADR-128 D-1: Hatchling names mini-RiVault's model sandbox."""

from __future__ import annotations

from r4.integrations import hatchling
from r4.integrations.hatchling import HatchlingBridge


def test_hatchling_docstrings_name_the_model_sandbox() -> None:
    for docstring in (hatchling.__doc__, HatchlingBridge.__doc__):
        assert docstring is not None
        assert "mini-RiVault model sandbox" in docstring
        assert "platform's LLM" not in docstring
        assert "Mini-RiVault LLM" not in docstring
