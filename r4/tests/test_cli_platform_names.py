"""Model-serving CLI help uses the public UMRS platform name."""

from __future__ import annotations

import argparse

from r4._cli import map as map_command


def test_model_serving_help_names_umrs_not_mini_rivault() -> None:
    from r4.cli import _build_parser

    commands = _build_parser()._lazy_subparsers_action.choices
    model_subcommands = next(
        action
        for action in commands["model"]._actions
        if isinstance(action, argparse._SubParsersAction)
    )
    surfaces = {
        "endpoint": commands["endpoint"].format_help(),
        "model register": model_subcommands.choices["register"].format_help(),
        "pool": commands["pool"].format_help(),
        "up": commands["up"].format_help(),
        "map": "\n".join(
            (
                commands["map"].format_help(),
                map_command.render_ascii([], []),
                map_command.__doc__ or "",
            )
        ),
    }

    for surface, rendered in surfaces.items():
        help_text = " ".join(rendered.split())
        assert "mini-RiVault" not in help_text, surface
        assert "UMRS model sandbox" in help_text, surface
