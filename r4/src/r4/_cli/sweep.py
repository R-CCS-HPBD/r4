"""``r4 sweep`` — render parameterized sbatch job bundles from templates.

D2 moat feature. Four verbs this wave:
- ``r4 sweep templates`` — list the built-in template pack
- ``r4 sweep show``      — inspect one installed template without rendering
- ``r4 sweep render``  — expand a param grid and write per-job .sbatch files
                         plus a manifest (no cluster submission)
- ``r4 sweep preview`` — expand and render a plan in memory, without writing
                         a bundle or submitting jobs

Submission via `ExperimentRunner` stays deferred (D2b) while the cluster
budget watch is active — the node-cost stance from 2026-07-30.
"""

from __future__ import annotations

import hashlib
import json
import sys
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import Any

from ..sweep_templates import (
    RenderedJob,
    SweepTemplate,
    expand_grid,
    list_templates,
    load_template,
    render_plan,
    sample_grid,
    write_bundle,
)
from .base import CommandHandler
from .registry import command


def _template_dir(args: Namespace) -> Path | None:
    """Validate and return an explicitly supplied template directory."""
    raw_dir = getattr(args, "template_dir", None)
    if raw_dir is None:
        return None
    template_dir = Path(raw_dir)
    if not template_dir.is_dir():
        from ._helpers import _die

        _die(
            f"--template-dir is not a directory: {template_dir}",
            error_id="sweep.template_dir_invalid",
        )
    return template_dir


def _load_template(args: Namespace) -> SweepTemplate:
    template_dir = _template_dir(args)
    if template_dir is None:
        return load_template(args.template)
    try:
        return load_template(args.template, template_dir=template_dir)
    except FileNotFoundError:
        yml_candidate = template_dir / f"{args.template}.yml"
        if yml_candidate.is_file():
            return _read_template_file(yml_candidate)
    return load_template(args.template)


def _read_template_file(path: Path) -> SweepTemplate:
    """Read a template suffix not handled by the pack loader."""
    import yaml

    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return SweepTemplate.from_dict(raw, source=str(path))


def _available_templates(template_dir: Path | None) -> list[SweepTemplate]:
    """Return built-ins plus templates from an optional project directory."""
    if template_dir is None:
        return list_templates()
    templates = {template.name: template for template in list_templates()}
    project_templates = list_templates(template_dir=template_dir)
    project_names = {template.name for template in project_templates}
    for template in project_templates:
        templates[template.name] = template
    for path in sorted(template_dir.glob("*.yml")):
        try:
            template = _read_template_file(path)
        except ValueError:
            continue
        if template.name not in project_names:
            templates[template.name] = template
    return list(templates.values())


def _parse_combo_arg(raw: str | None) -> list[dict] | None:
    if raw is None:
        return None
    if raw == "-":
        raw = sys.stdin.read()
    combos = json.loads(raw)
    if isinstance(combos, dict) and "combos" in combos:
        combos = combos["combos"]
    if not isinstance(combos, list):
        raise ValueError("--combos payload must be a JSON list or {'combos': [...]} object")
    for index, combo in enumerate(combos):
        if not isinstance(combo, dict):
            raise ValueError(
                f"--combos entry {index} must be a JSON object, got {json.dumps(combo)}"
            )
    return combos


def _parse_grid_params(kvs: list[str]) -> dict[str, list[str]]:
    grid: dict[str, list[str]] = {}
    for kv in kvs or []:
        if "=" not in kv:
            raise ValueError(f"--param expects name=v1,v2,... (got {kv!r})")
        name, values = kv.split("=", 1)
        name = name.strip()
        parts = [v.strip() for v in values.split(",") if v.strip()]
        if not name or not parts:
            raise ValueError(f"--param expects non-empty name and values (got {kv!r})")
        if name in grid:
            raise ValueError(
                f"duplicate --param name {name!r}; each parameter may be specified only once"
            )
        grid[name] = parts
    return grid


def _write_bundle_or_die(
    plan: list[RenderedJob], out_dir: Path, *, template: SweepTemplate
) -> dict[str, Path]:
    from ._helpers import _die

    try:
        return write_bundle(plan, out_dir, template=template)
    except (OSError, ValueError) as exc:
        _die(str(exc), action="sweep render", error_id="sweep.render_write")
        return {}  # unreachable: _die raises SystemExit


