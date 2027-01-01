"""Slurm sweep templates — render parameterized sbatch job bundles.

D2 wave: gives scientists a low-node-cost way to define *sets* of jobs from
built-in templates (llm-bench, generic-mpi) with parameter substitution,
without touching UMRS internals.

Templates live in ``r4/resources/sweep_templates/*.yaml``::

    name: llm-bench
    description: Evaluate one model across prompt suites
    defaults:
      partition: ""
      time: 01:00:00
      mem: 32G
    params:
      model: {required: true}
      suite: {default: unit_test}
    script: |
      #SBATCH --job-name=r4sweep-{{template.name}}
      r4 bench run --model {{model}} --suite {{suite}}

``render_plan`` expands ``params`` over a named ``grid`` (list of dicts or a
``{key: [values...]}`` cartesian product) and produces one rendered script
per combination — pure text substitution, so it is cluster-agnostic. An
``#SBATCH --option=`` line whose value renders empty is dropped, so an unset
``partition`` leaves the choice to ``SBATCH_PARTITION`` or the cluster default.

Submission is intentionally separate (``ExperimentRunner``) so this module
stays side-effect-free apart from writing the rendered bundle.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
import re
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import product
from pathlib import Path, PureWindowsPath
from typing import Any, Dict, Iterable, List, Optional, TypeGuard

import yaml

# r4/src/r4/sweep_templates.py → parents[2] is the r4 package root (r4/)
TEMPLATE_DIR = Path(__file__).resolve().parents[2] / "resources" / "sweep_templates"


@dataclass
class SweepTemplate:
    """A single sweep template loaded from YAML."""

    name: str
    description: str = ""
    defaults: Dict[str, Any] = field(default_factory=dict)
    params: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    script: str = ""

    @classmethod
    def from_dict(cls, raw: Dict[str, Any], *, source: str = "") -> "SweepTemplate":
        name = str(raw.get("name") or "").strip()
        if not name:
            raise ValueError(f"template missing 'name' in {source or 'payload'}")
        script = str(raw.get("script") or "")
        if not script.strip():
            raise ValueError(f"template '{name}' missing non-empty 'script'")
        return cls(
            name=name,
            description=str(raw.get("description") or ""),
            defaults=_mapping_value(raw, "defaults", name),
            params=_normalize_params(raw, name),
            script=script,
        )

    def required_params(self) -> List[str]:
        return [k for k, cfg in self.params.items() if cfg.get("required") and "default" not in cfg]

    def all_param_names(self) -> List[str]:
        return list(self.params.keys())


def _mapping_value(raw: Dict[str, Any], key: str, template_name: str) -> Dict[str, Any]:
    """Pull a dict-valued field or raise a template-shaped error."""
    value = raw.get(key) or {}
    if not isinstance(value, dict):
        raise ValueError(f"template '{template_name}' {key} must be a mapping")
    return dict(value)


def _normalize_params(raw: Dict[str, Any], template_name: str) -> Dict[str, Dict[str, Any]]:
    """Coerce param specs into the {dtype}-style cfg mapping."""
    params = _mapping_value(raw, "params", template_name)
    return {str(k): (v if isinstance(v, dict) else {"default": v}) for k, v in params.items()}


@dataclass
class RenderedJob:
    """One expanded parameter combination with its rendered sbatch text."""

    index: int
    combo: Dict[str, Any]
    script: str
    job_name: str


def _validate_job_name(job_name: str, *, label: str) -> None:
    """Keep a job name a single relative filename component on every platform."""
    path = Path(job_name)
    windows_path = PureWindowsPath(job_name)
    invalid = (
        not job_name
        or path.is_absolute()
        or windows_path.is_absolute()
        or bool(windows_path.drive)
        or "/" in job_name
        or "\\" in job_name
        or ".." in path.parts
        or ".." in windows_path.parts
    )
    if invalid:
        raise ValueError(
            f"{label} must be a relative filename component without "
            f"absolute paths, '..' or path separators: {job_name!r}"
        )


def load_template(name: str, template_dir: Optional[Path] = None) -> SweepTemplate:
    """Load one template by name from the template pack."""
    if (
        not name
        or name in {".", ".."}
        or "/" in name
        or "\\" in name
        or PureWindowsPath(name).drive
    ):
        raise ValueError(
            f"invalid template name {name!r}: expected a simple identifier "
            "without path separators or dot components"
        )
    root = Path(template_dir) if template_dir else TEMPLATE_DIR
    candidate = root / f"{name}.yaml"
    if not candidate.exists():
        raise FileNotFoundError(f"sweep template not found: {name} (looked in {root})")
    raw = yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
    return SweepTemplate.from_dict(raw, source=str(candidate))


def list_templates(template_dir: Optional[Path] = None) -> List[SweepTemplate]:
    """List all templates in the pack, sorted by name."""
    root = Path(template_dir) if template_dir else TEMPLATE_DIR
    if not root.exists():
        return []
    templates = []
    for path in sorted(root.glob("*.yaml")):
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            templates.append(SweepTemplate.from_dict(raw, source=str(path)))
        except ValueError:
            continue
    return templates


def _grid_size(grid: Dict[str, Iterable[Any]]) -> int:
    """Validate grid axes and return their product without expanding them."""
    axes: List[List[Any]] = []
    for key, axis in grid.items():
        if not isinstance(axis, list):
            raise ValueError(f"grid parameter '{key}' must be a list, got {type(axis).__name__}")
        axes.append(axis)
    if any(len(axis) == 0 for axis in axes):
        raise ValueError("grid values must be non-empty")
    size = 1
    for axis in axes:
        size *= len(axis)
    return size


def _cartesian_combos(grid: Dict[str, Iterable[Any]]) -> List[Dict[str, Any]]:
    """Build the cartesian product of grid values."""
    keys = list(grid.keys())
    values = []
    for key in keys:
        axis = grid[key]
        if not isinstance(axis, list):
            raise ValueError(f"grid parameter '{key}' must be a list, got {type(axis).__name__}")
        values.append(list(axis))
    if any(len(v) == 0 for v in values):
        raise ValueError("grid values must be non-empty")
    return [dict(zip(keys, tup)) for tup in product(*values)]


def expand_grid(
    grid: Optional[Dict[str, Iterable[Any]]] = None,
    combos: Optional[List[Dict[str, Any]]] = None,
    max_jobs: int = 256,
) -> List[Dict[str, Any]]:
    """Expand either an explicit list of combos or a dict-of-lists cartesian grid."""
    if combos is not None:
        expanded = []
        for index, combo in enumerate(combos):
            if not isinstance(combo, Mapping):
                raise ValueError(
                    f"combos entry {index} must be a mapping, got {type(combo).__name__}"
                )
            expanded.append(dict(combo))
    elif grid:
        normalized_grid = {
            key: _unique_axis_values(axis) if isinstance(axis, list) else axis
            for key, axis in grid.items()
        }
        size = _grid_size(normalized_grid)
        if size > max_jobs:
            raise ValueError(f"sweep too large: {size} combos > max_jobs={max_jobs}")
        expanded = _cartesian_combos(normalized_grid)
    else:
        raise ValueError("either --combo or a params grid is required")
    if len(expanded) > max_jobs:
        raise ValueError(f"sweep too large: {len(expanded)} combos > max_jobs={max_jobs}")
    return expanded


def _sampling_axes(
    grid: Mapping[str, Iterable[Any]],
) -> tuple[List[str], List[List[Any]], int]:
    """Validate and deduplicate sampling axes and return their distinct product size."""
    if not grid:
        raise ValueError("either --combo or a params grid is required")
    keys = list(grid.keys())
    axes: List[List[Any]] = []
    total = 1
    for key in keys:
        axis = grid[key]
        if not isinstance(axis, list):
            raise ValueError(f"grid parameter '{key}' must be a list, got {type(axis).__name__}")
        if not axis:
            raise ValueError("grid values must be non-empty")
        unique_axis = _unique_axis_values(axis)
        axes.append(unique_axis)
        total *= len(unique_axis)
    return keys, axes, total


def _unique_axis_values(axis: List[Any]) -> List[Any]:
    """Deduplicate an axis while retaining its original values and order."""
    try:
        return list(dict.fromkeys(axis))
    except TypeError:
        unique_axis: List[Any] = []
        for value in axis:
            if value not in unique_axis:
                unique_axis.append(value)
        return unique_axis


def _validate_sample_request(count: int, total: int, max_jobs: int) -> None:
    """Check sample bounds independently of the grid's full expansion."""
    if not isinstance(count, int) or isinstance(count, bool) or count < 1:
        raise ValueError("sample count must be a positive integer")
    if not isinstance(max_jobs, int) or isinstance(max_jobs, bool) or max_jobs < 1:
        raise ValueError("max_jobs must be a positive integer")
    if count > max_jobs:
        raise ValueError(f"sample count {count} exceeds max_jobs={max_jobs}")
    if count > total:
        raise ValueError(f"cannot sample {count} combinations from a grid containing {total}")


