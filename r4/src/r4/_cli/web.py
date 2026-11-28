"""``r4 web`` — the web console on this machine (lane UX-W3, plan UI-D4/UI-D6).

Starts a small HTTP server on 127.0.0.1 that serves the web app and the
hosted session routes over a local bridge process, one per session. The
launch URL carries a one-time token; it is printed once and exchanged for a
cookie on the first visit. The work is in ``r4.web_local``.
"""

from __future__ import annotations

import os
import sys
from argparse import ArgumentParser, Namespace, RawDescriptionHelpFormatter, _SubParsersAction
from pathlib import Path

from .base import CommandHandler
from .registry import command

STATIC_ENV = "R4_WEB_STATIC"


def _static_root(value: str | None) -> Path | None:
    """``--static``, else ``R4_WEB_STATIC``; None (placeholder page) when neither."""
    chosen = value or os.environ.get(STATIC_ENV, "")
    return Path(chosen).expanduser() if chosen else None


@command
class WebCommand(CommandHandler):
    """``r4 web [--port N] [--static DIR] [--fs-root DIR]``."""

    name = "web"
    help = "Open the web console on this machine (127.0.0.1 only)"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Serve the web console on 127.0.0.1 over a local bridge.\n"
                "The printed URL carries a one-time launch token; open it in\n"
                "your browser. Nothing listens on other addresses.\n"
                f"Environment: {STATIC_ENV} (the built web app directory)."
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        parser.add_argument("--port", type=int, default=0, help="Port (default: a free one)")
        parser.add_argument("--static", default=None, help="Directory of the built web app")
        parser.add_argument(
            "--fs-root",
            dest="fs_root",
            default=None,
            help="Workspace of the sessions (default: cwd)",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        from r4.web_local import auth
        from r4.web_local.hub import LocalHub
        from r4.web_local.process import spawn_bridge
        from r4.web_local.server import launch_url, make_server

        fs_root = str(Path(args.fs_root or os.getcwd()).resolve())
        hub = LocalHub(spawn_bridge(fs_root))
        server = make_server(
            hub, token=auth.new_token(), port=int(args.port), static_root=_static_root(args.static)
        )
        print(f"r4 web: open {launch_url(server)}", flush=True)
        print("  The link works once per browser; keep it private. Ctrl+C stops.", file=sys.stderr)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.stopping.set()
            server.server_close()
            hub.close_all()
        return 0
