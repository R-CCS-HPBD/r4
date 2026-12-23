"""ADR-128 D-1: client endpoint documentation names the model sandbox."""

import inspect

from r4.client import Client


def test_client_docstrings_name_model_sandbox() -> None:
    client_source = inspect.getsource(Client)
    provision_docstring = Client.provision_endpoint.__doc__

    assert "# Endpoint Management (mini-RiVault model sandbox)" in client_source
    assert "# Endpoint Management (Multi-tenant mini-RiVault)" not in client_source
    assert provision_docstring is not None
    assert "Provision an endpoint in the mini-RiVault model sandbox." in provision_docstring
