"""ADR-128 D-1: Teamup names mini-RiVault's model sandbox."""

from __future__ import annotations

import r4.teamup


def test_teamup_docstring_names_the_model_sandbox() -> None:
    assert r4.teamup.__doc__ is not None
    assert "mini-RiVault model sandbox" in r4.teamup.__doc__
    assert "Mini-RiVault LLM" not in r4.teamup.__doc__
