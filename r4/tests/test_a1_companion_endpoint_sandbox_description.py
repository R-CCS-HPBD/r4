"""ADR-128 D-1: the endpoint tool names mini-RiVault's model sandbox."""

from __future__ import annotations

from unittest.mock import MagicMock

from r4.companion.tools import get_builtin_tools


def test_endpoint_tool_names_the_model_sandbox() -> None:
    tools = get_builtin_tools(client=MagicMock())
    endpoint_tool = next(tool for tool in tools if tool["name"] == "endpoint_provision")

    assert "mini-RiVault model sandbox" in endpoint_tool["description"]
    assert "mini-RiVault instance" not in endpoint_tool["description"]
