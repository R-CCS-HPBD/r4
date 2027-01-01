"""``r4 sweep`` — render, submit and monitor parameterized sbatch job bundles.

D2 moat feature. Seven verbs:
- ``r4 sweep templates`` — list the built-in template pack
- ``r4 sweep show``      — inspect one installed template without rendering
- ``r4 sweep render``  — expand a param grid and write per-job .sbatch files
                         plus a manifest (no cluster submission)
- ``r4 sweep preview`` — expand and render a plan in memory, without writing
                         a bundle or submitting jobs
- ``r4 sweep verify``  — verify a rendered bundle without submitting jobs
- ``r4 sweep submit``  — submit a rendered manifest as durable UMRS jobs
- ``r4 sweep status``  — reconcile durable job states without changing jobs

Rendering, preview and verification stay local. Submission uses UMRS
exclusively; the client never invokes a scheduler.
"""

from __future__ import annotations

import hashlib
import json
import sys
from argparse import ArgumentParser, Namespace
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Any, cast

from .. import plan_approval
from ..client import Client
from ..script_plan import script_plan_lines, signed_plan_kind
from ..sweep_templates import (
    RenderedJob,
    SweepTemplate,
    _is_direct_sbatch_name,
    _write_text_atomic,
    expand_grid,
    list_templates,
    load_template,
    render_plan,
    sample_grid,
    write_bundle,
)
from .base import CommandHandler
from .job import _job_wait_event_status, _wait_for_job_event, _wait_timeout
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
    plan: list[RenderedJob],
    out_dir: Path,
    *,
    template: SweepTemplate,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Path]:
    from ._helpers import _die

    try:
        return write_bundle(plan, out_dir, template=template, metadata=metadata)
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


def _render_metadata(
    args: Namespace,
    grid: dict[str, list[str]],
    combos: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    """Describe the inputs needed to reproduce a rendered sweep."""
    metadata: dict[str, Any] = {
        "mode": "combos" if combos is not None else "grid",
        "max_jobs": args.max_jobs,
    }
    if getattr(args, "sample", None) is not None:
        metadata.update(
            {
                "mode": "sample",
                "seed": getattr(args, "seed", 0),
                "sample": args.sample,
                "grid": grid,
            }
        )
    elif metadata["mode"] == "combos":
        metadata["combos"] = combos
    else:
        metadata["grid"] = grid
    return metadata


def _render_plan_or_die(
    args: Namespace, *, action: str, invalid_error_id: str
) -> tuple[SweepTemplate, list[RenderedJob], dict[str, Any]]:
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

    return template, plan, _render_metadata(args, grid, combos)


def _render(args: Namespace) -> int:
    template, plan, metadata = _render_plan_or_die(
        args, action="sweep render", invalid_error_id="sweep.render_invalid"
    )

    out_dir = Path(args.out)
    paths = _write_bundle_or_die(plan, out_dir, template=template, metadata=metadata)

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
    template, plan, metadata = _render_plan_or_die(
        args, action="sweep preview", invalid_error_id="sweep.preview_invalid"
    )
    jobs = [_preview_job(job) for job in plan]

    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "template": template.name,
                    "job_count": len(jobs),
                    "jobs": jobs,
                    "render": metadata,
                }
            )
        )
        return 0

    print(f"Sweep preview: {template.name} ({len(jobs)} job(s)); no files written.")
    for job in jobs:
        print(f"\n{job['name']}")
        print(f"  params: {json.dumps(job['params'], sort_keys=True)}")
        print(f"  digest: {job['digest']}")
        print("  script:")
        print(job["script"])
    return 0


def _submission_manifest(
    manifest_path: Path, script_root: str
) -> tuple[dict[str, Any], list[tuple[dict[str, Any], str]]]:
    """Read a manifest and map its scripts onto the HPC host."""
    root = PurePosixPath(script_root)
    if not root.is_absolute():
        raise ValueError("--script-root must be an absolute path on the UMRS HPC host")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    jobs = manifest.get("jobs") if isinstance(manifest, dict) else None
    if not isinstance(jobs, list) or not jobs:
        raise ValueError("rendered manifest must contain a non-empty 'jobs' list")
    entries = [_submission_entry(entry, root, index) for index, entry in enumerate(jobs)]
    return manifest, entries


