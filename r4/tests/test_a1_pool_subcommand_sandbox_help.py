"""ADR-128 D-1: pool subcommands name the UMRS model sandbox."""

import argparse
from argparse import ArgumentParser

from r4._cli.pool import PoolCommand


def test_pool_up_and_down_help_name_model_sandbox() -> None:
    parser = ArgumentParser(prog="r4")
    pool_parser = PoolCommand().register(parser.add_subparsers(dest="command"))
    subcommands = next(
        action for action in pool_parser._actions if isinstance(action, argparse._SubParsersAction)
    )
    help_by_command = {choice.dest: choice.help for choice in subcommands._choices_actions}

    assert help_by_command["up"] == (
        "Provision all endpoints in a roster in the UMRS model sandbox"
    )
    assert help_by_command["down"] == (
        "Stop all endpoints tracked by a roster in the UMRS model sandbox"
    )
