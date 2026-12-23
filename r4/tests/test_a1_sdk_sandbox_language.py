"""ADR-128 D-1: Client endpoint docstrings name mini-RiVault's model sandbox."""

from __future__ import annotations

from r4.client import Client

_ENDPOINT_METHOD_NAMES = (
    "provision_endpoint",
    "stop_endpoint",
    "list_endpoints",
    "get_endpoint_status",
    "get_endpoint_logs",
)


def test_client_endpoint_docstrings_name_model_sandbox() -> None:
    for method_name in _ENDPOINT_METHOD_NAMES:
        docstring = getattr(Client, method_name).__doc__

        assert docstring is not None, method_name
        assert "mini-RiVault model sandbox" in docstring, method_name
        assert "mini-rivault" not in docstring, method_name