def _submission_entries(manifest_path: Path, script_root: str) -> list[tuple[dict[str, Any], str]]:
    """Read manifest entries and map their scripts onto the HPC host."""
    return _submission_manifest(manifest_path, script_root)[1]


def _submission_entry(entry: Any, root: PurePosixPath, index: int) -> tuple[dict[str, Any], str]:
    """Validate one rendered manifest entry without changing its metadata."""
    if not isinstance(entry, dict):
        raise ValueError(f"manifest job {index} must be a JSON object")
    required = ("job_name", "params", "script", "sha256")
    missing = set(required).difference(entry)
    if missing:
        raise ValueError(f"manifest job {index} is missing: {', '.join(sorted(missing))}")
    script = entry["script"]
    if (
        not isinstance(script, str)
        or not script
        or script in {".", ".."}
        or "/" in script
        or "\\" in script
    ):
        raise ValueError(f"manifest job {index} has an invalid script filename")
    result = dict(entry)
    result["name"] = entry["job_name"]
    return result, str(root / script)


def _verification_script_path(entry: Any, jobs_dir: Path) -> tuple[str, Path]:
    """Resolve one recorded script as a direct child of ``jobs_dir``."""
    script_name = entry.get("script") if isinstance(entry, dict) else None
    if not isinstance(script_name, str) or not script_name:
        raise ValueError("manifest job must contain a non-empty string 'script'")
    if not _is_direct_sbatch_name(script_name):
        raise ValueError("script path must name a direct file inside the bundle jobs directory")
    if jobs_dir.is_symlink():
        raise ValueError("bundle jobs directory must not be a symbolic link")
    script_path = jobs_dir / script_name
    if script_path.is_symlink():
        raise ValueError("recorded script must not be a symbolic link")
    try:
        bundle_dir = jobs_dir.parent.resolve()
        resolved_jobs = jobs_dir.resolve()
        resolved_jobs.relative_to(bundle_dir)
        script_path.resolve().relative_to(resolved_jobs)
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError("script path escapes the bundle jobs directory") from exc
    return script_name, script_path


def _verification_job(entry: Any, position: int, jobs_dir: Path) -> dict[str, Any]:
    """Verify one manifest job without modifying its script."""
    record = entry if isinstance(entry, dict) else {}
    result: dict[str, Any] = {
        "index": record.get("index", position),
        "job_name": str(record.get("job_name") or f"job[{position}]"),
        "script": record.get("script") if isinstance(record.get("script"), str) else None,
        "expected_sha256": record.get("sha256"),
        "actual_sha256": None,
        "ok": False,
        "errors": [],
    }
    try:
        script_name, script_path = _verification_script_path(entry, jobs_dir)
        _verify_script_file(script_path, record, result)
    except (OSError, ValueError) as exc:
        result["errors"].append({"code": "invalid_script_path", "message": str(exc)})
        return result
    result["script"] = script_name
    return result


def _verify_script_file(script_path: Path, record: dict[str, Any], result: dict[str, Any]) -> None:
    """Check file type and content, recording failures instead of raising."""
    if not script_path.is_file():
        missing = not script_path.exists() and not script_path.is_symlink()
        code = "missing_script" if missing else "not_a_file"
        message = "script is missing" if missing else "script is not a regular file"
        result["errors"].append({"code": code, "message": f"{message}: {script_path}"})
        return
    try:
        actual = hashlib.sha256(script_path.read_bytes()).hexdigest()
    except OSError as exc:
        result["errors"].append({"code": "unreadable_script", "message": str(exc)})
        return
    result["actual_sha256"] = actual
    expected = record.get("sha256")
    if not _is_sha256(expected):
        message = "manifest SHA-256 must be a 64-character hexadecimal string"
        result["errors"].append({"code": "invalid_digest", "message": message})
    elif actual != str(expected).lower():
        message = f"SHA-256 mismatch: expected {expected}, got {actual}"
        result["errors"].append({"code": "digest_mismatch", "message": message})
    result["ok"] = not result["errors"]


def _is_sha256(value: Any) -> bool:
    """Return whether a manifest digest is one complete hexadecimal SHA-256."""
    return (
        isinstance(value, str)
        and len(value) == 64
        and all(character in "0123456789abcdefABCDEF" for character in value)
    )


