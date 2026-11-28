"""``r4 skill update`` keeps the installed skill when the update fails
(follow-up 2026-11-24).

``_update_one`` removed the skill directory before it called
install_from_github, so a refused update (tree over a limit, unsafe name)
or a failed download left the user with no skill at all.
"""

from __future__ import annotations

import pytest

from r4 import github_skills

_INFO = {"sourceType": "github", "source": "github:acme/r@v1", "skillPath": "skills/x"}


@pytest.fixture
def installed(monkeypatch, tmp_path):
    from r4._cli import skill as skill_cli

    root = tmp_path / "skills"
    skill = root / "x"
    (skill / "refs").mkdir(parents=True)
    (skill / "SKILL.md").write_text("old skill\n")
    (skill / "refs" / "a.md").write_text("old ref\n")
    recorded: list = []
    monkeypatch.setattr(skill_cli, "_SKILL_DIR", root)
    monkeypatch.setattr("r4.skill_lockfile.record_install", lambda **kw: recorded.append(kw))
    return skill_cli.SkillCommand(), skill, recorded


def _refuse(*_args, **_kwargs):
    raise ValueError("skill larger than the limit")


def _fail_download(*_args, **_kwargs):
    raise OSError("connection reset")


def _tree(*_args, **_kwargs):
    return {"name": "x", "files": {"SKILL.md": "https://example.invalid/SKILL.md"}}


def test_a_refused_update_keeps_the_old_skill(installed, monkeypatch):
    command, skill, recorded = installed
    monkeypatch.setattr(github_skills, "get_skill_info", _refuse)
    assert command._update_one("x", _INFO) is False
    assert (skill / "SKILL.md").read_text() == "old skill\n"
    assert (skill / "refs" / "a.md").read_text() == "old ref\n"
    assert recorded == []


def test_a_failed_download_keeps_the_old_skill(installed, monkeypatch):
    command, skill, recorded = installed
    monkeypatch.setattr(github_skills, "get_skill_info", _tree)
    monkeypatch.setattr(github_skills, "_download_file", _fail_download)
    assert command._update_one("x", _INFO) is False
    assert (skill / "SKILL.md").read_text() == "old skill\n"
    assert sorted(p.name for p in skill.parent.iterdir()) == ["x"]  # no staging left
    assert recorded == []


def test_a_good_update_replaces_the_whole_tree(installed, monkeypatch):
    command, skill, recorded = installed
    monkeypatch.setattr(github_skills, "get_skill_info", _tree)
    monkeypatch.setattr(github_skills, "_download_file", lambda *a, **k: b"new skill\n")
    assert command._update_one("x", _INFO) is True
    assert (skill / "SKILL.md").read_text() == "new skill\n"
    assert not (skill / "refs").exists()
    assert sorted(p.name for p in skill.parent.iterdir()) == ["x"]
    assert recorded[0]["installed_path"] == str(skill)
