"""Every r4 config-home site follows one rule (bug hunt items 48, 50, 51; 2026-11-23).

The config home is ``$R4_CONFIG_HOME`` (it names the r4 directory itself),
else ``$XDG_CONFIG_HOME/r4``, else ``~/.config/r4``; the console and the VS
Code extension resolve the same rule. Before, user hooks, companion lessons,
agent and teamup sessions, knowledge bundles, graph constraints, doctor's
profile check and the schedule store were fixed to ``~/.config/r4`` (or
``~/.r4``), several at import, and nothing on the Python side read
``R4_CONFIG_HOME``. Each test runs under a sentinel ``HOME`` that must stay
empty.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

_SITE_OVERRIDES = (
    "R4_CONFIG_HOME",
    "R4_AGENT_SESSIONS_DIR",
    "R4_TEAMUP_SESSIONS_DIR",
    "R4_COMPANION_LESSONS_DIR",
    "R4_SCHEDULE_STORE",
    "R4_STATE_DIR",
)


@pytest.fixture(params=["xdg", "explicit"])
def home(request, tmp_path, monkeypatch) -> Path:
    """The config home every site must use; HOME is a sentinel that must stay empty."""
    for name in _SITE_OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    sentinel = tmp_path / "sentinel-home"
    monkeypatch.setenv("HOME", str(sentinel))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    expected = tmp_path / "xdg" / "r4"
    if request.param == "explicit":
        expected = tmp_path / "explicit-r4"
        monkeypatch.setenv("R4_CONFIG_HOME", str(expected))
    yield expected
    assert not sentinel.exists(), f"wrote under the sentinel HOME: {list(sentinel.rglob('*'))}"
    if request.param == "explicit":
        assert not (tmp_path / "xdg").exists()


def test_resolvers_agree(home):
    from r4.companion.config_paths import config_home
    from r4.companion.permission_rules import config_home as rules_home
    from r4.config import _resolve_config_dir
    from r4.source import _resolve_sources_path

    assert _resolve_config_dir() == home
    assert config_home() == home
    assert rules_home() == home
    assert _resolve_sources_path() == home / "sources.json"


def test_user_hooks_load_from_the_config_home(home, tmp_path):
    from r4.companion.user_hooks import load_user_hooks

    marker = tmp_path / "ran"
    home.mkdir(parents=True)
    hooks_file = home / "hooks.json"
    hooks_file.write_text(json.dumps({"UserPromptSubmit": [["touch", str(marker)]]}))
    hooks = load_user_hooks(None)
    hooks.run("UserPromptSubmit", {"prompt": "hi"})
    assert marker.exists()


def test_steering_lessons_live_under_the_config_home(home):
    from r4.companion.harness import steering

    loop = steering.SteeringLoop()
    assert loop._dir == home / "companion"
    assert (home / "companion").is_dir()
    assert steering.LESSONS_FILE == home / "companion" / "lessons.json"


def test_agent_and_teamup_sessions_follow_the_config_home(home):
    from r4._cli import sessions

    sid = str(uuid.uuid4())
    assert sessions._session_path("agent", sid) == home / "agent_sessions" / f"{sid}.json"
    assert sessions._session_path("teamup", sid) == home / "teamup_sessions" / sid / "session.json"


def test_knowledge_bundles_list_under_the_config_home(home, capsys):
    from r4._cli.knowledge import KnowledgeCommand

    KnowledgeCommand()._handle_list(SimpleNamespace())
    assert f"Expected location: {home / 'knowledge'}" in capsys.readouterr().out


def test_graph_constraints_file_is_under_the_config_home(home):
    from r4.graph_constraints_store import default_constraints_path

    assert default_constraints_path() == home / "knowledge_graph_constraints.json"


def test_doctor_checks_the_config_home(home):
    from r4._cli.doctor import _check_local_credential_hygiene

    result = _check_local_credential_hygiene(SimpleNamespace(profile="p"))
    assert result["profile_dir"] == str(home)


def test_schedule_store_writes_under_the_config_home(home):
    from r4.schedule_store import ScheduleStore

    store = ScheduleStore()
    store.add("nightly", "0 3 * * *", "noop", {})
    assert store.path == home / "schedules.json"
    assert store.path.is_file()


def test_schedule_store_keeps_a_legacy_file_in_the_default_home(tmp_path, monkeypatch):
    """A default-home install that only has ~/.r4/schedules.json keeps it."""
    for name in (*_SITE_OVERRIDES, "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    legacy = tmp_path / ".r4" / "schedules.json"
    legacy.parent.mkdir()
    legacy.write_text("[]")
    from r4.schedule_store import ScheduleStore

    assert ScheduleStore().path == legacy


def test_schedule_store_keeps_the_legacy_file_when_xdg_names_the_default(tmp_path, monkeypatch):
    """XDG_CONFIG_HOME=$HOME/.config is still the default home (review 2026-11-23)."""
    for name in _SITE_OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / ".config"))
    legacy = tmp_path / ".r4" / "schedules.json"
    legacy.parent.mkdir()
    legacy.write_text("[]")
    from r4.schedule_store import ScheduleStore

    assert ScheduleStore().path == legacy


def test_xdg_config_home_is_trimmed_like_the_console(tmp_path, monkeypatch):
    """config-home.ts trims XDG_CONFIG_HOME; Python resolved "<x>  /r4" (review 2026-11-23)."""
    monkeypatch.delenv("R4_CONFIG_HOME", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", f"{tmp_path / 'xdg'}  ")
    from r4.config import _resolve_config_dir

    assert _resolve_config_dir() == tmp_path / "xdg" / "r4"


@pytest.mark.parametrize("tool", ["file_write", "file_edit"])
def test_user_hooks_file_is_a_protected_write(home, tool):
    """hooks.json under the config home runs unsandboxed on every prompt, so a
    write there always asks, like permissions.json (review 2026-11-23)."""
    from r4.companion.permission_rules import dangerous_path_reason

    reason = dangerous_path_reason(tool, {"path": str(home / "hooks.json")})
    assert reason is not None and "hooks.json" in reason


def test_user_hooks_file_is_protected_in_the_default_home(tmp_path, monkeypatch):
    for name in (*_SITE_OVERRIDES, "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    from r4.companion.permission_rules import dangerous_path_reason

    target = tmp_path / ".config" / "r4" / "hooks.json"
    assert dangerous_path_reason("file_write", {"path": str(target)}) is not None


@pytest.mark.parametrize("rel", ["skills/x/SKILL.md", "companion/skills/x/SKILL.md"])
def test_user_skill_dirs_are_protected_writes(home, monkeypatch, rel):
    """A planted SKILL.md under the config home steers every later session, so
    a write there always asks, like hooks.json (review 2026-11-23)."""
    monkeypatch.delenv("R4_COMPANION_SKILLS_DIR", raising=False)
    from r4.companion.permission_rules import dangerous_path_reason

    assert dangerous_path_reason("file_write", {"path": str(home / rel)}) is not None


def test_skills_dir_override_is_a_protected_write(home, tmp_path, monkeypatch):
    skills = tmp_path / "my-skills"
    monkeypatch.setenv("R4_COMPANION_SKILLS_DIR", str(skills))
    from r4.companion.permission_rules import dangerous_path_reason

    target = skills / "x" / "SKILL.md"
    assert dangerous_path_reason("file_edit", {"path": str(target)}) is not None


def test_research_loop_state_lives_under_the_config_home(home):
    from r4.research_loop.state import ResearchLoopState

    state = ResearchLoopState(loop_id="loop-1")
    state.save()
    assert (home / "research_loops" / "loop-1" / "state.json").is_file()
    assert ResearchLoopState.list_loops() == ["loop-1"]
    assert ResearchLoopState.load("loop-1").loop_id == "loop-1"


def test_r4_config_home_tilde_expands_against_home(tmp_path, monkeypatch):
    """Python expands a leading ~ in R4_CONFIG_HOME; config-home.ts matches it."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("R4_CONFIG_HOME", "~/cfg")
    from r4.config import _resolve_config_dir

    assert _resolve_config_dir() == tmp_path / "cfg"