def _duplicate_verification_failures(
    results: list[dict[str, Any]], field: str, code: str, message: str
) -> list[dict[str, Any]]:
    """Report repeated non-empty manifest fields in deterministic order."""
    counts = Counter(
        result[field] for result in results if isinstance(result.get(field), str) and result[field]
    )
    return [
        {"code": code, field: value, "message": f"{message}: {value}"}
        for value, count in sorted(counts.items())
        if count > 1
    ]


def _verification_failures(
    results: list[dict[str, Any]], extra_scripts: list[str]
) -> list[dict[str, Any]]:
    """Flatten per-job and bundle failures for machine and text output."""
    failures = _duplicate_verification_failures(
        results, "script", "duplicate_script", "script is recorded by multiple jobs"
    )
    failures.extend(
        _duplicate_verification_failures(
            results, "job_name", "duplicate_job_name", "job_name is recorded by multiple jobs"
        )
    )
    for result in results:
        for error in result["errors"]:
            failures.append(
                {
                    "index": result["index"],
                    "job_name": result["job_name"],
                    "script": result["script"],
                    **error,
                }
            )
    failures.extend(
        {
            "code": "extra_script",
            "script": name,
            "message": f"extra script is not recorded in the manifest: {name}",
        }
        for name in extra_scripts
    )
    return failures


def _verification_payload(
    manifest_path: Path,
    results: list[dict[str, Any]],
    extra_scripts: list[str],
    failures: list[dict[str, Any]],
) -> dict[str, Any]:
    """Build the stable JSON result shared by success and failure paths."""
    return {
        "manifest": str(manifest_path),
        "ok": not failures,
        "job_count": len(results),
        "jobs": results,
        "extra_scripts": extra_scripts,
        "failures": failures,
    }


def _render_provenance_failures(
    manifest: dict[str, Any], entries: list[Any]
) -> list[dict[str, str]]:
    """Compare supported render metadata with complete job parameters."""
    if "render" not in manifest:
        return []
    render = manifest["render"]
    if not isinstance(render, dict) or render.get("mode") not in ("combos", "grid", "sample"):
        return []
    try:
        return _render_provenance_comparison(manifest, render, entries)
    except (AttributeError, TypeError, ValueError) as exc:
        return [_provenance_failure(f"Render provenance could not be recomputed: {exc}")]


def _render_provenance_comparison(
    manifest: dict[str, Any], render: dict[str, Any], entries: list[Any]
) -> list[dict[str, str]]:
    """Compare canonical expected and actual parameters in render order."""
    combinations = _render_provenance_combinations(render)
    expected = _provenance_job_params(manifest, combinations)
    actual = [entry.get("params") if isinstance(entry, dict) else None for entry in entries]
    expected_json = [_combination_json(combo) for combo in expected]
    actual_json = [_combination_json(combo) for combo in actual]
    if expected_json == actual_json:
        return []
    return [_provenance_failure(_provenance_difference(expected_json, actual_json))]


def _render_provenance_combinations(render: dict[str, Any]) -> list[dict[str, Any]]:
    """Validate and replay the bounded recorded render expansion."""
    max_jobs = render.get("max_jobs", 256)
    if type(max_jobs) is not int or max_jobs < 1:
        raise ValueError("render max_jobs must be a positive integer")
    if render.get("mode") == "sample":
        return _sampled_provenance_combinations(render, max_jobs)
    if render.get("mode") == "grid":
        grid = render.get("grid")
        if not isinstance(grid, dict):
            raise ValueError("grid render block must contain a grid object")
        return expand_grid(grid=grid, max_jobs=max_jobs)
    combos = render.get("combos")
    if not isinstance(combos, list):
        raise ValueError("combos render block must contain a combos list")
    if len(combos) > max_jobs:
        raise ValueError(f"sweep too large: {len(combos)} combos > max_jobs={max_jobs}")
    return expand_grid(combos=combos, max_jobs=max_jobs)


def _sampled_provenance_combinations(render: dict[str, Any], max_jobs: int) -> list[dict[str, Any]]:
    """Replay sampled rendering with its recorded inputs and validation bound."""
    if "max_jobs" not in render:
        raise ValueError("sample render max_jobs is required")
    seed = cast(int, render.get("seed"))
    sample = cast(int, render.get("sample"))
    grid = render.get("grid")
    if type(seed) is not int or type(sample) is not int:
        raise ValueError("sample render seed and sample must be integers")
    if not isinstance(grid, dict):
        raise ValueError("sample render grid must be an object")
    return sample_grid(grid, sample, seed=seed, max_jobs=max_jobs)


