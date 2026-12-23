"""The top-level SDK package description uses approved R4/UMRS terminology."""

import r4


def test_package_docstring_names_mini_rivault_model_sandbox() -> None:
    """The package docstring assigns the model sandbox to mini-RiVault."""
    docstring = r4.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())

    assert "mini-RiVault is the model sandbox." in normalized
    assert "UMRS is the model sandbox." not in normalized
