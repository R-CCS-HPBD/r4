"""``r4 hpc sweep`` (ADR-141 D-6, slice 5): several toolchains of one build.

    r4 hpc sweep <workflow>[@version] --site S --partition P --system cmake|make
        [the options of r4 hpc build, for the base build]
        --variant 'LABEL:key=value;key=value' --variant ...   (2 to 16)
    r4 hpc sweep show <workflow> <sweep_id> [--site S] [--json]
    r4 hpc sweep list <workflow> [--site S] [--json]

A variant is the base build with some toolchain keys replaced. ``LABEL`` is
1 to 32 of ``[A-Za-z0-9._+-]`` and starts with a letter or a digit. After
the first ``:`` come ``key=value`` parts, separated by ``;``. A value ends at
the next ``;`` only, so it may hold ``=`` and ``,``. The keys:

    modules=a/1,b/2        the modules to load, in order (a comma list)
    cc= cxx= fc=           the C, C++ and Fortran compiler
    cflags= cxxflags= fflags= ldflags=
                           the flags of one kind, separated by spaces
    define=NAME=VALUE      one definition; write the key again for another

A key replaces the base build's value for that key whole (``cflags=-O3``
drops the base's C flags and keeps its link flags; one ``define=`` drops all
the base's definitions). A key the variant does not name is the base's.
``LABEL`` alone is the base build as it is. Quote a variant: ``;`` and
spaces mean something to the shell.

The first word decides: ``show`` and ``list`` read, anything else is a
workflow to sweep. Starting a sweep is a person's act at a terminal, with one
card and one question for all its builds, and no ``--yes``. ``show`` and
``list`` only read, and print values r4 built again from its own patterns.

:mod:`r4.hpc_sweeps` and :mod:`r4.build_receipt` do the work. This module
imports nothing from :mod:`r4._cli.hpc`: the handlers there pass in
``_site_client`` and ``_confirm``.
"""

from __future__ import annotations

import json
import re
from argparse import Namespace
from typing import Any, Callable, Optional

READ_VERBS = ("show", "list")
START_USAGE = (
    "usage: r4 hpc sweep <workflow>[@version] --site S --partition P --system cmake|make "
    "[build options] --variant LABEL:key=value;key=value ... (2 to 16 variants)"
)
SHOW_USAGE = "usage: r4 hpc sweep show <workflow> <sweep_id> [--site S] [--json]"
LIST_USAGE = "usage: r4 hpc sweep list <workflow> [--site S] [--json]"
NOT_AN_ID = "sweep_id: not a sweep id (bsw- and 24 hex digits, as `r4 hpc sweep list` prints it)"
_SWEEP_ID_RE = re.compile(r"bsw-[0-9a-f]{24}")

SiteClient = Callable[[Optional[str]], Any]


def register(sub: Any) -> None:
    """Add ``sweep`` to the ``r4 hpc`` subcommands."""
    from . import hpc_build

    sweep = sub.add_parser(
        "sweep",
        help="Sign and start 2 to 16 toolchain variants of one build; show their table",
        description=(
            "Build one registered workflow version with several toolchains: one card, "
            "one question, one signature for each build. `r4 hpc sweep show WORKFLOW "
            "SWEEP_ID` prints the table of results, `r4 hpc sweep list WORKFLOW` your "
            "sweeps. A variant is 'LABEL:key=value;key=value' with the keys modules "
            "(comma list), cc, cxx, fc, cflags, cxxflags, fflags, ldflags (separated "
            "by spaces) and define (NAME=VALUE; repeat the key)."
        ),
    )
    sweep.add_argument(
        "words",
        nargs="+",
        metavar="WORKFLOW[@VERSION] | show WORKFLOW SWEEP_ID | list WORKFLOW",
        help="The workflow to sweep, or show/list to read",
    )
    hpc_build.add_options(sweep, required=False)
    sweep.add_argument(
        "--variant",
        action="append",
        default=[],
        metavar="LABEL:key=value;...",
        help="One variant of the base build (repeatable, 2 to 16)",
    )
    sweep.add_argument(
        "--json", "-j", action="store_true", dest="as_json", help="show, list: print JSON"
    )


def is_read(args: Namespace) -> bool:
    """Whether the command only reads: its first word is ``show`` or ``list``."""
    return args.words[0] in READ_VERBS


# ── starting a sweep ────────────────────────────────────────────────────────


def _usage(text: str) -> Any:
    from ..hpc_signing import HpcSigningError

    return HpcSigningError(text)


