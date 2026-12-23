"""Tests for the research loop engine source inventory."""

from __future__ import annotations

from pathlib import Path

from tools import loop_engine_inventory as inventory


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _fake_tree_report(tmp_path: Path) -> tuple[str, Path]:
    _write(
        tmp_path / "umrs/src/umrs/knowledge/loop.py",
        "from fastapi import APIRouter\n"
        "router = APIRouter()\n"
        "@router.get('/loops')\n"
        "def list_loops():\n"
        "    return 'research_loops'\n",
    )
    _write(
        tmp_path / "umrs/src/umrs/migrations/0001_loops.sql",
        "CREATE TABLE IF NOT EXISTS research_loops (\n    loop_id TEXT PRIMARY KEY\n);\n",
    )
    _write(
        tmp_path / "umrs/src/umrs/api/core.py",
        "from ..knowledge import loop\n"
        "\n"
        "def load_loop():\n"
        "    from umrs.knowledge.loop import ResearchLoop\n"
        "    return ResearchLoop\n",
    )
    _write(
        tmp_path / "umrs/src/umrs/api/tests/ignored.py",
        "from umrs.knowledge.loop import ResearchLoop\n",
    )
    _write(
        tmp_path / "umrs/packages/umrs-r4/src/umrs_r4/knowledge/addon.py",
        "from umrs.knowledge.loop import ResearchLoop\n",
    )

    output = tmp_path / "inventory.md"
    assert inventory.main(["--root", str(tmp_path), "--out", str(output)]) == 0
    return output.read_text(encoding="utf-8"), output


def test_fake_tree_rows(tmp_path: Path) -> None:
    report, _ = _fake_tree_report(tmp_path)

    assert report.startswith(
        "Command: python tools/loop_engine_inventory.py --out "
        "docs/development/loop-engine-imports-2026-12-18.md\n"
    )
    assert (
        "| umrs/src/umrs/knowledge/loop.py | 5 | 1 | "
        "research_loops (umrs/src/umrs/migrations/0001_loops.sql) |"
    ) in report
    assert (
        "| umrs/src/umrs/api/core.py:1 | umrs.api.core | umrs.knowledge.loop | loop |"
    ) in report
    assert (
        "| umrs/src/umrs/api/core.py:4 | umrs.api.core | umrs.knowledge.loop | ResearchLoop |"
    ) in report
    assert (
        "| umrs/packages/umrs-r4/src/umrs_r4/knowledge/addon.py:1 | "
        "umrs_r4.knowledge.addon | umrs.knowledge.loop | ResearchLoop |"
    ) in report
    assert "ignored.py" not in report


def test_check_detects_drift(tmp_path: Path) -> None:
    report, output = _fake_tree_report(tmp_path)
    assert inventory.main(["--root", str(tmp_path), "--check", str(output)]) == 0

    output.write_text(report + "changed\n", encoding="utf-8")
    assert inventory.main(["--root", str(tmp_path), "--check", str(output)]) == 1
