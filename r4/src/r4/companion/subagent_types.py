"""Typed background sub-agents (ADR-127 D-2, slice S2).

A type is data: its name, system prompt, and the parent tools it may use.
Filtering preserves the parent's tool definitions and order; a type never
adds a tool the parent did not already have.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SubagentType:
    """The prompt and tool allow-list for one background sub-agent type."""

    name: str
    system_prompt: str
    tool_names: frozenset[str]


SUBAGENT_TYPES = {
    spec.name: spec
    for spec in (
        SubagentType(
            name="explore",
            system_prompt=(
                "You are an explore sub-agent. Read, search, and list files to investigate "
                "the task. Return concise findings with file paths; do not modify files."
            ),
            tool_names=frozenset({"file_read", "grep_search", "glob_search", "list_dir"}),
        ),
        SubagentType(
            name="review",
            system_prompt=(
                "You are a review sub-agent. Inspect the requested change and run read-only "
                "checks as needed. Return only blocking findings, each with a file and line; "
                "do not modify files."
            ),
            tool_names=frozenset(
                {"file_read", "grep_search", "glob_search", "list_dir", "shell_exec"}
            ),
        ),
    )
}
DEFAULT_SUBAGENT_TYPE = "explore"


def subagent_type(name: str) -> SubagentType | None:
    """Return a named type, or ``None`` when the name is unknown."""

    return SUBAGENT_TYPES.get(name)


def unknown_type_error(name: str) -> str:
    """Return a tool-level refusal that names every available type."""

    known = ", ".join(sorted(SUBAGENT_TYPES))
    return f"Unknown sub-agent type {name!r}. Known types: {known}."


def typed_tools(
    wire_tools: list[dict[str, Any]] | None, spec: SubagentType
) -> list[dict[str, Any]]:
    """Keep only parent tools allowed by ``spec`` (never synthesize tools)."""

    return [tool for tool in wire_tools or [] if tool.get("name") in spec.tool_names]
