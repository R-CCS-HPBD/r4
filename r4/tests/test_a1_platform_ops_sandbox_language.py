"""ADR-128 D-1: the platform operations skill names mini-RiVault's model sandbox."""

from __future__ import annotations

from r4.companion.skills import SkillRegistry


def test_platform_ops_description_names_model_sandbox() -> None:
    skill = SkillRegistry().get("platform_ops")

    assert skill is not None
    assert "inference endpoints in the mini-RiVault model sandbox" in skill.description
    assert "inference endpoints (mini-RiVault)" not in skill.description
