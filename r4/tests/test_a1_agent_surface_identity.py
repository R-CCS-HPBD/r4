"""D-12/A1: agent surfaces distinguish the R4 agent from the UMRS platform."""

import inspect

import r4.agent
from r4.agent.core import PLANNER_SYSTEM_PROMPT, SciWorkflowAgent
from r4.agent.session import AgentSession


def test_agent_surfaces_name_umrs_platform() -> None:
    """Package documentation and every planner/assistant prompt name UMRS."""
    surfaces = (
        ("package documentation", r4.agent.__doc__ or ""),
        ("planner prompt", PLANNER_SYSTEM_PROMPT),
        ("core assistant prompt", inspect.getsource(SciWorkflowAgent.chat)),
        ("agentic assistant prompt", inspect.getsource(AgentSession._agentic_response)),
        (
            "conversational assistant prompt",
            inspect.getsource(AgentSession._conversational_response),
        ),
    )

    for surface, text in surfaces:
        assert "UMRS platform" in text, surface
        assert "R4 Platform" not in text, surface
