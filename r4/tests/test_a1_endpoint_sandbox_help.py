"""ADR-128 A1: endpoint help uses the public UMRS model sandbox name."""

from __future__ import annotations

import argparse


def test_mini_rivault_help_names_the_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    endpoint_parser = parser._lazy_subparsers_action.choices["endpoint"]
    subcommands = next(
        action
        for action in endpoint_parser._actions
        if isinstance(action, argparse._SubParsersAction)
    )
    up_help = next(choice.help for choice in subcommands._choices_actions if choice.dest == "up")

    assert endpoint_parser.description == (
        "Provision, inspect, and stop endpoints in the UMRS model sandbox."
    )
    assert up_help == "Provision an endpoint in the UMRS model sandbox"
