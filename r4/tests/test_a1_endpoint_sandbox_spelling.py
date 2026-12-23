"""ADR-128 A1: endpoint help uses the public UMRS model sandbox name."""

import argparse
from argparse import ArgumentParser

from r4._cli.endpoint import EndpointCommand


def test_endpoint_help_uses_canonical_mini_rivault_spelling() -> None:
    command = EndpointCommand()
    parser = ArgumentParser(prog="r4")
    endpoint_parser = command.register(parser.add_subparsers(dest="command"))

    top_level_help = " ".join(parser.format_help().split())
    endpoint_help = " ".join(endpoint_parser.format_help().split())
    subcommands = next(
        action
        for action in endpoint_parser._actions
        if isinstance(action, argparse._SubParsersAction)
    )
    up_help = " ".join(subcommands.choices["up"].format_help().split())

    assert "Manage endpoints in the UMRS model sandbox" in top_level_help
    assert "UMRS model sandbox" in endpoint_help
    assert "UMRS model sandbox profile to activate" in up_help
    assert "Mini-RiVault" not in (
        top_level_help + endpoint_help + up_help + EndpointCommand.__doc__
    )
    assert "mini-RiVault" not in (top_level_help + endpoint_help + up_help)
    assert command.__doc__ == (
        "``r4 endpoint`` — Manage endpoints in the mini-RiVault model sandbox."
    )


def test_endpoint_help_names_model_sandbox_management() -> None:
    command = EndpointCommand()
    parser = ArgumentParser(prog="r4")
    command.register(parser.add_subparsers(dest="command"))

    top_level_help = " ".join(parser.format_help().split())

    assert EndpointCommand.help == "Manage endpoints in the UMRS model sandbox"
    assert EndpointCommand.help in top_level_help
    assert command.__doc__ == (
        "``r4 endpoint`` — Manage endpoints in the mini-RiVault model sandbox."
    )
