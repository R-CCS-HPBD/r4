"""Hunt #34 (2026-11-23): a GitHub skill install writes the whole skill tree.

``get_skill_info`` kept only the top-level files, so ``scripts/`` and
``tests/`` were dropped while the install reported success. No network: the
contents API and the downloads are faked.
"""

from __future__ import annotations

import pytest

from r4 import github_skills as gs

SKILL = "skills/foo"


def _file(name: str, size: int = 10) -> dict:
    return {"type": "file", "name": name, "size": size, "download_url": f"https://dl/{name}"}


def _dir(name: str) -> dict:
    return {"type": "dir", "name": name}


def _listing(tree: dict[str, list[dict]]):
    def _get(path, token=None):
        rel = path.split("/contents/", 1)[1].split("?", 1)[0]
        return tree[rel]

    return _get


@pytest.fixture
def fake_github(monkeypatch):
    tree = {
        SKILL: [
            _file("SKILL.md"),
            _dir("scripts"),
            _dir("tests"),
            {"type": "symlink", "name": "l"},
        ],
        f"{SKILL}/scripts": [_file("run.py"), _dir("lib")],
        f"{SKILL}/scripts/lib": [_file("util.py")],
        f"{SKILL}/tests": [_file("run.sh")],
    }
    monkeypatch.setattr(gs, "_github_api_get", _listing(tree))
    monkeypatch.setattr(gs, "_download_file", lambda url, fallback=None, limit=None: url.encode())
    return tree


def test_install_writes_subdirectories_and_reports_them(fake_github, tmp_path):
    target = tmp_path / "foo"
    info = gs.install_from_github("o/r", SKILL, target)
    assert info is not None
    assert (target / "scripts" / "run.py").read_bytes() == b"https://dl/run.py"
    assert (target / "scripts" / "lib" / "util.py").is_file()
    assert (target / "tests" / "run.sh").is_file()
    assert info["installed_files"] == [
        "SKILL.md",
        "scripts/lib/util.py",
        "scripts/run.py",
        "tests/run.sh",
    ]
    assert info["skipped"] == ["l"]


@pytest.mark.parametrize("bad", ["..", ".", "a/b", "a\\b", ""])
def test_an_unsafe_entry_name_refuses_the_install(fake_github, tmp_path, bad):
    fake_github[f"{SKILL}/tests"] = [_file(bad)]
    assert gs.install_from_github("o/r", SKILL, tmp_path / "foo") is None
    assert not (tmp_path / "run.sh").exists()


def test_a_file_over_the_size_limit_refuses_the_install(fake_github, tmp_path):
    fake_github[f"{SKILL}/tests"] = [_file("big.bin", gs.MAX_SKILL_FILE_BYTES + 1)]
    assert gs.install_from_github("o/r", SKILL, tmp_path / "foo") is None


def test_too_many_files_refuses_the_install(fake_github, tmp_path, monkeypatch):
    monkeypatch.setattr(gs, "MAX_SKILL_FILES", 3)
    assert gs.install_from_github("o/r", SKILL, tmp_path / "foo") is None


def test_a_tree_too_deep_refuses_the_install(fake_github, tmp_path, monkeypatch):
    monkeypatch.setattr(gs, "MAX_SKILL_DEPTH", 1)
    assert gs.install_from_github("o/r", SKILL, tmp_path / "foo") is None


def test_the_total_size_limit_refuses_the_install(fake_github, tmp_path, monkeypatch):
    monkeypatch.setattr(gs, "MAX_SKILL_TOTAL_BYTES", 30)
    assert gs.install_from_github("o/r", SKILL, tmp_path / "foo") is None


def test_a_download_larger_than_its_limit_is_refused(monkeypatch):
    class _Resp:
        def __init__(self):
            self.data = b"x" * 10

        def read(self, n=-1):
            return self.data if n is None or n < 0 else self.data[:n]

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(gs.urllib.request, "urlopen", lambda req, timeout=30: _Resp())
    assert gs._download_file("https://dl/x", limit=10) == b"x" * 10
    with pytest.raises(ValueError):
        gs._download_file("https://dl/x", "https://raw/x", limit=9)


