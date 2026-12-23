"""Regression test for the SDK package's ADR-128 D-1 terminology."""

import r4


def test_package_docstring_distinguishes_umrs_and_mini_rivault() -> None:
    """UMRS remains the server while mini-RiVault is the model sandbox."""
    docstring = r4.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())

    assert "R4 is the optional agent client for UMRS." in normalized
    assert "UMRS is the server backbone." in normalized
    assert "mini-RiVault is the model sandbox." in normalized
    assert "UMRS is the model sandbox." not in normalized