def variants_from(args: Namespace) -> tuple[Any, ...]:
    """Every ``--variant`` as typed; a text r4 cannot read is refused by its
    position, before any request."""
    from ..hpc_sweeps import parse_variant

    if len(args.words) != 1 or not (args.site and args.partition and args.system):
        raise _usage(START_USAGE)
    return tuple(parse_variant(text, index) for index, text in enumerate(args.variant))


def request_from(args: Namespace, variants: tuple[Any, ...], project: Optional[str]) -> Any:
    """The typed sweep: the base build exactly as ``r4 hpc build`` reads it."""
    from ..hpc_sweeps import SweepRequest
    from . import hpc_build

    base = Namespace(**{**vars(args), "workflow": args.words[0]})
    return SweepRequest(hpc_build.request_from(base, project), variants)


def _member_line(member: dict[str, Any]) -> str:
    job = f"job {member['job_id']}" if member["job_id"] else "not queued"
    return f"  {member['label']}   build {member['build_id']}   {job}"


def _state(site: str, result: dict[str, Any]) -> str:
    if not result["complete"]:
        return f"was only partly queued at {site}"
    return "was already committed" if result["existing_sweep"] else f"started at {site}"


def result_lines(site: str, workflow: str, result: dict[str, Any]) -> list[str]:
    """What happened, in r4's own words and values."""
    mark = "✓" if result["complete"] else "✗"
    count, sweep_id = len(result["members"]), result["sweep_id"]
    lines = [f"{mark} {count} builds signed; sweep {sweep_id} {_state(site, result)}."]
    lines += [_member_line(member) for member in result["members"]]
    if result["not_queued"]:
        lines.append(
            f"✗ not queued: {', '.join(result['not_queued'])}. Every build that has a "
            "job runs and is charged."
        )
    elif not result["complete"]:
        lines.append("✗ the site answered that not every build was queued; it named none.")
    lines.append(f"  The table: r4 hpc sweep show {workflow} {sweep_id} --site {site}")
    return lines


def start(args: Namespace, site_client: SiteClient, confirm: Callable[[str], bool]) -> int:
    """``r4 hpc sweep <workflow>``: 0 once every signed build has a job, 1
    when the site queued only some. A refusal is raised for the caller's
    error boundary (nothing was signed)."""
    from .. import hpc_sweeps

    variants = variants_from(args)
    client = site_client(args.site)
    project = getattr(getattr(client, "config", None), "project_id", None)
    request = request_from(args, variants, project)
    result = hpc_sweeps.run_sweep(client, request, confirm=confirm)
    print("\n".join(result_lines(args.site, request.base.workflow, result)))
    return 0 if result["complete"] else 1


# ── reading ─────────────────────────────────────────────────────────────────


def _workflow(word: str) -> str:
    from ..hpc_intents import split_name

    return str(split_name(word)[0])


def _print(args: Namespace, view: dict[str, Any], lines: list[str]) -> int:
    if args.as_json:
        print(json.dumps(view, indent=2, ensure_ascii=False))
    else:
        print("\n".join(lines))
    return 0


def show(args: Namespace, site_client: SiteClient) -> int:
    """``r4 hpc sweep show <workflow> <sweep_id>``: the table, every value
    built again; ``--json`` carries the same values, never the served ones."""
    from .. import build_receipt

    if len(args.words) != 3:
        raise _usage(SHOW_USAGE)
    _verb, workflow, sweep_id = args.words
    if not _SWEEP_ID_RE.fullmatch(sweep_id):
        raise _usage(NOT_AN_ID)
    answer = site_client(args.site).workflow_build_sweep(_workflow(workflow), sweep_id)
    view = build_receipt.checked_sweep(answer)
    return _print(args, view, build_receipt.sweep_lines(view))


def _list_lines(view: dict[str, Any]) -> list[str]:
    rows = [
        f"{sweep['sweep_id']}   {sweep['created_at']}   {sweep['workflow_name']}@"
        f"{sweep['version']}   {', '.join(sweep['labels']) or 'unknown'}"
        for sweep in view["sweeps"]
    ]
    lines = rows or ["No sweeps of this workflow."]
    if view["unfit"]:
        lines.append(
            f"{view['unfit']} values did not fit r4's own patterns: they are left out "
            "or shown as unknown."
        )
    return lines


def list_sweeps(args: Namespace, site_client: SiteClient) -> int:
    """``r4 hpc sweep list <workflow>``: my sweeps of it, newest first."""
    from .. import build_receipt

    if len(args.words) != 2:
        raise _usage(LIST_USAGE)
    answer = site_client(args.site).workflow_build_sweeps(_workflow(args.words[1]))
    view = build_receipt.checked_sweeps(answer)
    return _print(args, view, _list_lines(view))


def read(args: Namespace, site_client: SiteClient) -> int:
    return (show if args.words[0] == "show" else list_sweeps)(args, site_client)