def test_the_cli_names_what_it_installed(fake_github, tmp_path, monkeypatch, capsys):
    from r4._cli import skill as skill_cli

    monkeypatch.setattr(skill_cli, "_SKILL_DIR", tmp_path / "skills")
    monkeypatch.setattr("r4.skill_scanner.scan_skill_directory_cli", lambda *a, **k: 0)
    monkeypatch.setattr("r4.skill_lockfile.record_install", lambda **kw: None)
    assert skill_cli.SkillCommand()._github_install("o/r/skills/foo") == 0
    out = capsys.readouterr().out
    assert "4 file(s): SKILL.md, scripts/lib/util.py, scripts/run.py, tests/run.sh" in out
    assert "skipped (symlink or submodule): l" in out


# -- re-review: a refused download leaves no partial skill --------------------


def _download_refusing(name: str):
    """A download that refuses ``name`` although the listing gave it a small
    size (the per-file limit hits only while downloading)."""

    def _download(url, fallback=None, limit=None):
        if url.endswith(f"/{name}"):
            raise ValueError(f"{name}: larger than {limit} bytes")
        return url.encode()

    return _download


def test_a_file_refused_while_downloading_leaves_no_partial_skill(
    fake_github, tmp_path, monkeypatch
):
    monkeypatch.setattr(gs, "_download_file", _download_refusing("run.sh"))
    skills_root = tmp_path / "skills"
    assert gs.install_from_github("o/r", SKILL, skills_root / "foo") is None
    assert not (skills_root / "foo").exists()
    assert list(skills_root.iterdir()) == []


def test_a_refused_download_keeps_an_existing_skill(fake_github, tmp_path, monkeypatch):
    target = tmp_path / "skills" / "foo"
    target.mkdir(parents=True)
    (target / "SKILL.md").write_text("old copy")
    monkeypatch.setattr(gs, "_download_file", _download_refusing("util.py"))
    assert gs.install_from_github("o/r", SKILL, target) is None
    assert (target / "SKILL.md").read_text() == "old copy"
    assert sorted(p.name for p in target.iterdir()) == ["SKILL.md"]
    assert [p.name for p in target.parent.iterdir()] == ["foo"]


def test_an_install_replaces_an_existing_skill_whole(fake_github, tmp_path):
    target = tmp_path / "skills" / "foo"
    target.mkdir(parents=True)
    (target / "stale.txt").write_text("from the old version")
    assert gs.install_from_github("o/r", SKILL, target) is not None
    assert not (target / "stale.txt").exists()
    assert (target / "scripts" / "lib" / "util.py").is_file()
    assert [p.name for p in target.parent.iterdir()] == ["foo"]


def test_an_interrupted_download_leaves_no_partial_skill(fake_github, tmp_path, monkeypatch):
    def _interrupt(url, fallback=None, limit=None):
        if url.endswith("/run.py"):
            raise KeyboardInterrupt
        return url.encode()

    monkeypatch.setattr(gs, "_download_file", _interrupt)
    skills_root = tmp_path / "skills"
    with pytest.raises(KeyboardInterrupt):
        gs.install_from_github("o/r", SKILL, skills_root / "foo")
    assert list(skills_root.iterdir()) == []


def test_an_installed_skill_keeps_the_umask_mode(fake_github, tmp_path):
    """The staging dir came from mkdtemp (0700), so every installed skill
    lost group/other read (review 2026-11-23)."""
    import os
    import stat

    old = os.umask(0o022)
    try:
        target = tmp_path / "skills" / "foo"
        assert gs.install_from_github("o/r", SKILL, target) is not None
    finally:
        os.umask(old)
    assert stat.S_IMODE(target.stat().st_mode) == 0o755
