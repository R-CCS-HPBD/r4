"""ADR-128 D-1: UMRS names the model sandbox, not an endpoint."""

from argparse import ArgumentParser

import pytest

from r4._cli.down import DownCommand
from r4._cli.up import UpCommand


def _render_help(command) -> str:
    parser = ArgumentParser(prog="r4")
    command_parser = command.register(parser.add_subparsers(dest="command"))
    return command_parser.format_help()


@pytest.mark.parametrize(
    ("command", "description"),
    [
        (
            UpCommand(),
            "Quick shortcut to start one endpoint in the UMRS model sandbox or a guided pool.",
        ),
        (
            DownCommand(),
            "Stop an endpoint running in the UMRS model sandbox.",
        ),
    ],
    ids=["up", "down"],
)
def test_up_and_down_help_name_the_model_sandbox(command, description: str) -> None:
    help_text = _render_help(command)

    assert description in help_text
    assert "mini-RiVault endpoint" not in help_text
