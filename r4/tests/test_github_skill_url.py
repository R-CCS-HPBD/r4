"""Skill install from a github.com URL, keeping the ref (tutorial readiness, 2026-11-23).

parse_source split on "/", so https://github.com/... became repo "https:/";
and every install read branch main.
"""

from __future__ import annotations

from argparse import Namespace

import pytest

from r4.github_skills import parse_source, source_label, split_source_label

_TREE = "https://github.com/acme/sci-skills/tree/v0.3/skills/eikonal-guide"


def test_a_tree_url_keeps_the_ref_and_the_path():
    assert parse_source(_TREE) == {
        "repo": "acme/sci-skills",
        "branch": "v0.3",
        "skill_path": "skills/eikonal-guide",
        "skill_name": "eikonal-guide",
    }


def test_a_tree_url_outside_skills_is_not_prefixed():
    parsed = parse_source("https://github.com/acme/repo/tree/main/tools/my-skill/")
    assert (parsed["skill_path"], parsed["skill_name"]) == ("tools/my-skill", "my-skill")


def test_a_blob_url_to_skill_md_names_its_directory():
    parsed = parse_source("https://github.com/acme/repo/blob/dev/skills/x/SKILL.md")
    assert (parsed["branch"], parsed["skill_path"], parsed["skill_name"]) == (
        "dev",
        "skills/x",
        "x",
    )


def test_a_repo_url_reads_its_skills_dir_on_main():
    parsed = parse_source("https://github.com/acme/repo.git")
    assert parsed == {
        "repo": "acme/repo",
        "branch": "main",
        "skill_path": "skills",
        "skill_name": "",
    }


def test_shorthand_sources_are_unchanged():
    assert parse_source("acme/repo/skills/x")["branch"] == "main"
    assert parse_source("github:acme/repo")["skill_path"] == "skills"


def test_the_lockfile_source_round_trips_the_ref():
    assert source_label("acme/repo") == "github:acme/repo"
    assert split_source_label(source_label("acme/repo", "v0.3")) == ("acme/repo", "v0.3")
    assert split_source_label("github:acme/repo") == ("acme/repo", "main")


@pytest.fixture
def installer(monkeypatch, tmp_path):
    from r4._cli import skill as skill_cli

    calls: list = []
    recorded: list = []

    def _install(repo, skill_path, target, branch="main", token=None):
        calls.append((repo, skill_path, branch))
        target.mkdir(parents=True)
        return {"hash": "h", "source": source_label(repo, branch)}

    monkeypatch.setattr(skill_cli, "_SKILL_DIR", tmp_path / "skills")
    monkeypatch.setattr("r4.github_skills.install_from_github", _install)
    monkeypatch.setattr("r4.skill_scanner.scan_skill_directory_cli", lambda *a, **k: 0)
    monkeypatch.setattr("r4.skill_lockfile.record_install", lambda **kw: recorded.append(kw))
    return skill_cli.SkillCommand(), calls, recorded


def test_skill_install_with_a_tree_url_installs_at_that_ref(installer):
    command, calls, recorded = installer
    assert command._install(Namespace(name=_TREE)) == 0
    assert calls == [("acme/sci-skills", "skills/eikonal-guide", "v0.3")]
    assert recorded[0]["source"] == "github:acme/sci-skills@v0.3"


def test_skill_update_reinstalls_at_the_recorded_ref(installer):
    command, calls, _recorded = installer
    info = {"sourceType": "github", "source": "github:acme/r@v0.3", "skillPath": "skills/x"}
    assert command._update_one("x", info) is True
    assert calls == [("acme/r", "skills/x", "v0.3")]


# -- review fix round (2026-11-23): query, fragment and dot segments ---------
# The ref was [^/]+ and the path .*?, unchecked: '#readme' and '?plain=1' ended
# up in the skill name, and get_skill_info's unencoded URL then lost '?ref=',
# so the default branch was installed under the ref the lockfile recorded.


@pytest.mark.parametrize("suffix", ["#readme", "?plain=1", "?plain=1#L3"])
def test_a_url_query_or_fragment_is_dropped(suffix):
    parsed = parse_source(f"https://github.com/a/b/tree/v1/skills/x{suffix}")
    assert parsed == {"repo": "a/b", "branch": "v1", "skill_path": "skills/x", "skill_name": "x"}


@pytest.mark.parametrize(
    "source",
    [
        "https://github.com/a/b/tree/main/skills/x/.",
        "https://github.com/a/b/tree/main/skills/..",
        "https://github.com/a/b/tree/main/a/../../x",
        "https://github.com/a/b/tree/ma%20in/skills/x",
        "https://github.com/a/b/tree/main/skills/x%3Fy",
        "a/b/skills/..",
        "github:a/b/skills/./x",
        "a/b/skills/x?y",
    ],
)
def test_dot_segments_and_odd_characters_are_refused(source):
    with pytest.raises(ValueError):
        parse_source(source)


def test_the_contents_url_encodes_the_ref_and_the_path(monkeypatch):
    from r4 import github_skills

    seen: list[str] = []

    def _get(path, token=None):
        seen.append(path)
        return []

    monkeypatch.setattr(github_skills, "_github_api_get", _get)
    github_skills.get_skill_info("a/b", "skills/x y", branch="v1#a")
    github_skills.list_skills("a/b", branch="v1?x")
    assert seen == ["a/b/contents/skills/x%20y?ref=v1%23a", "a/b/contents/skills?ref=v1%3Fx"]
    raw = github_skills._raw_url("a/b", "v1", "s/x?y")
    assert raw == f"{github_skills.GITHUB_RAW_BASE}/a/b/v1/s/x%3Fy"


def test_skill_install_refuses_a_dot_skill_name(installer):
    command, calls, _recorded = installer
    assert command._install(Namespace(name="https://github.com/a/b/tree/main/skills/x/.")) != 0
    assert calls == []
