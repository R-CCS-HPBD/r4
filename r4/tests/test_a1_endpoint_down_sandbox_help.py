"""ADR-128 A1: endpoint down help uses the public UMRS model sandbox name."""

from __future__ import annotations

import argparse


def test_endpoint_down_help_names_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    endpoint_parser = parser._lazy_subparsers_action.choices["endpoint"]
    subcommands = next(
        action
        for action in endpoint_parser._actions
        if isinstance(action, argparse._SubParsersAction)
    )
    down_help = next(
        choice.help for choice in subcommands._choices_actions if choice.dest == "down"
    )

    assert down_help == "Stop an endpoint in the UMRS model sandbox"