def _render_combos(
    args: Namespace, grid: dict[str, list[str]], combos: list[dict[str, Any]] | None
) -> list[dict[str, Any]]:
    """Expand a full grid or select a bounded random sample for rendering."""
    sample_count = getattr(args, "sample", None)
    if sample_count is None:
        return expand_grid(grid=grid, combos=combos, max_jobs=args.max_jobs)
    if combos is not None:
        raise ValueError("--sample cannot be combined with --combos")
    return sample_grid(
        grid,
        sample_count,
        getattr(args, "seed", 0),
        max_jobs=args.max_jobs,
    )


def _render_plan_or_die(
    args: Namespace, *, action: str, invalid_error_id: str
) -> tuple[SweepTemplate, list[RenderedJob]]:
    """Load and render a sweep using the options shared by render and preview."""
    from ._helpers import _die

    try:
        template = _load_template(args)
    except FileNotFoundError as exc:
        _die(str(exc), action=action, error_id="sweep.template_not_found")

    try:
        combos = _parse_combo_arg(getattr(args, "combos", None))
        grid = _parse_grid_params(getattr(args, "param", []) or [])
        expanded = _render_combos(args, grid, combos)
        plan = render_plan(template, expanded, job_name_prefix=args.job_name_prefix)
    except (ValueError, FileNotFoundError) as exc:
        _die(str(exc), action=action, error_id=invalid_error_id)

    return template, plan


def _render(args: Namespace) -> int:
    template, plan = _render_plan_or_die(
        args, action="sweep render", invalid_error_id="sweep.render_invalid"
    )

    out_dir = Path(args.out)
    paths = _write_bundle_or_die(plan, out_dir, template=template)

    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "template": template.name,
                    "job_count": len(plan),
                    "jobs": [
                        {
                            "index": job.index,
                            "job_name": job.job_name,
                            "params": job.combo,
                            "script": str(paths["jobs_dir"] / f"{job.job_name}.sbatch"),
                            "sha256": hashlib.sha256(job.script.encode("utf-8")).hexdigest(),
                        }
                        for job in plan
                    ],
                    "manifest": str(paths["manifest"]),
                    "jobs_dir": str(paths["jobs_dir"]),
                }
            )
        )
        return 0

    print(f"✓ {len(plan)} job script(s) rendered → {paths['jobs_dir']}")
    print(f"  manifest: {paths['manifest']}")
    for job in plan[:5]:
        print(f"  - {job.job_name}.sbatch")
    if len(plan) > 5:
        print(f"  … {len(plan) - 5} more")
    print("\n  Next: submit the rendered jobs through the durable UMRS job path.")
    return 0


def _preview_job(job: RenderedJob) -> dict[str, Any]:
    """Return the complete, path-free representation of one rendered job."""
    return {
        "name": job.job_name,
        "params": job.combo,
        "script": job.script,
        "digest": hashlib.sha256(job.script.encode("utf-8")).hexdigest(),
    }


def _preview(args: Namespace) -> int:
    template, plan = _render_plan_or_die(
        args, action="sweep preview", invalid_error_id="sweep.preview_invalid"
    )
    jobs = [_preview_job(job) for job in plan]

    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(json.dumps({"template": template.name, "job_count": len(jobs), "jobs": jobs}))
        return 0

    print(f"Sweep preview: {template.name} ({len(jobs)} job(s)); no files written.")
    for job in jobs:
        print(f"\n{job['name']}")
        print(f"  params: {json.dumps(job['params'], sort_keys=True)}")
        print(f"  digest: {job['digest']}")
        print("  script:")
        print(job["script"])
    return 0


def _templates(args: Namespace) -> int:
    template_dir = _template_dir(args)
    templates = _available_templates(template_dir)
    # Bare `r4 sweep` lands here without the templates parser's --json.
    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                [
                    {
                        "name": t.name,
                        "description": t.description,
                        "params": t.all_param_names(),
                        "defaults": t.defaults,
                        "required_params": sorted(t.required_params()),
                    }
                    for t in sorted(templates, key=lambda template: template.name)
                ],
                sort_keys=True,
            )
        )
        return 0
    if not templates:
        print("No sweep templates installed.")
        return 0
    for t in templates:
        params = ", ".join(t.all_param_names()) or "(none)"
        print(f"  {t.name:<16} {t.description or '(no description)'}  params: {params}")
    return 0


