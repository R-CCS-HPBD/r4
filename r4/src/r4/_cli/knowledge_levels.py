"""``r4 knowledge merge|discard LEVEL`` (ADR-108 D-5).

What a loop, a team run or a worktree proposed, moved to the level above or
archived. ``r4 worktree merge`` and ``remove`` do this with the branch; these
commands do it alone: for a level without a worktree, and to repeat the step,
also after the worktree is gone.
"""

from __future__ import annotations

import sys
from argparse import Namespace
from dataclasses import replace
from typing import Any, List

from ..level_knowledge import Decision, Outcome, decide, discard_reason


def register_levels(sub: Any) -> None:
    """Add ``merge`` and ``discard`` to the ``r4 knowledge`` subparsers."""
    merge = sub.add_parser("merge", help="Move what a work level proposed to the level above")
    drop = sub.add_parser("discard", help="Archive what a work level proposed")
    for parser in (merge, drop):
        parser.add_argument("level", help="The level's path (r4 knowledge ls --long shows it)")
        parser.add_argument("--project", "-p", default=None, help="Project (default: the current)")
    merge.add_argument(
        "--include-beneath",
        action="store_true",
        help="Also what the levels beneath it proposed (discard always takes those)",
    )
    drop.add_argument("--reason", default="", help="Why; kept with the decision")


def handle_merge(args: Namespace) -> int:
    return _decide(args, Decision("merge", args.level, include_beneath=args.include_beneath))


def handle_discard(args: Namespace) -> int:
    default = f"work level {args.level} was discarded"
    reason = args.reason or ask_reason(default)
    return _decide(args, Decision("discard", args.level, reason=discard_reason(reason, default)))


def _decide(args: Namespace, decision: Decision) -> int:
    from .knowledge import _resolve_project_arg

    if not _resolve_project_arg(args):
        return 1
    outcome = decide_asking(replace(decision, project=args.project))
    print_outcomes([outcome])
    return 0 if outcome.ok else 1


def person_is_there() -> bool:
    """A question would reach the person: a terminal, not the assistant's shell."""
    from ..actor import is_agent

    return sys.stdin.isatty() and sys.stdout.isatty() and not is_agent()


def ask_reason(default: str) -> str:
    """The person's reason; "" without a terminal or with only Enter."""
    if not person_is_there():
        return ""
    try:
        return input(f"Why is its knowledge discarded? [{default}] ")
    except EOFError:
        return ""


def decide_asking(decision: Decision) -> Outcome:
    """Decide; when levels beneath hold proposals, ask the person about them."""
    outcome = decide(decision)
    if not outcome.beneath or not person_is_there():
        return outcome
    print(outcome.lines[0], file=sys.stderr)
    if not _confirmed("Move those too? [y/N] "):
        return replace(outcome, lines=outcome.lines[1:])
    return decide(replace(decision, include_beneath=True))


def _confirmed(prompt: str) -> bool:
    """Ctrl-C is a no here: git is done, and the way to repeat is still told."""
    from .knowledge import _confirm

    try:
        return _confirm(prompt)
    except KeyboardInterrupt:
        print(file=sys.stderr)
        return False


def print_outcomes(outcomes: List[Outcome]) -> None:
    """Done on stdout, not done on stderr."""
    for outcome in outcomes:
        for line in outcome.lines:
            print(line, file=sys.stdout if outcome.ok else sys.stderr)
