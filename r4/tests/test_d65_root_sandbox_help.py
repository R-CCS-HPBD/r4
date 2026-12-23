"""D-65/A1: root help distinguishes local containment from model sandboxes."""

from __future__ import annotations


def test_root_sandbox_help_distinguishes_local_os_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    action = next(action for action in parser._actions if "--sandbox" in action.option_strings)
    help_text = " ".join(action.help.split())

    assert "local OS containment" in help_text
    assert "agent-started tools" in help_text
    assert "not a mini-RiVault model-sandbox profile" in help_text
