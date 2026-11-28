"""First-class MCP tools under the skill limit (tutorial dry run 2026-11-23).

``mcp.<server>.<tool>`` tools are registered for the user's installed MCP
servers, but no skill's allowed-tools lists them, so the skill limit refused
every one and agents went through the generic ``mcp_invoke`` (whose card
names no server). They now stay outside the skill limit; the permission
ladder still applies. A tool the limit does refuse names the skill limit as
the cause, not "the current mode".
"""

from __future__ import annotations

import pytest

import r4.companion.session as session_module

from .offline_session import first_request

# "fix" and "script" activate the code skill, which lists no MCP tool.
_CODING_TASK = "Fix the bug in my script."
_MCP_TOOL = "mcp.hatch-platform-tools.list_models"


@pytest.fixture(autouse=True)
def _interactive(monkeypatch):
    for name in ("R4_AUTONOMOUS", "R4_AGENT_PROFILE", "R4_COMPANION_PROMPT_HYGIENE"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def _with_mcp_tool(monkeypatch):
    real = session_module.get_builtin_tools

    def _tools(*args, **kwargs):
        tools = list(real(*args, **kwargs))
        tools.append(
            {
                "name": _MCP_TOOL,
                "description": "[first-class MCP] List models available on the platform",
                "parameters": {"type": "object", "properties": {}},
                "execute": lambda **_kw: "{}",
            }
        )
        return tools

    monkeypatch.setattr(session_module, "get_builtin_tools", _tools)


def _refusals(monkeypatch, tmp_path) -> tuple[list[str], dict]:
    _, names, session = first_request(monkeypatch, tmp_path, task=_CODING_TASK)
    assert "code" in {skill.name for skill in session.skills.list_active()}
    return names, session._turn_refusals


@pytest.mark.usefixtures("_with_mcp_tool")
def test_first_class_mcp_tools_are_not_refused_by_the_skill_limit(monkeypatch, tmp_path):
    names, refusals = _refusals(monkeypatch, tmp_path)
    assert _MCP_TOOL in names
    assert refusals, "the code skill still limits the other tools"
    assert _MCP_TOOL not in refusals


def test_the_skill_refusal_names_the_skill_limit_and_the_way_out(monkeypatch, tmp_path):
    _names, refusals = _refusals(monkeypatch, tmp_path)
    reason = next(iter(refusals.values()))
    assert "skill limit, not a permission" in reason
    assert "/skills on" in reason
