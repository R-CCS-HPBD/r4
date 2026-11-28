"""The companion's files follow r4's config home (re-verification 2026-11-23).

A scratch-config headless run (``XDG_CONFIG_HOME`` set) wrote the real
``~/.config/r4/companion/sessions.db`` and ``progress/current.json``: the
session store, the progress tracker, the memory store, the session bus, the
job logs and the user skill dirs were built from ``~/.config/r4`` (most of
them at import). Each test runs with a scratch ``XDG_CONFIG_HOME`` and a
separate scratch ``HOME`` and checks that nothing lands under that HOME.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

_OVERRIDES = (
    "R4_COMPANION_DB",
    "R4_COMPANION_PROGRESS_DIR",
    "R4_MEMORY_DIR",
    "R4_COMPANION_MEMORY_DIR",
    "R4_SESSION_BUS_DIR",
    "R4_COMPANION_SKILLS_DIR",
)


@pytest.fixture
def homes(tmp_path, monkeypatch):
    """(scratch HOME, scratch XDG_CONFIG_HOME/r4), no path overrides."""
    home, xdg = tmp_path / "home", tmp_path / "xdg"
    home.mkdir()
    xdg.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(xdg))
    for name in _OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    return home, xdg / "r4"


def _files_under(root: Path) -> list[Path]:
    return [path for path in root.rglob("*") if path.is_file()]


def test_session_store_and_progress_write_under_xdg(homes):
    from r4.companion.harness.progress import ProgressTracker
    from r4.companion.session_store import CompanionSessionStore

    home, r4_home = homes
    store = CompanionSessionStore()
    ProgressTracker().record_turn("hello", "hi")

    assert store.db_path == r4_home / "companion" / "sessions.db"
    assert store.db_path.exists()
    assert (r4_home / "companion" / "progress" / "current.json").exists()
    assert _files_under(home) == []


def test_companion_db_env_keeps_precedence(homes, tmp_path, monkeypatch):
    from r4.companion.session_store import CompanionSessionStore

    explicit = tmp_path / "elsewhere" / "s.db"
    monkeypatch.setenv("R4_COMPANION_DB", str(explicit))
    assert CompanionSessionStore().db_path == explicit


def test_memory_bus_and_skill_dirs_resolve_under_xdg(homes):
    from r4.companion.memory_store import legacy_memory_file, memory_root
    from r4.companion.session_bus import bus_root
    from r4.companion.skills import SkillRegistry

    home, r4_home = homes
    assert memory_root() == r4_home / "memory"
    assert legacy_memory_file() == r4_home / "companion" / "memory.json"
    assert bus_root() == r4_home / "session-bus"
    roots = SkillRegistry.user_skill_roots()
    assert roots == [r4_home / "companion" / "skills", r4_home / "skills"]
    assert not any(str(home) in str(path) for path in roots)


def test_job_logs_write_under_xdg(homes, tmp_path):
    from r4.companion.job_manager import JobManager

    home, r4_home = homes
    manager = JobManager(str(tmp_path / "jobs.db"))
    job_id = manager.start_job(session_id="s1", task="t", command=[sys.executable, "-c", "pass"])

    assert (r4_home / "logs" / f"{job_id}.log").exists()
    assert _files_under(home) == []


def _write_source_skill(source: Path, name: str) -> None:
    source.mkdir(parents=True)
    (source / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: scratch skill\n---\nDo the thing.\n",
        encoding="utf-8",
    )


def test_skill_install_lands_where_the_agent_and_the_list_scan(homes, tmp_path, monkeypatch):
    """``r4 skill install`` wrote ``~/.config/r4/skills`` (fixed at import)
    while the agent and ``r4 skill list`` scanned ``$XDG_CONFIG_HOME/r4``."""
    from r4._cli import skill as skill_cli
    from r4.companion.skills import SkillRegistry
    from r4.skills import SkillLoader

    home, r4_home = homes
    monkeypatch.setattr(SkillRegistry, "_project_skill_dirs", staticmethod(lambda: []))
    _write_source_skill(tmp_path / "src" / "xdg-skill", "xdg-skill")

    assert skill_cli.SkillCommand()._install_from_dir(tmp_path / "src" / "xdg-skill") == 0

    assert (r4_home / "skills" / "xdg-skill" / "SKILL.md").exists()
    registry = SkillRegistry()
    registry.load_user_skills()
    assert "xdg-skill" in {skill.name for skill in registry.list_all()}
    assert "xdg-skill" in {skill.name for skill in SkillLoader().scan_local()}
    assert _files_under(home) == []


def test_skill_lockfile_sits_beside_the_installed_skills(homes, monkeypatch):
    from r4 import skill_lockfile

    monkeypatch.delenv("R4_SKILLS_LOCKFILE", raising=False)
    _, r4_home = homes
    assert skill_lockfile._lockfile_path() == r4_home / "skills" / "skills-lock.json"
