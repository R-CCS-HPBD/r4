"""ADR-128 D-1: the pool module names mini-RiVault as the model sandbox."""

from __future__ import annotations


def test_pool_module_names_model_sandbox() -> None:
    from r4._cli import pool

    assert pool.__doc__ is not None
    normalized = " ".join(pool.__doc__.split())

    assert "endpoints running in the mini-RiVault model sandbox" in normalized
    assert "single-spec mini-RiVault endpoints" not in normalized
