"""D-12/A1: endpoint mounts belong to UMRS, not mini-RiVault provisioning."""

from r4.client import Client


def test_provision_docstring_assigns_mounts_to_umrs() -> None:
    docstring = Client.provision_endpoint.__doc__

    assert docstring is not None
    normalized = " ".join(docstring.split())
    assert "Provision an endpoint in the mini-RiVault model sandbox." in normalized
    assert "The UMRS knowledge service handles user/project MCP and RAG mounts." in normalized
    assert "MCP filesystem mounts and RAG retrieval are distinct operations." in normalized
    assert "mini-RiVault provisioning can enable" not in normalized
