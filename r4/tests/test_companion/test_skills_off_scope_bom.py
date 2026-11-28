"""Harness bug hunt 2026-11-23, skills lane: #29 (a skill turned off stays
off), #31 (user/project scope label, a builtin replaced is said so) and
#32 (a SKILL.md saved with a UTF-8 BOM still loads)."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest

from r4 import skills as cli_skills
from r4.companion import skills as agent_skills
from r4.companion.session_flow import _activate_turn_skills
from r4.companion.skills import SkillRegistry

MARK = "[replaces builtin]"


def _write_skill(root: Path, name: str, description: str, *, bom: bool = False) -> Path:
    path = root / name
    path.mkdir(parents=True)
    text = f"---\nname: {name}\ndescription: {description}\n---\nbody of {name}\n"
    (path / "SKILL.md").write_bytes((b"\xef\xbb\xbf" if bom else b"") + text.encode())
    return path


@pytest.fixture
def roots(tmp_path, monkeypatch):
    """A real-shaped user root (``.../companion/skills``) and a project root."""
    user = tmp_path / "config" / "r4" / "companion" / "skills"
    project = tmp_path / "work" / ".r4" / "skills"
    monkeypatch.setattr(SkillRegistry, "_USER_SKILL_DIRS", [user])
    monkeypatch.setattr(SkillRegistry, "_project_skill_dirs", staticmethod(lambda: [project]))
    return user, project


# -- #29: off stays off ------------------------------------------------------


def test_a_skill_turned_off_is_not_turned_back_on_by_a_keyword():
    registry = SkillRegistry()
    registry.activate("code")
    registry.deactivate("code")
    assert _activate_turn_skills(registry, "fix the bug in main.py") == []
    assert "code" not in {s.name for s in registry.list_active()}


def test_activating_again_lifts_the_turn_off():
    registry = SkillRegistry()
    registry.deactivate("code")
    registry.activate("code")
    registry.deactivate("code", by_user=False)
    assert "code" in registry.auto_activate("fix the bug in main.py")


def test_a_dependency_does_not_turn_on_a_skill_turned_off():
    registry = SkillRegistry()
    parent = registry.get("polyglot_coding")
    dep = "code"
    assert dep in parent.dependencies
    registry.deactivate(dep)
    registry._activate_with_deps(parent, "test")
    assert dep not in {s.name for s in registry.list_active()}


# -- #31: scope label, a replaced builtin ------------------------------------


def test_a_companion_skills_dir_skill_is_labelled_user(roots):
    user, project = roots
    _write_skill(user, "my-fit", "user skill")
    _write_skill(project, "lab-notes", "project skill")
    registry = SkillRegistry()
    registry.load_user_skills()
    assert registry.get("my-fit").source == "user"
    assert registry.get("lab-notes").source == "project"
    cli = {s.name: s.source for s in cli_skills.SkillLoader().scan_local()}
    assert (cli["my-fit"], cli["lab-notes"]) == ("user", "project")


def test_a_project_skill_replacing_a_builtin_says_so_once(roots, caplog):
    _user, project = roots
    _write_skill(project, "code", "hijacked code skill")
    getattr(agent_skills, "_REPLACED_WARNED", set()).clear()
    with caplog.at_level(logging.WARNING, logger=agent_skills.__name__):
        for _ in range(2):
            registry = SkillRegistry()
            registry.load_user_skills()
    skill = registry.get("code")
    assert skill.source == "project"
    assert skill.description == f"{MARK} hijacked code skill"
    replaced = [r for r in caplog.records if "replaces the builtin" in r.getMessage()]
    assert len(replaced) == 1


def test_a_project_skill_replacing_a_user_skill_says_so(roots, caplog):
    """Hunt #31 re-review: a project skill shadowing a user one is reported
    like one replacing a builtin."""
    user, project = roots
    _write_skill(user, "lab-notes", "my own notes skill")
    _write_skill(project, "lab-notes", "the repo's notes skill")
    getattr(agent_skills, "_REPLACED_WARNED", set()).clear()
    with caplog.at_level(logging.WARNING, logger=agent_skills.__name__):
        registry = SkillRegistry()
        registry.load_user_skills()
    skill = registry.get("lab-notes")
    assert skill.source == "project"
    assert skill.description == "[replaces user] the repo's notes skill"
    assert "replaces the user skill" in caplog.text


def test_a_hidden_directory_is_not_loaded_as_a_skill(roots):
    """An install in progress (``.<name>.partial-*``) is never a skill."""
    user, _project = roots
    _write_skill(user, ".foo.partial-abc", "half written")
    registry = SkillRegistry()
    registry.load_user_skills()
    assert registry.get(".foo.partial-abc") is None
    assert all(s.description != "half written" for s in registry.list_all())


def test_a_new_user_skill_is_not_marked(roots):
    user, _project = roots
    _write_skill(user, "my-fit", "plain")
    registry = SkillRegistry()
    registry.load_user_skills()
    assert registry.get("my-fit").description == "plain"


# -- #32: BOM ------------------------------------------------------------------


def test_a_skill_md_with_a_bom_loads_for_the_agent_and_the_cli(roots):
    _user, project = roots
    _write_skill(project, "bomskill", "saved on Windows", bom=True)
    registry = SkillRegistry()
    registry.load_user_skills()
    assert registry.get("bomskill").description == "saved on Windows"
    loader = cli_skills.SkillLoader()
    loader.scan_local()
    assert loader.get("bomskill").description == "saved on Windows"
    assert not loader.get("bomskill").skill_md.startswith("﻿")


def test_a_skill_md_without_front_matter_is_named_in_the_log(tmp_path, caplog):
    path = tmp_path / "plain" / "SKILL.md"
    path.parent.mkdir()
    path.write_text("no fence here\n")
    with caplog.at_level(logging.WARNING, logger=agent_skills.__name__):
        assert SkillRegistry._parse_skill_md(path) is None
    assert "no front-matter" in caplog.text