def _decode_grid_index(keys: List[str], axes: List[List[Any]], index: int) -> Dict[str, Any]:
    """Decode one mixed-radix Cartesian index in grid insertion order."""
    remainder = index
    combo: Dict[str, Any] = {}
    for position, (key, values) in enumerate(zip(keys, axes)):
        stride = 1
        for remaining_axis in axes[position + 1 :]:
            stride *= len(remaining_axis)
        combo[key] = values[remainder // stride]
        remainder %= stride
    return combo


def _sample_indices(total: int, count: int, rng: random.Random) -> List[int]:
    """Draw distinct indices with sparse Fisher–Yates swaps, without a range object."""
    selected: List[int] = []
    swaps: Dict[int, int] = {}
    for offset in range(count):
        remaining = total - offset
        draw = rng.randrange(remaining)
        selected.append(swaps.get(draw, draw))
        last = remaining - 1
        swaps[draw] = swaps.get(last, last)
    return selected


def sample_grid(
    grid: Mapping[str, Iterable[Any]], count: int, seed: int, max_jobs: int = 256
) -> List[Dict[str, Any]]:
    """Sample distinct parameter combinations without expanding the Cartesian product.

    The returned order is deterministic for a given grid, count and seed.
    ``max_jobs`` bounds the requested sample, rather than the full grid size.
    """
    keys, axes, total = _sampling_axes(grid)
    _validate_sample_request(count, total, max_jobs)
    rng = random.Random(seed)
    indices = _sample_indices(total, count, rng)
    return [_decode_grid_index(keys, axes, index) for index in indices]


_PLACEHOLDER = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
_EMPTY_SBATCH_OPTION = re.compile(r"^[ \t]*#SBATCH[ \t]+--[\w-]+=[ \t]*$\n?", re.MULTILINE)


def _merge_combo(template: SweepTemplate, combo: Dict[str, Any], index: int) -> Dict[str, Any]:
    """Merge template defaults + param defaults + combo overrides; validate required."""
    merged: Dict[str, Any] = dict(template.defaults)
    merged.update(combo)
    for name, cfg in template.params.items():
        if name not in merged and "default" in cfg:
            merged[name] = cfg["default"]
    for missing in template.required_params():
        if missing not in merged:
            raise ValueError(
                f"combo #{index + 1} missing required param '{missing}' "
                f"(template '{template.name}')"
            )
    return merged


def _render_one_script(template: SweepTemplate, merged: Dict[str, Any]) -> str:
    """Substitute ``{{placeholder}}`` references in one pass over the script."""
    leftover = [name for name in _PLACEHOLDER.findall(template.script) if name not in merged]
    if leftover:
        raise ValueError(f"template '{template.name}' has unresolved placeholders: {leftover}")
    body = _PLACEHOLDER.sub(lambda match: _render_value(merged[match.group(1)]), template.script)
    return _EMPTY_SBATCH_OPTION.sub("", body)


def _render_value(value: Any) -> str:
    """Render JSON arrays and objects as JSON, retaining scalar formatting."""
    if isinstance(value, (list, dict)):
        return json.dumps(value)
    return str(value)


def render_plan(
    template: SweepTemplate, combos: List[Dict[str, Any]], *, job_name_prefix: str = "r4sweep"
) -> List[RenderedJob]:
    """Render every combo into an sbatch script body."""
    _validate_job_name(job_name_prefix, label="job_name_prefix")
    rendered: List[RenderedJob] = []
    for idx, combo in enumerate(combos):
        merged = _merge_combo(template, combo, idx)
        body = _render_one_script(template, merged)
        rendered.append(
            RenderedJob(
                index=idx,
                combo=merged,
                script=body,
                job_name=f"{job_name_prefix}-{template.name}-{idx + 1:03d}",
            )
        )
    return rendered


def _is_direct_sbatch_name(name: Any) -> TypeGuard[str]:
    """Return whether a manifest script name is a direct sbatch child."""
    return (
        isinstance(name, str)
        and name.endswith(".sbatch")
        and "\x00" not in name
        and Path(name).name == name
        and PureWindowsPath(name).name == name
    )


_MISSING_MANIFEST = object()


def _read_existing_manifest(manifest: Path) -> Any:
    """Decode an existing manifest without repairing or replacing it."""
    try:
        return json.loads(manifest.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return _MISSING_MANIFEST
    except json.JSONDecodeError as exc:
        raise ValueError(f"invalid sweep manifest {manifest}: malformed JSON ({exc})") from exc
    except UnicodeDecodeError as exc:
        raise ValueError(f"invalid sweep manifest {manifest}: manifest is not valid UTF-8") from exc
    except OSError as exc:
        raise ValueError(
            f"invalid sweep manifest {manifest}: cannot read manifest ({exc})"
        ) from exc


def _recorded_script_names(manifest: Path) -> set[str]:
    """Read and validate prior script names before any bundle mutation."""
    data = _read_existing_manifest(manifest)
    if data is _MISSING_MANIFEST:
        return set()
    if not isinstance(data, dict):
        raise ValueError(f"invalid sweep manifest {manifest}: top-level value must be an object")
    jobs = data.get("jobs", [])
    if not isinstance(jobs, list):
        raise ValueError(f"invalid sweep manifest {manifest}: 'jobs' must be a list")
    names: set[str] = set()
    for index, entry in enumerate(jobs):
        if not isinstance(entry, dict):
            raise ValueError(
                f"invalid sweep manifest {manifest}: jobs entry {index} must be an object"
            )
        script = entry.get("script")
        if not _is_direct_sbatch_name(script):
            raise ValueError(
                f"invalid sweep manifest {manifest}: jobs[{index}].script "
                "must be a direct .sbatch filename"
            )
        names.add(script)
    return names


def _validate_bundle_destination(path: Path, label: str) -> None:
    """Reject a symbolic-link destination without following its target."""
    if path.is_symlink():
        raise ValueError(f"{label} destination must not be a symbolic link: {path}")


def _write_text_atomic(destination: Path, content: str) -> None:
    """Install text from a fully written sibling temporary file."""
    descriptor, temporary_name = tempfile.mkstemp(
        dir=str(destination.parent), prefix=f".{destination.name}-", suffix=".tmp"
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(temporary, destination)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def _snapshot_script_contents(paths: Iterable[Path]) -> Dict[Path, Optional[bytes]]:
    """Save regular-file bytes, retaining absent paths for rollback."""
    return {
        path: path.read_bytes() if path.is_file() and not path.is_symlink() else None
        for path in paths
    }


def _snapshot_bundle_scripts(
    jobs_dir: Path, script_paths: List[Path], previous_scripts: set[str]
) -> Dict[Path, Optional[bytes]]:
    """Snapshot both rerendered scripts and scripts that may become stale."""
    paths = list(script_paths)
    paths.extend(jobs_dir / script_name for script_name in previous_scripts)
    return _snapshot_script_contents(paths)


def _restore_script_contents(contents: Dict[Path, Optional[bytes]]) -> None:
    """Restore script bytes and remove scripts that were not present before."""
    for path, content in contents.items():
        if content is not None:
            path.write_bytes(content)
        elif path.is_file() or path.is_symlink():
            path.unlink()


def _write_manifest_with_rollback(
    manifest: Path,
    manifest_data: Dict[str, Any],
    previous_contents: Dict[Path, Optional[bytes]],
) -> None:
    """Write the manifest, restoring scripts if its replacement fails."""
    try:
        _write_text_atomic(manifest, json.dumps(manifest_data, indent=2))
    except OSError:
        try:
            _restore_script_contents(previous_contents)
        except OSError:
            # The manifest error is the operation's primary failure.
            pass
        raise


def _write_script_with_rollback(
    destination: Path, content: str, previous_contents: Dict[Path, Optional[bytes]]
) -> None:
    """Write one script, restoring prior scripts if its replacement fails."""
    try:
        _write_text_atomic(destination, content)
    except OSError:
        try:
            _restore_script_contents(previous_contents)
        except OSError:
            # The script error is the operation's primary failure.
            pass
        raise


def _remove_stale_scripts_with_rollback(
    jobs_dir: Path,
    previous_scripts: set[str],
    current_scripts: set[str],
    previous_contents: Dict[Path, Optional[bytes]],
) -> None:
    """Remove stale scripts, restoring all scripts if cleanup fails."""
    try:
        for script_name in previous_scripts - current_scripts:
            path = jobs_dir / script_name
            if path.is_file() or path.is_symlink():
                path.unlink()
    except OSError:
        try:
            _restore_script_contents(previous_contents)
        except OSError:
            # The stale cleanup error is the operation's primary failure.
            pass
        raise


def write_bundle(
    plan: List[RenderedJob],
    out_dir: Path,
    template: Optional[SweepTemplate] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Path]:
    """Write per-job sbatch files + a manifest, removing recorded stale scripts.

    Optional render metadata is kept in a separate manifest block so callers
    that do not provide it retain the original manifest shape.
    """
    for job in plan:
        _validate_job_name(job.job_name, label="job_name")

    out_dir = Path(out_dir)
    manifest = out_dir / "manifest.json"
    jobs_dir = out_dir / "jobs"
    _validate_bundle_destination(out_dir, "output")
    _validate_bundle_destination(jobs_dir, "jobs")
    _validate_bundle_destination(manifest, "manifest")
    script_paths = [jobs_dir / f"{job.job_name}.sbatch" for job in plan]
    for path in script_paths:
        _validate_bundle_destination(path, "script")
    previous_scripts = _recorded_script_names(manifest)
    previous_contents = _snapshot_bundle_scripts(jobs_dir, script_paths, previous_scripts)
    jobs_dir.mkdir(parents=True, exist_ok=True)
    entries = []
    current_scripts = set()
    for job, path in zip(plan, script_paths):
        _write_script_with_rollback(path, job.script, previous_contents)
        current_scripts.add(path.name)
        entries.append(
            {
                "index": job.index,
                "job_name": job.job_name,
                "params": job.combo,
                "script": path.name,
                "sha256": hashlib.sha256(job.script.encode("utf-8")).hexdigest(),
            }
        )
    _remove_stale_scripts_with_rollback(
        jobs_dir, previous_scripts, current_scripts, previous_contents
    )
    manifest_data: Dict[str, Any] = {"jobs": entries}
    if template is not None:
        manifest_data["template"] = {
            "name": template.name,
            "description": template.description,
            "defaults": template.defaults,
            "params": template.params,
            "script": template.script,
            "script_sha256": hashlib.sha256(template.script.encode("utf-8")).hexdigest(),
        }
    if metadata is not None:
        manifest_data["render"] = metadata
    _write_manifest_with_rollback(manifest, manifest_data, previous_contents)
    return {"jobs_dir": jobs_dir, "manifest": manifest}