def _show(args: Namespace) -> int:
    """Print one installed template without expanding or writing a bundle."""
    try:
        template = _load_template(args)
    except (ValueError, FileNotFoundError) as exc:
        from ._helpers import _die

        _die(str(exc), action="sweep show", error_id="sweep.template_not_found")

    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "name": template.name,
                    "description": template.description,
                    "defaults": template.defaults,
                    "params": template.params,
                    "script": template.script,
                },
                sort_keys=True,
            )
        )
        return 0

    print(f"Template: {template.name}")
    print(f"Description: {template.description or '(no description)'}")
    print(f"Defaults: {json.dumps(template.defaults, sort_keys=True)}")
    print("Parameters:")
    for name, declaration in template.params.items():
        print(f"  {name}: {json.dumps(declaration, sort_keys=True)}")
    print("Script:")
    print(template.script)
    return 0


def _add_plan_options(parser: ArgumentParser) -> None:
    """Register the expansion and rendering options shared by render and preview."""
    parser.add_argument("template", help="Template name (see `r4 sweep templates`)")
    _add_template_dir_option(parser)
    parser.add_argument(
        "--param",
        "-p",
        action="append",
        metavar="NAME=v1,v2,...",
        help="Grid axis; repeat to add axes (cartesian product)",
    )
    parser.add_argument(
        "--combos",
        metavar="JSON|-",
        help="Explicit combo list as JSON (or '-' for stdin); overrides --param grid",
    )
    parser.add_argument(
        "--max-jobs", type=int, default=256, help="Safety cap on expanded combos (default 256)"
    )
    parser.add_argument(
        "--sample",
        type=int,
        default=None,
        metavar="N",
        help="Render N distinct seeded random grid combinations",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=0,
        help="Seed for --sample (default 0)",
    )
    parser.add_argument(
        "--job-name-prefix",
        default="r4sweep",
        help="Prefix for generated job names (default r4sweep)",
    )


def _add_template_dir_option(parser: ArgumentParser) -> None:
    parser.add_argument(
        "--template-dir",
        metavar="DIR",
        help="Read sweep templates from this project directory",
    )


@command
class SweepCommand(CommandHandler):
    """``r4 sweep`` — parameterized sbatch bundles from templates."""

    name = "sweep"
    help = "Render parameterized sbatch job bundles from sweep templates"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(self.name, help=self.help)
        sub = p.add_subparsers(dest="sweep_action", metavar="<action>")
        sub.required = False

        tpl = sub.add_parser("templates", help="List installed sweep templates")
        _add_template_dir_option(tpl)
        tpl.add_argument("--json", "-j", action="store_true")

        show = sub.add_parser("show", help="Show an installed template without rendering")
        show.add_argument("template", help="Template name (see `r4 sweep templates`)")
        _add_template_dir_option(show)
        show.add_argument("--json", "-j", action="store_true")

        rnd = sub.add_parser("render", help="Render per-job .sbatch scripts")
        _add_plan_options(rnd)
        rnd.add_argument(
            "--out", required=True, help="Output dir for the rendered bundle (required)"
        )
        rnd.add_argument("--json", "-j", action="store_true")

        preview = sub.add_parser("preview", help="Preview rendered jobs without writing files")
        _add_plan_options(preview)
        preview.add_argument(
            "--out",
            help="Optional render-compatible destination; preview never writes it",
        )
        preview.add_argument("--json", "-j", action="store_true")
        return p

    def handle(self, args: Namespace) -> int:
        action = getattr(args, "sweep_action", None)
        if action == "render":
            return _render(args)
        if action == "preview":
            return _preview(args)
        if action == "show":
            return _show(args)
        if action == "templates" or action is None:
            return _templates(args)
        from ._helpers import _die

        _die(f"unknown sweep action: {action}", error_id="sweep.action_unknown")
        return 1
