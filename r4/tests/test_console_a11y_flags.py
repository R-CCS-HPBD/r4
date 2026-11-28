"""``r4 console --plain`` and the other accessibility switches (UI overhaul
plan 2026-11-24, lane UX-S7).

The switches reach the TUI as given, on both launch lanes, after the shell
flag; without them nothing is added, so the launch call is what it was and
``NO_COLOR`` / ``R4_TUI_*`` in the environment still decide in the TUI.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from r4._cli.console import (
    A11Y_FLAGS,
    ConsoleCommand,
    _launch_binary,
    _launch_dev_source,
    _tui_argv,
    a11y_argv,
    cmd_console,
)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="r4")
    ConsoleCommand().register(parser.add_subparsers(dest="command"))
    return parser


def test_the_switches_match_the_tui():
    # packages/r4-tui-v3/src/shell2/settings/types.ts A11Y_FLAGS
    assert A11Y_FLAGS == ("--plain", "--no-color", "--ascii", "--reduced-motion", "--no-mouse")


def test_parser_takes_every_switch_and_defaults_to_off():
    args = _parser().parse_args(["console"])
    assert a11y_argv(args) == []
    args = _parser().parse_args(["console", "--no-mouse", "--plain", "--ascii"])
    assert a11y_argv(args) == ["--plain", "--ascii", "--no-mouse"]
    args = _parser().parse_args(["console", *A11Y_FLAGS])
    assert a11y_argv(args) == list(A11Y_FLAGS)


def test_help_documents_the_switches():
    sub = argparse.ArgumentParser(prog="r4")
    console = ConsoleCommand().register(sub.add_subparsers(dest="command"))
    text = " ".join(console.format_help().split())
    for flag in A11Y_FLAGS:
        assert flag in text
    assert "NO_COLOR" in text


def test_tui_argv_appends_the_switches_after_the_shell():
    assert _tui_argv(["tui"], demo=False, fresh=False, a11y=()) == ["tui"]
    assert _tui_argv(["tui"], demo=True, fresh=False, shell="next", a11y=["--plain"]) == [
        "tui",
        "--demo",
        "--shell",
        "next",
        "--plain",
    ]


def test_launch_binary_passes_the_switches(tmp_path: Path):
    fake = MagicMock()
    fake.wait.return_value = 0
    with patch("r4._cli.console.subprocess.Popen", return_value=fake) as popen:
        code = _launch_binary(
            tmp_path / "r4-tui", demo=False, a11y=["--no-color"], backend="cli", env={}
        )
    assert code == 0
    assert popen.call_args.args[0] == [str(tmp_path / "r4-tui"), "--no-color"]


def test_launch_dev_source_passes_the_switches(tmp_path: Path):
    fake = MagicMock()
    fake.wait.return_value = 0
    with (
        patch("r4._cli.console._console_package_dir", return_value=tmp_path),
        patch("r4._cli.console._find_bun", return_value=str(tmp_path / "bun")),
        patch("r4._cli.console.subprocess.Popen", return_value=fake) as popen,
    ):
        code = _launch_dev_source(
            demo=False, a11y=["--plain", "--no-mouse"], backend="cli", env={"PATH": ""}
        )
    assert code == 0
    assert popen.call_args.args[0][-3:] == ["src/cli.tsx", "--plain", "--no-mouse"]


def _run_console(monkeypatch, tmp_path: Path, **args) -> dict:
    """cmd_console on the dev-source lane; returns what the launcher got."""
    got: dict = {}

    def fake_launch(**kwargs):
        got.update(kwargs)
        return 0

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("r4._cli.console.plan_console_launch", lambda: ("source", None, ""))
    monkeypatch.setattr("r4._cli.console.launch_notes", lambda *_: [])
    monkeypatch.setattr("r4._cli.console._launch_dev_source", fake_launch)
    namespace = SimpleNamespace(demo=False, offline=False, backend=None, shell=None, **args)
    assert cmd_console(namespace) == 0
    return got


def test_cmd_console_hands_the_switches_to_the_launcher(monkeypatch, tmp_path: Path):
    got = _run_console(monkeypatch, tmp_path, plain=True, reduced_motion=True)
    assert got["a11y"] == ["--plain", "--reduced-motion"]


def test_cmd_console_without_switches_launches_as_before(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("NO_COLOR", "1")
    got = _run_console(monkeypatch, tmp_path, plain=False)
    assert "a11y" not in got
    # NO_COLOR is not consumed here: the TUI reads it.
    assert got["env"]["NO_COLOR"] == "1"
    assert set(got) == {"demo", "fresh", "backend", "env"}
