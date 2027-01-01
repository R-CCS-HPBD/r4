"""Typed sub-agents (ADR-127 D-2, slices S2 and S3).

A type is data: its name, system prompt, the parent tools it may use, and the
model role it runs on.
Filtering preserves the parent's tool definitions and order; a type never
adds a tool the parent's turn was not allowed to use. A tool that family
selection only left out of the parent's own requests is still handed on.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SubagentType:
    """The prompt, tool allow-list and model role of one sub-agent type."""

    name: str
    system_prompt: str
    tool_names: frozenset[str]
    #: ``fast``: the platform's live fast role. ``review``: ``R4_REVIEW_MODEL``,
    #: else the session's own model. A client-side role: no front advertises it.
    model_role: str = "fast"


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
                "checks as needed. Return only blocking findings, each with a file and line where "
                "one exists; for a check that does not run, name the command and what it said. "
                "Do not modify files."
            ),
            tool_names=frozenset(
                {"file_read", "grep_search", "glob_search", "list_dir", "shell_exec"}
            ),
            model_role="review",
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
    parent_tools: list[dict[str, Any]] | None, spec: SubagentType
) -> list[dict[str, Any]]:
    """Keep only parent tools allowed by ``spec`` (never synthesize tools)."""

    return [tool for tool in parent_tools or [] if tool.get("name") in spec.tool_names]
