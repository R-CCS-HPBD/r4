"""W3 (2026-10-05): whole-word skill keywords and platform-gated default skills."""

from __future__ import annotations

from pathlib import Path

import pytest

from r4.companion.skills import Skill, SkillRegistry

_TUTORIAL_SKILLS = Path(__file__).resolve().parents[1].parent / "docs/tutorial/data/skills"


def _skill(*keywords: str) -> Skill:
    return Skill(name="s", description="d", system_prompt="", keywords=list(keywords))


def _tutorial_registry() -> SkillRegistry:
    """Builtin skills plus the tutorial's project skill residual-report."""
    registry = SkillRegistry()
    registry.load_user_skills(_TUTORIAL_SKILLS)
    return registry


def _triggers(text: str) -> dict[str, str]:
    activated = _tutorial_registry().auto_activate(text)
    return {str(name): getattr(name, "trigger", "") for name in activated}


class TestGenericKeywords:
    """Tutorial final check 2026-11-23 (qwen2.5:7b, 32k window): everyday words
    switched on unrelated skills, each adding 3-5 tool schemas."""

    @pytest.mark.parametrize(
        "text",
        [
            "Which models are available on the platform?",
            "check the reference solution",
            "What is the reference for this result?",
            "Is it ready?",
            "Explain the project layout.",
            "Which model should I pick for this task?",
            "With python_exec, label the farthest station.",
        ],
    )
    def test_everyday_prompts_switch_on_no_skill(self, text: str) -> None:
        assert _triggers(text) == {}

    def test_residual_still_switches_on_the_tutorial_skill(self) -> None:
        triggers = _triggers("Write the residual report for the Kii Channel event.")
        assert triggers == {"residual-report": 'keyword "residual"'}

    def test_a_specific_keyword_still_activates_alone(self) -> None:
        assert _triggers("Submit it with sbatch.") == {"hpc": 'keyword "sbatch"'}
        assert "model_management" in _triggers("stage a huggingface model")

    def test_two_generic_words_activate_and_the_trigger_names_both(self) -> None:
        triggers = _triggers("list models in the registry")
        assert triggers["model_management"] == 'keywords "model" + "registry"'

    def test_a_specific_keyword_still_counts_inside_a_file_name(self) -> None:
        """Review 2026-11-23: the underscore rule must not hide an author's
        keyword in ``residual_report.py`` or a builtin one in ``slurm_job.sh``."""
        assert _triggers("run residual_report.py") == {"residual-report": 'keyword "residual"'}
        assert _triggers("Is my slurm_job.sh ok?") == {"hpc": 'keyword "slurm"'}

    def test_underscore_joins_generic_words_and_core_tool_names(self) -> None:
        registry = SkillRegistry()
        registry.register(_skill("pick", "python"))
        assert registry.auto_activate("open fetch_isc_picks.py with python_exec") == []

    def test_an_authors_generic_keyword_needs_a_partner(self) -> None:
        registry = SkillRegistry()
        registry.register(_skill("pick", "travel time"))
        assert registry.auto_activate("pick one") == []
        assert registry.auto_activate("the travel time of each pick") == ["s"]


class TestWholeWordKeywords:
    def test_substrings_no_longer_fire(self) -> None:
        assert not _skill("ara").matches("compare the two runs")
        assert not _skill("rag").matches("report the average speed")
        assert not _skill("gate").matches("investigate the failure")

    def test_whole_words_and_plurals_fire(self) -> None:
        assert _skill("file").matches("read the file")
        assert _skill("file").matches("read both files")
        assert _skill("patch").matches("apply the patches")
        assert _skill("rag").matches("query the RAG index")

    def test_punctuation_is_a_boundary(self) -> None:
        assert _skill("json").matches("write /app/result.json")
        assert _skill("knowledge graph").matches("use the knowledge graph, then answer")


class TestPlatformDefaults:
    def test_umrs_preactivated_only_with_a_live_platform(self) -> None:
        live = SkillRegistry()
        live._load_builtin_skills()
        live.apply_defaults(platform_live=True)
        assert "umrs" in live._active
        offline = SkillRegistry()
        offline._load_builtin_skills()
        offline.apply_defaults(platform_live=False)
        assert "umrs" not in offline._active


class TestWorkspaceToolsSurviveSkillFilters:
    """TB 4.0 re-run 2026-10-05: a task prompt activating only domain skills
    (vision, research, data_management) left 7 tools and no shell."""

    def test_domain_only_filter_keeps_the_agents_hands(self) -> None:
        from r4.companion.session_turns import active_tools
        from r4.companion.skills import WORKSPACE_TOOL_NAMES
        from r4.companion.tools import get_builtin_tools

        registry = SkillRegistry()
        registry._load_builtin_skills()
        registry.apply_defaults(platform_live=False)
        for name in ("data_management", "research", "vision"):  # the failing trial's set
            registry.activate(name)
        assert "shell_exec" not in registry.active_tool_names()
        offered = {
            tool["name"]
            for tool in active_tools(
                tools=get_builtin_tools(client=None),
                active_tool_names=registry.active_tool_names(),
            )
        }
        registered = {tool["name"] for tool in get_builtin_tools(client=None)}
        assert WORKSPACE_TOOL_NAMES & registered <= offered
        assert {"shell_exec", "python_exec", "file_read", "file_edit"} <= offered


class TestActivationLimit:
    """H2 (2026-10-24): the terminal profile limits keyword activation."""

    def test_only_limits_keyword_activation(self) -> None:
        registry = SkillRegistry()
        text = "fix the bug in this script, then run the workflow pipeline"
        assert set(registry.auto_activate(text, only={"code"})) == {"code"}

    def test_without_only_every_match_activates(self) -> None:
        registry = SkillRegistry()
        text = "fix the bug in this script, then run the workflow pipeline"
        assert {"code", "workflow_ops"} <= set(registry.auto_activate(text))


class TestPlatformSkills:
    """H19 (2026-10-24): which builtin bodies stay out without a platform."""

    def test_builtin_classification(self) -> None:
        from r4.companion.tool_availability import is_platform_skill

        registry = SkillRegistry()
        platform = {s.name for s in registry.list_all() if is_platform_skill(s.tool_names)}
        assert {"workflow_ops", "data_management", "model_management", "platform_ops"} <= platform
        assert not platform & {"code", "polyglot_coding", "teamup", "hpc", "research", "analysis"}
