"""ADR-128 D-1: endpoint dispatch names mini-RiVault's model sandbox."""

from __future__ import annotations

from r4._cli.endpoint import cmd_endpoint


def test_endpoint_dispatch_docstring_names_model_sandbox() -> None:
    docstring = cmd_endpoint.__doc__

    assert docstring is not None
    assert "mini-RiVault model sandbox" in docstring
    assert "mini-RiVault management" not in docstring
