"""Hunt #25 (2026-11-23): one non-UTF-8 instruction file in the parent chain
used to drop every instruction file, silently. It is now skipped on its own,
the others load, and ``/context`` lists it as skipped."""

from __future__ import annotations

from pathlib import Path

from r4.briefing import load_briefing
from r4.companion.request_composition import instruction_files
from r4.tui.commands import _instruction_files_note


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    sub = repo / "sub"
    sub.mkdir(parents=True)
    (repo / "AGENTS.md").write_text("repo-rules: run the gate", encoding="utf-8")
    (sub / "CLAUDE.md").write_bytes("日本語の指示".encode("shift_jis"))
    return sub


def test_non_utf8_file_is_skipped_not_the_chain(tmp_path: Path, monkeypatch) -> None:
    sub = _repo(tmp_path)
    monkeypatch.chdir(sub)
    body = load_briefing(sub)
    assert body is not None
    assert "repo-rules: run the gate" in body
    assert "[instruction file skipped: not UTF-8 text]" in body


def test_context_line_reports_the_skipped_file(tmp_path: Path, monkeypatch) -> None:
    sub = _repo(tmp_path)
    monkeypatch.chdir(sub)
    system = f"system\n<repo_briefing>\n{load_briefing(sub)}\n</repo_briefing>"
    _block, files = instruction_files(system, lambda text: len(text) // 4)
    rows = {row["name"]: row for row in files}
    assert rows["CLAUDE.md"]["skipped"] == "not UTF-8 text"
    assert "skipped" not in rows["AGENTS.md"]
    note = _instruction_files_note(files)
    assert "CLAUDE.md skipped (not UTF-8 text)" in note
    assert "AGENTS.md ~" in note
