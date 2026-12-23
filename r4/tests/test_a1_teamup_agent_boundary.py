"""ADR-128 D-1/A1: Teamup agents run outside the model sandbox."""

from __future__ import annotations

import r4.teamup


def _docstring_lines() -> list[str]:
    docstring = r4.teamup.__doc__
    assert docstring is not None
    return docstring.splitlines()


def _assert_boundary_prose(lines: list[str]) -> None:
    normalized = " ".join(" ".join(lines).split())
    assert (
        "Teamup is an R4 multi-agent capability. The Teamup session and its PM, SE, "
        "PG and CD agents run outside the mini-RiVault model sandbox. Only model "
        "execution runs inside that sandbox; agent model calls cross the boundary "
        "to UMRS model endpoints."
    ) in normalized


def _box_end(lines: list[str], start: int) -> int:
    return next(
        index for index in range(start + 1, len(lines)) if lines[index].lstrip().startswith("└")
    )


def _architecture_boxes(lines: list[str]) -> tuple[str, str, str]:
    session_start = next(index for index, line in enumerate(lines) if line.startswith("    ┌"))
    session_end = _box_end(lines, session_start)
    sandbox_label = next(
        index
        for index, line in enumerate(lines)
        if "mini-RiVault model sandbox" in line and line.lstrip().startswith("│")
    )
    sandbox_start = sandbox_label - 1
    sandbox_end = _box_end(lines, sandbox_label)

    assert session_end < sandbox_start
    session = "\n".join(lines[session_start : session_end + 1])
    crossing = "\n".join(lines[session_end : sandbox_start + 1])
    sandbox = "\n".join(lines[sandbox_start : sandbox_end + 1])
    return session, crossing, sandbox


def test_teamup_agents_are_outside_the_model_sandbox() -> None:
    lines = _docstring_lines()
    _assert_boundary_prose(lines)
    session, crossing, sandbox = _architecture_boxes(lines)

    for role in ("PM", "SE", "PG", "CD"):
        assert f"│   {role}    │" in session
        assert f"│   {role}    │" not in sandbox

    assert "model calls" in crossing
    assert "▼" in crossing
    assert "UMRS model endpoints" in sandbox
    assert "model execution" in sandbox
