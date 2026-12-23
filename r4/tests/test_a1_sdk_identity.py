"""Tests for the SDK package identity (ADR-128 A1)."""

import r4


def test_sdk_docstring_separates_r4_and_umrs() -> None:
    """The package description keeps the client, server, and sandbox distinct."""
    docstring = r4.__doc__

    assert docstring is not None
    assert "R4 is the optional agent client for UMRS." in docstring
    assert "UMRS is the server backbone." in docstring
    assert "mini-RiVault is the model sandbox." in docstring
    assert "RiVault R4 Platform" not in docstring
