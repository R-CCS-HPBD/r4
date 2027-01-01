"""``r4 worktree`` — the work-level git worktrees (ADR-108 D-2).

``list`` shows every registered worktree of the current repository with its
parent, owner, branch and whether it has changes. ``create`` makes one, based
on the current worktree's state when run inside one. ``merge`` merges one's
branch, then passes on the knowledge that loops and team runs proposed in it
(ADR-108 D-5). ``remove`` removes one (``--discard`` when it has changes) and
archives that knowledge. ``clean`` removes every unchanged,
childless worktree. In the console, ``/worktree`` enters and leaves them.
"""

from __future__ import annotations

import json
import os
import sys
from argparse import ArgumentParser, Namespace, RawDescriptionHelpFormatter, _SubParsersAction
from dataclasses import asdict
from typing import Any

from .base import CommandHandler
from .registry import command


@command
class WorktreeCommand(CommandHandler):
    """``r4 worktree list|create|merge|remove|clean``."""

    name = "worktree"
    help = "Isolated git worktrees for sessions, teams and loops (ADR-108)"

    def register(self, subparsers: _SubParsersAction[ArgumentParser]) -> ArgumentParser:
        parser = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Each worktree lives at .r4/worktrees/<name> on branch r4/<name>.\n"
                "Made inside a worktree, it starts from that worktree's state\n"
                "(uncommitted work included); otherwise from HEAD, or the\n"
                "default branch with --base default. Your checkout is never touched."
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        parser.add_argument("--json", "-j", action="store_true", dest="as_json")
        sub = parser.add_subparsers(dest="worktree_action", metavar="action")
        sub.add_parser("list", help="List worktrees, their parents and changes")
        make = sub.add_parser("create", help="Create a worktree")
        make.add_argument("name")
        make.add_argument("--base", choices=["head", "default"], default="head")
        merge = sub.add_parser(
            "merge",
            help="Merge a worktree's branch, then the knowledge proposed in it",
            description=(
                "Merges branch r4/<name> into the checkout you are in (a worktree made\n"
                "from another one: into that one), then moves the knowledge proposed in\n"
                "it. Git hooks do not run: if you need them, merge with git yourself and\n"
                "run this afterwards. It can be repeated."
            ),
            formatter_class=RawDescriptionHelpFormatter,
        )
        merge.add_argument("name")
        drop = sub.add_parser("remove", help="Remove a worktree and its branch")
        drop.add_argument("name")
        drop.add_argument("--discard", action="store_true", help="Also when it has changes")
        drop.add_argument("--reason", default="", help="Why; its knowledge is archived with it")
        clean_parser = sub.add_parser(
            "clean", help="Remove every unchanged worktree without children"
        )
        clean_parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Report the worktrees that would be removed without removing them",
        )
        return parser

    def handle(self, args: Namespace) -> int:
        from r4.worktrees import WorkspaceError

        action = getattr(args, "worktree_action", None) or "list"
        handler = _HANDLERS.get(action)
        if handler is None:
            print("Usage: r4 worktree list|create|merge|remove|clean", file=sys.stderr)
            return 2
        try:
            result = handler(args)
        except WorkspaceError as exc:
            print(f"✗ worktree: {exc.detail} ({exc.code})", file=sys.stderr)
            return 1
        _print(result, as_json=bool(getattr(args, "as_json", False)))
        return 0


def _list(_args: Namespace) -> dict[str, Any]:
    from r4.worktrees import is_changed, list_worktrees

    rows = [{**w.record(), "changed": is_changed(w)} for w in list_worktrees(os.getcwd())]
    return {"worktrees": rows}


def _create(args: Namespace) -> dict[str, Any]:
    from r4.worktrees import create

    wt, warning = create(os.getcwd(), args.name, owner="cli", base=args.base)
    return {"created": wt.record(), "warning": warning}


def _sender(args: Namespace) -> Any:
    """Asks the person at a terminal, except for JSON output."""
    from r4.level_knowledge import decide

    from .knowledge_levels import decide_asking

    return decide if args.as_json else decide_asking


def _merge(args: Namespace) -> dict[str, Any]:
    from r4.actor import companion_shell
    from r4.level_knowledge import merge_worktree
    from r4.worktrees import WorkspaceError

    if companion_shell():
        raise WorkspaceError(
            "person_only", "a person merges: run it in your own terminal, not the assistant's shell"
        )
    # At once: the server call and a question come after it.
    told = (lambda _line: None) if args.as_json else (lambda line: print(f"✓ {line}", flush=True))
    line, outcomes = merge_worktree(os.getcwd(), args.name, _sender(args), told)
    return {"merged": args.name, "message": line, "knowledge": [asdict(o) for o in outcomes]}


def _remove(args: Namespace) -> dict[str, Any]:
    from r4.level_knowledge import remove_worktree

    outcomes = remove_worktree(
        os.getcwd(), args.name, discard=args.discard, reason=_reason(args), send=_sender(args)
    )
    return {"removed": args.name, "knowledge": [asdict(o) for o in outcomes]}


def _reason(args: Namespace) -> str:
    """``--reason``, else the person's answer when knowledge is discarded."""
    from r4.level_knowledge import wants_reason

    from .knowledge_levels import ask_reason

    if args.reason or args.as_json or not args.discard or not wants_reason(os.getcwd(), args.name):
        return str(args.reason)
    return ask_reason(f"worktree {args.name} was discarded")


def _clean(args: Namespace) -> dict[str, Any]:
    from r4.worktrees import clean, current

    here = current(os.getcwd())
    keep = frozenset({here.id}) if here else frozenset()
    if not getattr(args, "dry_run", False):
        return {"cleaned": clean(os.getcwd(), keep=keep)}
    return {
        "cleaned": clean(os.getcwd(), keep=keep, dry_run=True),
        "dry_run": True,
    }


_HANDLERS = {
    "list": _list,
    "create": _create,
    "merge": _merge,
    "remove": _remove,
    "clean": _clean,
}


def _print(result: dict[str, Any], *, as_json: bool) -> None:
    if as_json:
        print(json.dumps(result, indent=2, default=str))
        return
    from r4.level_knowledge import Outcome

    from .knowledge_levels import print_outcomes

    for line in _lines(result):
        print(line)
    print_outcomes([Outcome(**row) for row in result.get("knowledge") or []])


def _lines(result: dict[str, Any]) -> list[str]:
    if "worktrees" in result:
        rows = result["worktrees"]
        if not rows:
            return ["no worktrees (r4 worktree create <name>, or /worktree <name> in the console)"]
        return [_row_line(r) for r in rows]
    if "created" in result:
        wt = result["created"]
        lines = [f"✓ worktree {wt['id']} at {wt['path']} (branch {wt['branch']})"]
        return lines + ([f"  warning: {result['warning']}"] if result.get("warning") else [])
    if "merged" in result:
        return []  # said when git had merged
    if "removed" in result:
        return [f"✓ removed worktree {result['removed']}"]
    return _clean_lines(result)


def _clean_lines(result: dict[str, Any]) -> list[str]:
    cleaned = result.get("cleaned") or []
    verb = "Would remove" if result.get("dry_run") else "✓ removed"
    suffix = f": {', '.join(cleaned)}" if cleaned else ""
    return [f"{verb} {len(cleaned)} unchanged worktree(s){suffix}"]


def _row_line(row: dict[str, Any]) -> str:
    parent = f" ← {row['parent']}" if row.get("parent") else ""
    state = "changed" if row.get("changed") else "clean"
    return f"  {row['id']}{parent}  {row['branch']}  {state}  {row['path']}"
