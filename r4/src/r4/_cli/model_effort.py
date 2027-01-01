"""``r4 model effort``: the per-model default reasoning effort (ADR-129 D-4)."""

from __future__ import annotations

import json
import os
import sys
from argparse import Namespace, RawDescriptionHelpFormatter
from typing import Any


def register_effort_parser(sub: Any) -> None:
    """``r4 model effort set MODEL LEVEL | unset MODEL | list``."""
    effort = sub.add_parser(
        "effort",
        help="Set a model's default reasoning effort",
        description=(
            "The reasoning effort r4 sends to a model when nothing else is asked.\n"
            "--effort wins over it; it wins over R4_COMPANION_REASONING_EFFORT."
        ),
        epilog=(
            "Examples:\n"
            "  r4 model effort set kimi-k3 high --source my-gateway\n"
            "  r4 model effort set kimi-k3 default    # send none, whatever the environment says\n"
            "  r4 model effort unset kimi-k3 --source my-gateway\n"
            "  r4 model effort list"
        ),
        formatter_class=RawDescriptionHelpFormatter,
    )
    verbs = effort.add_subparsers(dest="effort_action", metavar="{set,unset,list}", required=True)
    pin = verbs.add_parser("set", help="Store a default, checked against the model's catalog")
    unpin = verbs.add_parser("unset", help="Remove a default")
    for parser in (pin, unpin):
        parser.add_argument("name", metavar="MODEL", help="Model name, or MODEL@SOURCE")
        parser.add_argument(
            "--source",
            "-S",
            dest="scale_source",
            metavar="NAME",
            help="Only on this registered source (default: on every source)",
        )
    pin.add_argument("level", metavar="LEVEL", help="A level the model lists; 'default' sends none")
    listed = verbs.add_parser("list", help="Show the stored defaults")
    listed.add_argument("--json", "-j", action="store_true", dest="as_json", help="Output as JSON")


def _error(message: str) -> int:
    print(f"error: {message}", file=sys.stderr)
    return 2


def _set(args: Namespace, model: str, source: str | None) -> int:
    from ..client import Client
    from ..errors import R4Error
    from ..model_effort import EffortRefused, set_effort

    try:
        key, notice = set_effort(Client(), model, args.level, source)
    except (EffortRefused, R4Error) as exc:
        return _error(str(exc))
    if notice:
        print(f"note: {notice}", file=sys.stderr)
    print(f"Default reasoning effort of {key}: {args.level.strip()}.")
    return 0


def _unset(_args: Namespace, model: str, source: str | None) -> int:
    from ..model_effort import unset_effort
    from ..model_scale import scale_key

    key = scale_key(model, source)
    if not unset_effort(model, source):
        print(f"No default reasoning effort for {key}.", file=sys.stderr)
        return 1
    print(f"Removed the default reasoning effort of {key}.")
    return 0


def _list(args: Namespace) -> int:
    from ..model_effort import EFFORT_ENV, efforts_path, load_efforts
    from ..model_scale import display_text as shown

    efforts, env = load_efforts(), os.environ.get(EFFORT_ENV, "").strip()
    if args.as_json:
        print(json.dumps({"efforts": efforts, "environment": env or None}, indent=2))
        return 0
    print(f"Defaults ({efforts_path()}):")
    for key, value in sorted(efforts.items()):
        print(f"  {shown(key):<40} {shown(value)}")
    print(f"Every other model ({EFFORT_ENV}): {shown(env) or '-'}")
    return 0


def cmd_model_effort(args: Namespace, _client: Any) -> int:
    """Run one ``r4 model effort`` verb."""
    from .model import _SCALE_SOURCE_CLASH, _scale_pin_target

    if args.effort_action == "list":
        return _list(args)
    pin = _scale_pin_target(args, args.name)
    if pin is None:
        return _error(_SCALE_SOURCE_CLASH)
    return {"set": _set, "unset": _unset}[args.effort_action](args, *pin)
