"""``r4 web`` is a registered command (lane UX-W3, integration item 2)."""

from __future__ import annotations

from pathlib import Path

import pytest

from r4._cli.web import STATIC_ENV, _static_root


def test_web_is_in_every_cli_table() -> None:
    from r4.cli import _DISPATCH_MODULES, _PRE_REGISTER_COMMANDS, _PRE_REGISTER_MODULES

    assert "web" in _DISPATCH_MODULES
    assert "web" in _PRE_REGISTER_MODULES
    assert "web" in _PRE_REGISTER_COMMANDS


def test_web_help_parses(capsys: pytest.CaptureFixture[str]) -> None:
    from r4.cli import _build_parser

    with pytest.raises(SystemExit) as exc:
        _build_parser().parse_args(["web", "--help"])
    assert exc.value.code == 0
    out = capsys.readouterr().out
    assert "127.0.0.1" in out
    assert "--static" in out


def test_web_arguments_parse() -> None:
    from r4.cli import _build_parser

    args = _build_parser().parse_args(["web", "--port", "8123", "--static", "dist"])
    assert (args.port, args.static, args.fs_root) == (8123, "dist", None)


def test_static_root_prefers_the_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(STATIC_ENV, "/from-env")
    assert _static_root("/from-flag") == Path("/from-flag")
    assert _static_root(None) == Path("/from-env")
    monkeypatch.delenv(STATIC_ENV)
    assert _static_root(None) is None
