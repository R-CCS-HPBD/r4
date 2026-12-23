"""The selected HPC site, model source and project (ADR-135, OL-5)."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from typing import Any

from .base import CommandHandler
from .registry import command


def _current_selection() -> dict[str, str | None]:
    """Resolve the three independent selections through their existing helpers."""
    from ..source import resolve_active_platform_source, resolve_active_source
    from ._helpers import _current_project_id

    site = resolve_active_platform_source()
    model_source = resolve_active_source()
    return {
        "site": site.name if site else None,
        "model_source": model_source.name if model_source else None,
        "project": _current_project_id(),
    }


@command
class StatusCommand(CommandHandler):
    """Show the current site, model source and project without network probes."""

    name = "status"
    help = "Show the selected site, model source and project"

    def register(self, subparsers: Any) -> ArgumentParser:
        parser: ArgumentParser = subparsers.add_parser(
            self.name, help=self.help, description=self.help
        )
        parser.add_argument(
            "--json",
            "-j",
            action="store_true",
            dest="as_json",
            help="Output the same three fields as JSON",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        selection = _current_selection()
        if getattr(args, "as_json", False):
            print(json.dumps(selection, indent=2))
            return 0
        for label, key in (
            ("Site", "site"),
            ("Model source", "model_source"),
            ("Project", "project"),
        ):
            print(f"{label}: {selection[key] or '(none)'}")
        return 0
