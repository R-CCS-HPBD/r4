"""ADR-128 D-1: map and MCP help name the UMRS model sandbox."""

from __future__ import annotations

import argparse

from r4._cli import map as map_command


def _hatch_parser() -> argparse.ArgumentParser:
    from r4.cli import _build_parser

    parser = _build_parser()
    mcp_parser = parser._lazy_subparsers_action.choices["mcp"]
    mcp_subcommands = next(
        action for action in mcp_parser._actions if isinstance(action, argparse._SubParsersAction)
    )
    return mcp_subcommands.choices["hatch"]


def test_map_and_hatch_help_name_model_sandbox() -> None:
    hatch_parser = _hatch_parser()

    legend = map_command.__doc__
    assert legend is not None
    assert all(
        tier in legend
        for tier in (
            "shared system-tier UMRS model sandbox",
            "project-tier UMRS model sandbox",
            "user-tier (private) UMRS model sandbox",
        )
    )
    assert "mini-rivault" not in legend

    assert hatch_parser.description is not None
    assert "mini-RiVault model sandbox" in hatch_parser.description
    assert "mini-RiVault instances" not in hatch_parser.description
    assert "mini-rivault" not in hatch_parser.description
