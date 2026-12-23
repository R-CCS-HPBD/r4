"""ADR-128 D-1: UMRS names the model sandbox."""

import argparse
from argparse import ArgumentParser

from r4._cli.model import ModelCommand


def test_model_register_launch_profile_names_model_sandbox() -> None:
    parser = ArgumentParser(prog="r4")
    model_parser = ModelCommand().register(parser.add_subparsers(dest="command"))
    subcommands = next(
        action for action in model_parser._actions if isinstance(action, argparse._SubParsersAction)
    )
    register_parser = subcommands.choices["register"]

    help_text = " ".join(register_parser.format_help().split())

    assert "UMRS model sandbox profile to activate when serving this model" in help_text
    assert "Mini-RiVault" not in help_text
