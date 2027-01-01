"""``r4 hpc build`` (ADR-141 slice 4, gate v6): sign and start one native build.

    r4 hpc build <workflow>[@version] --site S --partition P --system cmake|make
        [--project P] [--source-dir DIR] [--module M]... [--cc NAME] [--cxx NAME]
        [--fc NAME] [--cflag=F]... [--cxxflag=F]... [--fflag=F]... [--ldflag=F]...
        [--define NAME=VALUE]... [--target T]... [--no-install]
        [--cpus N] [--mem M] [--time SECONDS]

The build compiles the source tree of a registered workflow version under the
person's own account, inside the namespace their gate makes. r4 shows what is
signed and asks; there is no ``--yes``. A flag begins with ``-``, so it is
written with ``=``: ``--cflag=-O2``.

:mod:`r4.hpc_builds` does the work; this module reads the command line and
prints the result. It imports nothing from :mod:`r4._cli.hpc`: the handler
there passes in ``_site_client`` and ``_confirm``.
"""

from __future__ import annotations

from argparse import Namespace
from typing import Any, Callable, Optional

SYSTEMS = ("cmake", "make")
#: ``(option, key of the message)`` for the compilers and the flag lists.
COMPILER_OPTIONS = (("cc", "c"), ("cxx", "cxx"), ("fc", "fortran"))
FLAG_OPTIONS = (("cflag", "c"), ("cxxflag", "cxx"), ("fflag", "fortran"), ("ldflag", "ld"))

SiteClient = Callable[[Optional[str]], Any]


def _repeatable(parser: Any, option: str, metavar: str, text: str) -> None:
    parser.add_argument(
        f"--{option}", action="append", default=[], metavar=metavar, help=f"{text} (repeatable)"
    )


def add_options(build: Any, *, required: bool = True) -> None:
    """The options of one build. ``r4 hpc sweep`` takes the same ones for its
    base build and checks the three required ones itself (``required`` is
    False there: its ``show`` and ``list`` need none of them)."""
    build.add_argument("--site", required=required, help="Site name (`r4 hpc sites`)")
    build.add_argument("--project", default=None, help="Project (default: the active project)")
    build.add_argument("--partition", required=required, help="A build partition of the site")
    build.add_argument("--system", required=required, choices=SYSTEMS, help="The build system")
    build.add_argument("--source-dir", default=".", metavar="DIR", help="Directory to build")
    _repeatable(build, "module", "NAME/VERSION", "A module to load, in order")
    for option, key in COMPILER_OPTIONS:
        build.add_argument(f"--{option}", default="", metavar="NAME", help=f"The {key} compiler")
    for option, key in FLAG_OPTIONS:
        _repeatable(build, option, "FLAG", f"A {key} flag, written --{option}=FLAG")
    _repeatable(build, "define", "NAME=VALUE", "A definition for the build system")
    _repeatable(build, "target", "TARGET", "A build target")
    build.add_argument("--no-install", action="store_true", help="Do not run the install step")
    build.add_argument("--cpus", type=int, default=None, help="CPUs (default: the site's)")
    build.add_argument("--mem", default=None, help="Memory, as Slurm writes it (default: none)")
    build.add_argument("--time", type=int, default=None, metavar="SECONDS", help="Time limit")


def register(sub: Any) -> None:
    """Add ``build`` to the ``r4 hpc`` subcommands."""
    build = sub.add_parser(
        "build",
        help="Sign and start a build of a workflow version's source (at a terminal)",
        description=(
            "Build the source tree of a registered workflow version under your own "
            "HPC account. r4 shows what you sign and asks; a flag is written with "
            "'=': --cflag=-O2."
        ),
    )
    build.add_argument("workflow", metavar="WORKFLOW[@VERSION]", help="A registered workflow")
    add_options(build)


def request_from(args: Namespace, project: Optional[str]) -> Any:
    """The typed request, exactly as written on the command line; *project*
    is the active project, used when ``--project`` names none."""
    from ..hpc_builds import BuildRequest, parse_define
    from ..hpc_intents import split_name

    workflow, version = split_name(args.workflow)
    return BuildRequest(
        workflow=workflow,
        version=version,
        site=args.site,
        project=args.project or project or "",
        partition=args.partition,
        system=args.system,
        source_dir=args.source_dir,
        modules=tuple(args.module),
        compilers={key: getattr(args, option) for option, key in COMPILER_OPTIONS},
        flags={key: tuple(getattr(args, option)) for option, key in FLAG_OPTIONS},
        defines=tuple(parse_define(text) for text in args.define),
        targets=tuple(args.target),
        install=not args.no_install,
        cpus=args.cpus,
        mem=args.mem,
        time=args.time,
    )


def result_lines(site: str, result: dict[str, Any]) -> list[str]:
    """What happened, in r4's own words (the job id fits r4's pattern or is
    ``unknown``)."""
    job = result["job_id"]
    started = (
        f"this plan was already committed: its job is {job}"
        if result["existing_build"]
        else f"job {job} started at {site}"
    )
    return [
        f"✓ build {result['build_id']} signed; {started}.",
        f"  When it ends, read what was signed, recorded and reported: r4 job receipt {job}",
    ]


def run(args: Namespace, site_client: SiteClient, confirm: Callable[[str], bool]) -> int:
    """``r4 hpc build``: 0 once the signed build was committed. A refusal is
    raised for the caller's error boundary (nothing was signed)."""
    from .. import hpc_builds

    client = site_client(args.site)
    project = getattr(getattr(client, "config", None), "project_id", None)
    result = hpc_builds.run_build(client, request_from(args, project), confirm=confirm)
    print("\n".join(result_lines(args.site, result)))
    return 0
