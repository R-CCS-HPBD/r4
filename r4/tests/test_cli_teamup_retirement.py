"""ADR-127 D-5: the generic chat teamup entry point is retired."""

from __future__ import annotations

from argparse import Namespace
from unittest.mock import patch

import pytest


def test_chat_teamup_is_retired(capsys):
    from r4.cli import cmd_chat

    args = Namespace(teamup=True, companion=False)
    with (
        patch("r4.client.Client") as client_cls,
        patch("r4.teamup.session.TeamupSession") as session_cls,
        pytest.raises(SystemExit) as exc_info,
    ):
        cmd_chat(args)

    assert exc_info.value.code == 1
    err = capsys.readouterr().err
    assert "r4 chat --teamup" in err
    assert "retired" in err
    assert "typed background sub-agents" in err
    assert "r4 team plan" in err
    client_cls.assert_not_called()
    session_cls.assert_not_called()


def test_chat_teamup_is_retired_before_preflight(capsys):
    from r4._cli.chat import ChatCommand

    args = Namespace(teamup=True, companion=False)
    with (
        patch("r4._cli._helpers._preflight_check") as preflight,
        patch("r4.client.Client") as client_cls,
        patch("r4.teamup.session.TeamupSession") as session_cls,
        pytest.raises(SystemExit) as exc_info,
    ):
        ChatCommand().handle(args)

    assert exc_info.value.code == 1
    assert "r4 chat --teamup" in capsys.readouterr().err
    preflight.assert_not_called()
    client_cls.assert_not_called()
    session_cls.assert_not_called()
