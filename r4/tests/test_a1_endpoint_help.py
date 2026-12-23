"""ADR-128 A1: endpoint help uses the public UMRS model sandbox name."""

from __future__ import annotations

import argparse


def test_endpoint_help_names_umrs_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    endpoint_parser = parser._lazy_subparsers_action.choices["endpoint"]
    subcommands = next(
        action
        for action in endpoint_parser._actions
        if isinstance(action, argparse._SubParsersAction)
    )

    endpoint_help = " ".join(endpoint_parser.format_help().split())
    up_help = " ".join(subcommands.choices["up"].format_help().split())

    for help_text in (endpoint_help, up_help):
        assert "UMRS model sandbox" in help_text
        assert "mini-RiVault" not in help_text
