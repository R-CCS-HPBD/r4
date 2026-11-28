"""``r4 console --shell``: the console shell flag (UI overhaul plan
2026-11-24, UI-D1; lane UX-S1).

``classic`` is the default shell. ``next`` starts the rewritten shell
(packages/r4-tui-v3/src/shell2). The flag reaches the TUI as ``--shell
<name>`` on both launch lanes; without it nothing is added, so
``R4_TUI_SHELL`` in the environment still decides.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from r4._cli.console import (
    CONSOLE_SHELLS,
    ConsoleCommand,
    _launch_binary,
    _launch_dev_source,
    _tui_argv,
    cmd_console,
)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="r4")
    ConsoleCommand().register(parser.add_subparsers(dest="command"))
    return parser


def test_parser_takes_the_shell_and_defaults_to_none():
    assert _parser().parse_args(["console"]).shell is None
    assert _parser().parse_args(["console", "--shell", "next"]).shell == "next"
    assert _parser().parse_args(["console", "--shell", "classic"]).shell == "classic"
    assert CONSOLE_SHELLS == ("classic", "next")


def test_parser_refuses_an_unknown_shell(capsys):
    with pytest.raises(SystemExit) as exc:
        _parser().parse_args(["console", "--shell", "nxt"])
    assert exc.value.code == 2
    assert "invalid choice: 'nxt'" in capsys.readouterr().err


def test_help_documents_the_flag_and_the_variable():
    sub = argparse.ArgumentParser(prog="r4")
    console = ConsoleCommand().register(sub.add_subparsers(dest="command"))
    text = " ".join(console.format_help().split())
    assert "--shell {classic,next}" in text
    assert "R4_TUI_SHELL" in text


def test_tui_argv_adds_the_shell_only_when_given():
    assert _tui_argv(["tui"], demo=False, fresh=False) == ["tui"]
    assert _tui_argv(["tui"], demo=False, fresh=False, shell=None) == ["tui"]
    assert _tui_argv(["tui"], demo=True, fresh=True, shell="next") == [
        "tui",
        "--demo",
        "--fresh",
        "--shell",
        "next",
    ]


def test_launch_binary_passes_the_shell(tmp_path: Path):
    fake = MagicMock()
    fake.wait.return_value = 0
    with patch("r4._cli.console.subprocess.Popen", return_value=fake) as popen:
        code = _launch_binary(tmp_path / "r4-tui", demo=False, shell="next", backend="cli", env={})
    assert code == 0
    assert popen.call_args.args[0] == [str(tmp_path / "r4-tui"), "--shell", "next"]


def test_launch_dev_source_passes_the_shell(tmp_path: Path):
    fake = MagicMock()
    fake.wait.return_value = 0
    with (
        patch("r4._cli.console._console_package_dir", return_value=tmp_path),
        patch("r4._cli.console._find_bun", return_value=str(tmp_path / "bun")),
        patch("r4._cli.console.subprocess.Popen", return_value=fake) as popen,
    ):
        code = _launch_dev_source(demo=False, shell="next", backend="cli", env={"PATH": ""})
    assert code == 0
    assert popen.call_args.args[0][-3:] == ["src/cli.tsx", "--shell", "next"]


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
    namespace = SimpleNamespace(demo=False, offline=False, backend=None, **args)
    assert cmd_console(namespace) == 0
    return got


def test_cmd_console_hands_the_shell_to_the_launcher(monkeypatch, tmp_path: Path):
    got = _run_console(monkeypatch, tmp_path, shell="next")
    assert got["shell"] == "next"


def test_cmd_console_without_the_flag_launches_as_before(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("R4_TUI_SHELL", "next")
    got = _run_console(monkeypatch, tmp_path, shell=None)
    assert "shell" not in got
    # The variable is not consumed here: the TUI reads it.
    assert got["env"]["R4_TUI_SHELL"] == "next"
    assert set(got) == {"demo", "fresh", "backend", "env"}


def test_cmd_console_hands_the_shell_to_the_binary_lane(monkeypatch, tmp_path: Path):
    got: dict = {}

    def fake_binary(target, **kwargs):
        got.update(kwargs, target=target)
        return 0

    binary = tmp_path / "r4-tui"
    monkeypatch.setattr("r4._cli.console.plan_console_launch", lambda: ("binary", binary, ""))
    monkeypatch.setattr("r4._cli.console.launch_notes", lambda *_: [])
    monkeypatch.setattr("r4._cli.console._launch_binary", fake_binary)
    namespace = SimpleNamespace(demo=False, offline=False, backend=None, shell="next")
    assert cmd_console(namespace) == 0
    assert got["shell"] == "next"
    assert got["target"] == binary
