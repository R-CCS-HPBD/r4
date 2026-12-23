"""Regression tests for UMRS attribution in agent tool schemas."""

from __future__ import annotations

import pytest

from r4.agent.session import AgentSession


def test_health_fallback_attributes_health_to_umrs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = AgentSession.__new__(AgentSession)
    monkeypatch.setattr(session, "_mcp_tool_schemas", lambda: [])
    monkeypatch.setattr(session, "_editor_tool_schemas", lambda: [])
    monkeypatch.setattr(session, "_provider_supports_tools", lambda: True)

    schemas = session._build_tool_schemas()

    assert schemas is not None
    health = next(schema for schema in schemas if schema["function"]["name"] == "health")
    description = health["function"]["description"]
    assert "UMRS" in description
    assert "R4 platform" not in description