def _provenance_job_params(
    manifest: dict[str, Any], combinations: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Apply defaults with the same precedence as ``_merge_combo``."""
    template = manifest.get("template")
    if template is None:
        return combinations
    if not isinstance(template, dict):
        raise ValueError("manifest template must be an object")
    defaults = template.get("defaults", {})
    declarations = template.get("params", {})
    if not isinstance(defaults, dict) or not isinstance(declarations, dict):
        raise ValueError("manifest template defaults and params must be objects")
    declared_defaults = _declared_param_defaults(declarations)
    return [{**declared_defaults, **defaults, **combo} for combo in combinations]


def _declared_param_defaults(declarations: dict[str, Any]) -> dict[str, Any]:
    """Collect declared defaults used when template and combo omit a parameter."""
    defaults = {}
    for name, declaration in declarations.items():
        if not isinstance(declaration, dict):
            raise ValueError("manifest template parameter declarations must be objects")
        if "default" in declaration:
            defaults[name] = declaration["default"]
    return defaults


def _combination_json(combo: Any) -> str:
    """Serialize one complete parameter mapping as deterministic canonical JSON."""
    return json.dumps(combo, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _provenance_failure(message: str) -> dict[str, str]:
    """Build the stable machine-readable render provenance failure."""
    return {"code": "render_provenance_mismatch", "message": message}


def _provenance_difference(expected: list[str], actual: list[str]) -> str:
    """Describe missing, extra, or reordered combinations deterministically."""
    missing = list((Counter(expected) - Counter(actual)).elements())
    extra = list((Counter(actual) - Counter(expected)).elements())
    details = []
    if missing:
        details.append("missing parameter combinations: " + ", ".join(missing))
    if extra:
        details.append("extra parameter combinations: " + ", ".join(extra))
    if details:
        return "Render provenance mismatch: " + "; ".join(details)
    return (
        "Render provenance mismatch: parameter combinations are reordered; "
        "expected [" + ", ".join(expected) + "], got [" + ", ".join(actual) + "]"
    )


def _print_verification(payload: dict[str, Any], as_json: bool) -> None:
    """Print verification results without hiding any individual failure."""
    if as_json:
        print(json.dumps(payload, sort_keys=True))
        return
    status = "OK" if payload["ok"] else "FAILED"
    print(f"Sweep verification: {payload['manifest']}")
    print(f"Status: {status}; jobs checked: {payload['job_count']}")
    for job in payload["jobs"]:
        if job["ok"]:
            print(f"  OK {job['job_name']}: {job['script']} ({job['actual_sha256']})")
    for failure in payload["failures"]:
        job_name = failure.get("job_name")
        prefix = f"{job_name}: " if job_name else ""
        print(f"  {prefix}{failure['message']}")
    if payload["ok"]:
        print("All recorded scripts match; no extra scripts found.")
    print("No jobs submitted; manifest and scripts unchanged.")


def _verify(args: Namespace) -> int:
    """Verify a rendered bundle locally, without constructing a client."""
    manifest_path = Path(args.manifest)
    try:
        payload = _verification_report(manifest_path)
    except (OSError, ValueError) as exc:
        failure = {"code": "invalid_manifest", "message": str(exc)}
        payload = _verification_payload(manifest_path, [], [], [failure])
    as_json = getattr(args, "json", False) or getattr(args, "as_json", False)
    _print_verification(payload, as_json)
    return 0 if payload["ok"] else 1


def _verification_report(manifest_path: Path) -> dict[str, Any]:
    """Read and verify one complete local bundle."""
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = manifest.get("jobs") if isinstance(manifest, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ValueError("rendered manifest must contain a non-empty 'jobs' list")
    jobs_dir = manifest_path.parent / "jobs"
    results = [_verification_job(entry, index, jobs_dir) for index, entry in enumerate(entries)]
    extra_scripts = _extra_scripts(jobs_dir, results)
    failures = _verification_failures(results, extra_scripts)
    failures.extend(_render_provenance_failures(manifest, entries))
    return _verification_payload(manifest_path, results, extra_scripts, failures)


def _extra_scripts(jobs_dir: Path, results: list[dict[str, Any]]) -> list[str]:
    """List unrecorded scripts without hiding missing recorded scripts."""
    if jobs_dir.is_symlink() or not jobs_dir.is_dir():
        return []
    recorded = {result["script"] for result in results if result["script"]}
    return sorted(
        path.name
        for path in jobs_dir.iterdir()
        if path.name.endswith(".sbatch") and path.name not in recorded
    )


def _print_submissions(args: Namespace, manifest_path: Path, results: list[dict[str, Any]]) -> None:
    """Print durable ids beside the original manifest metadata."""
    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "manifest": str(manifest_path),
                    "job_count": len(results),
                    "jobs": results,
                }
            )
        )
        return
    for result in results:
        job_id = result.get("job_id")
        if getattr(args, "wait", False) and job_id and result.get("error"):
            print(f"✗ {result['name']} → {job_id}: {result['error']}", file=sys.stderr)
        elif job_id:
            print(f"✓ {result['name']} → {job_id}  {result['script_path']}")
        else:
            print(f"✗ {result['name']}: {result['error']}", file=sys.stderr)


def _wait_for_submissions(
    args: Namespace,
    client: Any,
    results: list[dict[str, Any]],
    failed: bool,
) -> bool:
    """Enrich checkpointed submissions with durable terminal event outcomes."""
    if not getattr(args, "wait", False):
        return failed
    for result in results:
        if not result.get("job_id"):
            continue
        event, cursor = _wait_for_job_event(client, result["job_id"], after=0, timeout=args.timeout)
        status = "timeout" if event is None else _job_wait_event_status(event)
        result.update({"status": status, "cursor": cursor, "event": event})
        if event is None:
            result["error"] = "Timed out waiting for a terminal event; job was not changed."
        elif status not in {"succeeded", "completed", "all_complete"}:
            result["error"] = f"Job reached terminal status {status}."
        failed = failed or "error" in result
    return failed


def _print_submission_dry_run(
    args: Namespace,
    manifest_path: Path,
    entries: list[tuple[dict[str, Any], str]],
) -> None:
    """Report the durable requests without constructing a client or writing receipts."""
    planned: list[dict[str, Any]] = []
    for entry, script_path in entries:
        result = dict(entry)
        result["script_path"] = script_path
        result.pop("job_id", None)
        result.pop("idempotency_key", None)
        result["idempotency_key"] = _sweep_idempotency_key(script_path, entry["sha256"])
        planned.append(result)

    if getattr(args, "json", False) or getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "manifest": str(manifest_path),
                    "dry_run": True,
                    "job_count": len(planned),
                    "jobs": planned,
                }
            )
        )
        return

    print(f"Dry run: {len(planned)} durable job(s) planned")
    print(f"Manifest: {manifest_path}")
    for result in planned:
        print(f"\n{result['name']}")
        print(f"  Script: {result['script_path']}")
        print(f"  Parameters: {json.dumps(result['params'], sort_keys=True)}")
        print(f"  Idempotency key: {result['idempotency_key']}")
    print("No jobs created; manifest unchanged.")


def _status_entry(entry: dict[str, Any], client: Any) -> dict[str, Any]:
    """Return one manifest entry enriched with its current durable state."""
    result = dict(entry)
    job_id = entry.get("job_id")
    if not job_id:
        result["status"] = "unsubmitted"
        return result
    result["status"] = client.jobs.get(str(job_id)).status
    return result


def _status_payload(manifest_path: Path, entries: list[dict[str, Any]]) -> dict[str, Any]:
    """Reconcile submitted entries through UMRS and aggregate all returned states."""
    has_submitted_jobs = any(entry.get("job_id") for entry in entries)
    client = Client() if has_submitted_jobs else None
    results: list[dict[str, Any]] = []
    counts: dict[str, int] = {}
    for entry in entries:
        result = _status_entry(entry, client)
        results.append(result)
        status = result["status"]
        counts[status] = counts.get(status, 0) + 1
    return {
        "manifest": str(manifest_path),
        "job_count": len(results),
        "counts": dict(sorted(counts.items())),
        "jobs": results,
    }


def _status_error(manifest_path: Path, code: str, message: str, as_json: bool) -> int:
    """Report a named status failure in the requested output format."""
    if as_json:
        print(
            json.dumps(
                {
                    "manifest": str(manifest_path),
                    "ok": False,
                    "error": {"code": code, "message": message},
                },
                sort_keys=True,
            )
        )
    else:
        print(f"Error [{code}]: {message}", file=sys.stderr)
    return 1


def _print_status(payload: dict[str, Any], as_json: bool) -> None:
    """Print per-job states and deterministic aggregate counts."""
    if as_json:
        print(json.dumps(payload, sort_keys=True))
        return
    print(f"Sweep status: {payload['manifest']}")
    print(f"Jobs: {payload['job_count']}")
    counts = payload["counts"]
    summary = ", ".join(f"{status}={count}" for status, count in counts.items())
    print(f"Status counts: {summary or 'none'}")
    for job in payload["jobs"]:
        name = job.get("name") or job.get("job_name") or job.get("job_id") or "<unnamed>"
        print(f"  {name}: {job['status']}")


def _status(args: Namespace) -> int:
    """Read durable job states without submitting, waiting or writing the manifest."""
    manifest_path = Path(args.manifest)
    as_json = getattr(args, "json", False) or getattr(args, "as_json", False)
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        entries = manifest.get("jobs") if isinstance(manifest, dict) else None
        if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
            raise ValueError("manifest must contain a jobs list of objects")
    except (OSError, ValueError) as exc:
        return _status_error(manifest_path, "sweep.status_manifest_read_failed", str(exc), as_json)

    try:
        payload = _status_payload(manifest_path, entries)
    except Exception as exc:
        return _status_error(manifest_path, "sweep.status_read_failed", str(exc), as_json)
    _print_status(payload, as_json)
    return 0


def _write_updated_manifest(manifest_path: Path, manifest: dict[str, Any]) -> None:
    """Atomically checkpoint the manifest after a durable submission."""
    _write_text_atomic(manifest_path, json.dumps(manifest, indent=2))


def _current_receipt(entry: dict[str, Any], idempotency_key: str) -> Any:
    """Return a durable id only when it belongs to this rendered digest."""
    if entry.get("idempotency_key") != idempotency_key:
        return None
    return entry.get("job_id")


def _submit_preflight(args: Namespace) -> int:
    """Verify a bundle quietly on success and report failures before submission."""
    manifest_path = Path(args.manifest)
    try:
        payload = _verification_report(manifest_path)
    except (OSError, ValueError) as exc:
        payload = _verification_payload(
            manifest_path,
            [],
            [],
            [{"code": "invalid_manifest", "message": str(exc)}],
        )
    if payload["ok"]:
        return 0
    as_json = getattr(args, "json", False) or getattr(args, "as_json", False)
    _print_verification(payload, as_json)
    return 1


def _plan_commit_requested(args: Namespace) -> bool:
    """Reject an unsupported project override before planning or verification."""
    plan_commit = getattr(args, "plan_commit", False)
    if plan_commit and args.project:
        from ._helpers import _die

        _die(
            "--project cannot be combined with --plan-commit; "
            "the signed plan uses the configured project",
            error_id="sweep.submit_invalid",
        )
    return plan_commit


def _submit(args: Namespace) -> int:
    """Submit every manifest entry through the durable UMRS job client."""
    from ._helpers import _die

    plan_commit = _plan_commit_requested(args)
    manifest_path = Path(args.manifest)
    if _submit_preflight(args) != 0:
        return 1
    try:
        manifest, entries = _submission_manifest(manifest_path, args.script_root)
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
        _die(f"cannot submit sweep: {exc}", error_id="sweep.submit_invalid")
        return 1

    if getattr(args, "dry_run", False):
        _print_submission_dry_run(args, manifest_path, entries)
        return 0

    client = Client()
    results: list[dict[str, Any]] = []
    failed = False
    for index, (entry, script_path) in enumerate(entries):
        result = dict(entry)
        result["script_path"] = script_path
        result.pop("job_id", None)
        result.pop("idempotency_key", None)
        idempotency_key = _sweep_idempotency_key(script_path, entry["sha256"])
        checkpointed_job_id = _current_receipt(entry, idempotency_key)
        if checkpointed_job_id:
            result["job_id"] = checkpointed_job_id
            results.append(result)
            continue
        try:
            job_id = _submit_job(client, entry, script_path, args, plan_commit, idempotency_key)
            manifest["jobs"][index]["job_id"] = job_id
            manifest["jobs"][index]["idempotency_key"] = idempotency_key
            _write_updated_manifest(manifest_path, manifest)
            result["job_id"] = job_id
        except Exception as exc:  # noqa: BLE001 - report each rejected submission
            result["error"] = str(exc)
            failed = True
        results.append(result)

    failed = _wait_for_submissions(args, client, results, failed)
    _print_submissions(args, manifest_path, results)
    return 1 if failed else 0


def _submit_job(
    client: Any,
    entry: dict[str, Any],
    script_path: str,
    args: Namespace,
    plan_commit: bool,
    idempotency_key: str,
) -> Any:
    """Submit one entry directly or through an approved signed plan."""
    if plan_commit:
        plan = client.jobs.plan(
            script_path,
            sbatch_args=entry.get("sbatch_args", []),
            max_attempts=entry.get("max_attempts", 1),
        )
        return _commit_approved_script_plan(client.jobs, plan, yes=args.yes)
    job = client.jobs.create(
        job_type="hpc_script",
        spec={"script_path": script_path},
        project_id=args.project,
        idempotency_key=idempotency_key,
    )
    job_id = getattr(job, "job_id", None)
    if not job_id:
        raise ValueError("UMRS returned no durable job id")
    return job_id


def _commit_approved_script_plan(jobs: Any, plan: Any, yes: bool) -> str:
    """Show, approve, and commit exactly one signed script plan."""
    from ._plan_confirm import plan_approved

    if not isinstance(plan, dict):
        raise ValueError("UMRS returned a malformed script plan")
    signed = plan.get("signed")
    digest = plan.get("digest")
    if not all((isinstance(signed, dict), isinstance(digest, str), bool(digest))):
        raise ValueError("UMRS returned a malformed script plan")
    signed = cast(dict[str, Any], signed)
    digest = cast(str, digest)
    if signed_plan_kind(signed) != "script":
        raise ValueError("UMRS returned a non-script signed plan")

    lines = [f"Plan {digest[:12]}:", *script_plan_lines(signed)]
    if not plan_approved(lines, yes, "Start this job?", sys.stdin, sys.stderr):
        raise ValueError("plan was not approved; job was not submitted")
    committed = plan_approval.commit(jobs.commit, signed, digest, human=True)
    job_id = committed.get("job_id") if isinstance(committed, dict) else None
    if not isinstance(job_id, str) or not job_id.strip():
        raise ValueError("UMRS plan commit returned no durable job id")
    return job_id


def _sweep_idempotency_key(script_path: str, rendered_digest: Any) -> str:
    """A stable, column-sized key for one normalized path and rendered script."""
    normalized_path = str(PurePosixPath(script_path))
    digest = hashlib.sha256(f"{normalized_path}\0{rendered_digest}".encode("utf-8")).hexdigest()
    return f"sweep:{digest[:58]}"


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

        submit = sub.add_parser(
            "submit", help="Submit a rendered manifest through durable UMRS jobs"
        )
        submit.add_argument("manifest", help="Path to a rendered manifest.json")
        submit.add_argument(
            "--script-root",
            required=True,
            help=(
                "Absolute directory on the UMRS HPC host containing the rendered "
                "scripts (stage the bundle there before submitting)"
            ),
        )
        submit.add_argument(
            "--dry-run",
            action="store_true",
            help="Validate and show planned durable submissions without creating jobs",
        )
        submit.add_argument("--project", help="Project ID for all durable jobs")
        submit.add_argument(
            "--plan-commit",
            action="store_true",
            help="Plan and approve each signed script before committing it",
        )
        submit.add_argument(
            "--yes",
            action="store_true",
            help="Approve each signed plan without an interactive prompt",
        )
        submit.add_argument(
            "--wait",
            action="store_true",
            help="Wait for terminal events after submitting; never cancel jobs",
        )
        submit.add_argument(
            "--timeout",
            type=_wait_timeout,
            default=300.0,
            metavar="SECONDS",
            help="Maximum time to wait per job with --wait (default: 300)",
        )
        submit.add_argument("--json", "-j", action="store_true")
        verify = sub.add_parser(
            "verify", help="Verify rendered scripts against a manifest without submitting"
        )
        verify.add_argument("manifest", help="Path to a rendered sweep manifest")
        verify.add_argument("--json", "-j", action="store_true")

        status = sub.add_parser(
            "status", help="Report durable job states from a rendered sweep manifest"
        )
        status.add_argument("manifest", help="Path to a rendered sweep manifest")
        status.add_argument("--json", "-j", action="store_true")
        return p

    def handle(self, args: Namespace) -> int:
        action = getattr(args, "sweep_action", None)
        if action == "status":
            return _status(args)
        if action == "submit":
            return _submit(args)
        if action == "verify":
            return _verify(args)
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