@pytest.mark.parametrize("name", ["mcp-servers.json", "config.json"])
def test_mcp_servers_and_profile_config_are_protected_writes(home, name):
    """mcp-servers.json launches commands and config.json holds the sandbox
    policy; both load from the config home, so a write there asks (review
    2026-11-23)."""
    from r4.companion.permission_rules import dangerous_path_reason

    assert dangerous_path_reason("file_write", {"path": str(home / name)}) is not None


@pytest.mark.parametrize("rel", ["HOOKS.json", "Skills/x/SKILL.md", "Permissions.json"])
def test_config_home_markers_ignore_case(home, rel):
    """On a case-insensitive volume (macOS default) ``HOOKS.json`` is the
    file r4 loads as ``hooks.json``; the literal markers were already
    case-blind, the relocated-home check was not (review 2026-11-23)."""
    from r4.companion.permission_rules import dangerous_path_reason

    assert dangerous_path_reason("file_write", {"path": str(home / rel)}) is not None


def test_sandbox_still_masks_the_default_home_when_relocated(home, tmp_path):
    """A relocated config home (a scratch console) must not unmask the real
    ``~/.config/r4`` with the user's sources and tokens (review 2026-11-23:
    honouring R4_CONFIG_HOME dropped it from the deny list)."""
    import os

    from r4.companion.sandbox.policy import deny_read_paths

    paths = deny_read_paths(env={})
    default = tmp_path / "sentinel-home" / ".config" / "r4"
    assert os.path.realpath(default) in paths
    assert os.path.realpath(home) in paths
