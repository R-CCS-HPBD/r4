"""One-command workflow runs: ``r4 workflow trigger|run --data … --download …``.

Before this (2026-12-15) a first run took four commands: ``r4 bucket
create``, ``r4 files upload``, ``r4 workflow trigger`` and ``r4 files
download``. With ``--data`` (or ``--setup``) the trigger command does the
preparation itself, from what the workflow's own ``workflow.json`` declares:

- **what the run reads**: every step's ``stage_inputs`` (bucket prefixes and
  trigger parameters that name objects);
- **which models it calls**: every step's ``model`` / ``requires``.

The pass then

1. resolves the input bucket: the ``bucket`` parameter when given, else it
   creates ``<you>.<project>.<alias>`` (``POST /gw/buckets`` is idempotent);
2. uploads the local files named by ``--data [DEST=]PATH`` under the declared
   prefix, or under ``<param>/`` for a declared parameter, whose value it then
   sets to the uploaded keys; a file already there with the same size is
   skipped;
3. refuses the run, before anything is queued, when a declared prefix is
   still empty;
4. names the model endpoints the run needs. UMRS starts those at trigger
   time (ADR-109 D-4, ADR-123); this client starts none.

``--plan-setup`` prints the plan and changes nothing. ``--download DIR``
waits for the run and mirrors ``runs/<id>/`` of the output bucket into DIR.

Client-side only: every action is an existing gateway route (buckets, files,
workflows). No job store, scheduler or credential path is added (AGENTS.md
rule 10).
"""

from __future__ import annotations

import json
import re
import sys
import zipfile
from argparse import ArgumentParser, Namespace
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Mapping, cast

from ..files import FilesClient
from ..workflow_selection import validate_selection

BUCKET_PARAM = "bucket"
_ALIAS_RE = re.compile(r"[^a-z0-9-]+")


class SetupError(Exception):
    """A user-facing reason the setup pass cannot go on."""


@dataclass(frozen=True)
class Needs:
    """What a workflow declares it reads and calls."""

    prefixes: tuple[str, ...] = ()
    params: tuple[str, ...] = ()
    models: tuple[str, ...] = ()


@dataclass(frozen=True)
class DataSpec:
    """One ``--data`` item, resolved against the workflow's declarations."""

    source: Path
    prefix: str
    param: str | None = None


@dataclass
class SetupReport:
    """What the pass did, for the plain and JSON summaries."""

    bucket: str = ""
    bucket_created: bool = False
    uploaded: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    models: list[str] = field(default_factory=list)


# ── flags ───────────────────────────────────────────────────────────────────


def add_setup_flags(parser: ArgumentParser) -> None:
    """The one-command flags, shared by ``trigger`` and ``run``."""
    parser.add_argument(
        "--data",
        action="append",
        default=[],
        metavar="[DEST=]PATH",
        help="Local file or folder the run needs (repeatable). DEST is a prefix the "
        "workflow stages (e.g. images/) or a parameter it stages (e.g. input_files); "
        "it may be left out when the workflow declares exactly one. Creates the "
        "bucket when needed, uploads, then triggers",
    )
    parser.add_argument(
        "--bucket-alias",
        metavar="ALIAS",
        help="Alias of the bucket to create when no bucket parameter is given "
        "(default: the workflow name)",
    )
    parser.add_argument(
        "--setup",
        action="store_true",
        help="Check what the workflow declares (bucket, staged inputs, models) and "
        "prepare what is missing before triggering, even without --data",
    )
    parser.add_argument(
        "--plan-setup",
        action="store_true",
        help="Print what the setup would do and stop: nothing is created, uploaded or run",
    )
    parser.add_argument(
        "--download",
        metavar="DIR",
        help="Wait for the run, then download its outputs (runs/<id>/) into DIR",
    )


def wanted(args: Namespace) -> bool:
    """True when the caller asked for the setup pass."""
    return bool(
        getattr(args, "data", None)
        or getattr(args, "setup", False)
        or getattr(args, "plan_setup", False)
    )


# ── reading the workflow's declarations ─────────────────────────────────────


def local_manifest(path: str | Path) -> dict[str, Any]:
    """``workflow.json`` of a bundle directory or ``.zip``; ``{}`` if absent."""
    target = Path(path).expanduser()
    try:
        if target.is_dir():
            return _json_object((target / "workflow.json").read_text(encoding="utf-8"))
        with zipfile.ZipFile(target) as bundle:
            member = _manifest_member(bundle.namelist())
            return _json_object(bundle.read(member).decode("utf-8")) if member else {}
    except (OSError, ValueError, zipfile.BadZipFile):
        return {}


def _manifest_member(names: list[str]) -> str | None:
    """The shallowest ``workflow.json`` in a bundle's member list."""
    hits = sorted((n for n in names if Path(n).name == "workflow.json"), key=lambda n: n.count("/"))
    return hits[0] if hits else None


def _json_object(text: str) -> dict[str, Any]:
    data = json.loads(text)
    return data if isinstance(data, dict) else {}


def registered_manifest(wf: Any, name: str, version: str | None) -> dict[str, Any]:
    """The registered workflow's steps as uploaded (the ``package`` route
    carries ``stage_inputs``; the describe route is the older fallback)."""
    for fetch in (wf.definition_package, wf.describe):
        try:
            data = fetch(name, version)
        except Exception:  # noqa: BLE001, S112 - an older server lacks the route
            continue
        if isinstance(data, dict) and isinstance(data.get("steps"), list):
            return data
    raise SetupError(f"could not read the definition of {name}: is it registered and shared?")


@dataclass(frozen=True)
class _Selection:
    """The validated ADR-115 D-7 declaration used by ``workflow trigger``."""

    param: str
    form: str
    accept: tuple[str, ...]
    max_items: int | None
    max_bytes: int | None
    max_bytes_field: str
    selection_digest: str | None
    #: The server splits the selection: its limits bound one chunk, not all.
    chunked: bool = False


def apply_selection(
    args: Namespace,
    params: dict[str, Any],
    manifest: Mapping[str, Any],
    *,
    files: Any = None,
) -> None:
    """Put explicit/file refs in the declared parameter.

    UMRS derives stems, splits a chunked selection and expands an input batch
    itself (an older server refuses the last two by name). A supplied frozen
    digest stays beside the refs. Object metadata supplies sizes for the local
    byte cap.
    """
    selected = list(getattr(args, "select", None) or [])
    batch = getattr(args, "input_batch", None)
    selection_digest = getattr(args, "selection_digest", None)
    select_from = getattr(args, "select_from", None)
    _reject_explicit_and_file_selection(selected, select_from)
    if select_from is not None:
        selected, file_digest = _load_selection_file(select_from)
        selection_digest = _merge_selection_digests(selection_digest, file_digest)
    if selection_digest is not None and not selected:
        raise SetupError("--selection-digest requires --select or --select-from")
    if not selected and batch is None:
        return
    raw_selection = manifest.get("selection")
    selection = _selection_of(raw_selection)
    _validate_frozen_digest(raw_selection, selection_digest)
    _refuse_selection_conflicts(
        selected, batch, params, selection.param, getattr(args, "input_file", None)
    )
    if batch is not None:
        params[selection.param] = {"input_batch": batch.strip()}
        return
    _apply_refs(selected, params, selection, files, selection_digest)


def _reject_explicit_and_file_selection(selected: list[str], select_from: str | None) -> None:
    if selected and select_from is not None:
        raise SetupError("Use only one of --select and --select-from.")


def _load_selection_file(path: str) -> tuple[list[str], str | None]:
    """Read the same refs/digest object the existing trigger parameter accepts."""
    try:
        payload = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise SetupError(f"cannot read --select-from file {path!r}: {exc}") from exc
    return _selection_file_payload(payload)


def _selection_file_payload(payload: Any) -> tuple[list[str], str | None]:
    if not isinstance(payload, dict) or set(payload) - {"refs", "selection_digest"}:
        raise SetupError(
            "--select-from file must be a JSON object with only refs and optional selection_digest"
        )
    refs = payload.get("refs")
    if not isinstance(refs, list) or any(not _selection_file_ref(ref) for ref in refs):
        raise SetupError("--select-from file refs must be an array of object-reference strings")
    if not refs:
        raise SetupError("--select-from file refs must not be empty")
    digest = payload.get("selection_digest")
    if "selection_digest" in payload and not isinstance(digest, str):
        raise SetupError("--select-from file selection_digest must be a string")
    return cast(list[str], refs), digest


def _selection_file_ref(ref: Any) -> bool:
    return isinstance(ref, str) and bool(ref)


def _merge_selection_digests(explicit: str | None, recorded: str | None) -> str | None:
    if explicit is not None and recorded is not None and explicit != recorded:
        raise SetupError(
            "--selection-digest does not match the selection_digest recorded in --select-from file"
        )
    return explicit if explicit is not None else recorded


def _validate_frozen_digest(raw_selection: Any, selection_digest: str | None) -> None:
    if selection_digest is None:
        return
    digest_selection = dict(raw_selection) if isinstance(raw_selection, Mapping) else {}
    digest_selection["selection_digest"] = selection_digest
    try:
        validate_selection(digest_selection)
    except ValueError as exc:
        raise SetupError(str(exc)) from exc


def _refuse_selection_conflicts(
    selected: list[str], batch: Any, params: Mapping[str, Any], param: str, input_files: Any
) -> None:
    if selected and batch is not None:
        raise SetupError("Use only one of --select/--select-from and --input-batch.")
    if param == "input_files" and input_files:
        raise SetupError(
            "--select/--select-from/--input-batch conflicts with --input-file when "
            "selection.param is 'input_files'"
        )
    if param in params:
        raise SetupError(
            f"selection parameter {param!r} conflicts with an existing value; "
            "remove the conflicting --param/--params-json/--params-file value"
        )
    if batch is not None and (not isinstance(batch, str) or not batch.strip()):
        raise SetupError("--input-batch must be a non-empty batch id")


def _apply_refs(
    refs: list[str],
    params: dict[str, Any],
    selection: _Selection,
    files: Any,
    selection_digest: str | None = None,
) -> None:
    if selection.selection_digest is not None and selection_digest != selection.selection_digest:
        raise SetupError(
            "--selection-digest does not match the registered selection.selection_digest: "
            f"expected {selection.selection_digest}, got {selection_digest}"
        )
    values = _selection_refs(refs, selection)
    if not selection.chunked:
        _check_selection_limits(refs, selection, files)
    params[selection.param] = values
    if selection_digest is not None:
        params[selection.param] = {
            "refs": values,
            "selection_digest": selection_digest,
        }


def _selection_of(raw: Any) -> _Selection:
    """Validate the declaration instead of guessing defaults for bad metadata."""
    if not isinstance(raw, Mapping):
        raise SetupError("workflow does not declare selection metadata")
    try:
        validate_selection(raw)
    except ValueError as exc:
        raise SetupError(str(exc)) from exc
    param, form = _selection_identity(raw)
    accept = _selection_accept(raw.get("accept", []))
    return _Selection(
        param=param,
        form=form,
        accept=accept,
        max_items=_selection_limit(raw, "max_items"),
        max_bytes=_selection_byte_limit(raw),
        max_bytes_field="max_total_bytes" if "max_total_bytes" in raw else "max_bytes",
        selection_digest=raw.get("selection_digest"),
        chunked=raw.get("mode") == "chunked",
    )


def _selection_identity(raw: Mapping[str, Any]) -> tuple[str, str]:
    param, form = raw.get("param"), raw.get("form")
    if not isinstance(param, str) or not param.strip():
        raise SetupError("workflow selection.param must be a non-empty string")
    if form not in {"refs", "stems"}:
        raise SetupError("workflow selection.form must be 'refs' or 'stems'")
    return param, form


def _selection_accept(raw: Any) -> tuple[str, ...]:
    if not isinstance(raw, list) or any(
        not isinstance(ext, str) or not ext.startswith(".") or len(ext) < 2 for ext in raw
    ):
        raise SetupError("workflow selection.accept must be a list of extensions such as '.mp4'")
    return tuple(ext.lower() for ext in raw)


def _selection_byte_limit(raw: Mapping[str, Any]) -> int | None:
    """The task calls this max_bytes; ADR-115's original name is max_total_bytes."""
    if "max_bytes" in raw and "max_total_bytes" in raw:
        raise SetupError("workflow selection must declare only one byte limit")
    key = "max_bytes" if "max_bytes" in raw else "max_total_bytes"
    return _selection_limit(raw, key)


def _selection_limit(raw: Mapping[str, Any], key: str) -> int | None:
    value = raw.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise SetupError(f"workflow selection.{key} must be a positive integer")
    return value


def _selection_refs(refs: list[str], selection: _Selection) -> list[str]:
    if any(not _valid_object_ref(ref) for ref in refs):
        raise SetupError("every --select value must be an s3://bucket/key object ref")
    if selection.accept and any(
        PurePosixPath(ref).suffix.lower() not in selection.accept for ref in refs
    ):
        raise SetupError(
            "selected object extension is not accepted; allowed: " + ", ".join(selection.accept)
        )
    if selection.form == "stems":
        stems = [PurePosixPath(ref).stem for ref in refs]
        if len(set(stems)) != len(stems):
            raise SetupError("selection.stem_collision: selected refs have the same basename stem")
    return list(refs)


def _valid_object_ref(ref: str) -> bool:
    if not ref.startswith("s3://") or "/" not in ref[5:]:
        return False
    bucket, key = ref[5:].split("/", 1)
    return bool(bucket) and bool(key) and not any(char.isspace() for char in ref)


def _check_selection_limits(refs: list[str], selection: _Selection, files: Any) -> None:
    if selection.max_items is not None and len(refs) > selection.max_items:
        raise SetupError(f"selection has {len(refs)} items; max_items is {selection.max_items}")
    _check_selection_bytes(refs, selection, files)


def _check_selection_bytes(refs: list[str], selection: _Selection, files: Any) -> None:
    if selection.max_bytes is None:
        return
    client = files if files is not None else FilesClient()
    total = sum(_selection_object_size(client, ref) for ref in refs)
    if total > selection.max_bytes:
        raise SetupError(
            f"selection is {total} bytes; {selection.max_bytes_field} is {selection.max_bytes}"
        )


def _selection_object_size(client: Any, ref: str) -> int:
    bucket, key = ref[5:].split("/", 1)
    try:
        metadata = client.metadata(bucket, key)
    except Exception as exc:  # noqa: BLE001 - preserve the gateway reason
        raise SetupError(f"cannot check size of {ref}: {exc}") from exc
    size = metadata.get("size") if isinstance(metadata, Mapping) else None
    if isinstance(size, bool) or not isinstance(size, int) or size < 0:
        raise SetupError(f"cannot check size of {ref}: metadata has no valid size")
    return size


def needs_of(manifest: Mapping[str, Any]) -> Needs:
    """Staged prefixes and parameters, and the models, over every step."""
    prefixes: list[str] = []
    params: list[str] = []
    models: list[str] = []
    for step in _steps(manifest):
        staged = step.get("stage_inputs")
        staged = staged if isinstance(staged, dict) else {}
        _extend(
            prefixes, [p for p in _strings(staged.get("prefixes")) if not p.startswith("s3://")]
        )
        _extend(params, _strings(staged.get("params")))
        _extend(models, _step_models(step))
    return Needs(tuple(prefixes), tuple(params), tuple(models))


def _steps(manifest: Mapping[str, Any]) -> list[dict[str, Any]]:
    steps = manifest.get("steps")
    return [s for s in steps if isinstance(s, dict)] if isinstance(steps, list) else []


def _strings(raw: Any) -> list[str]:
    return [str(item) for item in raw if str(item)] if isinstance(raw, list) else []


def _extend(into: list[str], items: list[str]) -> None:
    into.extend(item for item in items if item not in into)


def _step_models(step: Mapping[str, Any]) -> list[str]:
    """The model a step routes to; a bare capability reads ``any <tag>``."""
    if step.get("model"):
        return [str(step["model"])]
    return [f"any {tag} model" for tag in _strings(step.get("requires"))]


# ── --data ──────────────────────────────────────────────────────────────────


def parse_data(raw: list[str], needs: Needs) -> list[DataSpec]:
    """Resolve every ``[DEST=]PATH`` against the declared prefixes/params."""
    return [_data_spec(item, needs) for item in raw]


def _data_spec(item: str, needs: Needs) -> DataSpec:
    dest, _, path = item.partition("=") if "=" in item else ("", "", item)
    source = Path(path).expanduser()
    if not source.exists():
        raise SetupError(f"--data {item}: {source} does not exist")
    dest = dest.strip() or _only_destination(needs, item)
    if dest in needs.params:
        return DataSpec(source, f"{dest}/", dest)
    return DataSpec(source, dest.strip("/") + "/")


def _only_destination(needs: Needs, item: str) -> str:
    choices = [*needs.prefixes, *needs.params]
    if len(choices) == 1:
        return choices[0]
    listed = ", ".join(choices) or "none declared; name a prefix such as data/"
    raise SetupError(f"--data {item}: say where it goes as DEST=PATH (workflow stages: {listed})")


def _files_of(spec: DataSpec) -> list[tuple[Path, str]]:
    """``(local file, object key)`` for one item, folders walked."""
    if spec.source.is_file():
        return [(spec.source, spec.prefix + spec.source.name)]
    files = sorted(p for p in spec.source.rglob("*") if p.is_file())
    return [(p, spec.prefix + p.relative_to(spec.source).as_posix()) for p in files]


# ── the pass ────────────────────────────────────────────────────────────────


def prepare(
    args: Namespace,
    params: dict[str, Any],
    manifest: Mapping[str, Any],
    workflow_name: str,
    *,
    files: Any = None,
) -> SetupReport | None:
    """Run the setup pass; ``params`` gains ``bucket`` and staged parameters.

    Returns the report, or ``None`` after ``--plan-setup`` (the caller stops).
    Raises :class:`SetupError` with the reason when the run must not start.
    """
    needs = needs_of(manifest)
    specs = parse_data(list(getattr(args, "data", None) or []), needs)
    _refuse_param_conflicts(specs, params)
    if getattr(args, "plan_setup", False):
        _print_plan(args, params, needs, specs, workflow_name)
        return None
    client = files or FilesClient()
    report = SetupReport(models=list(needs.models))
    if needs.prefixes or needs.params or specs:
        _resolve_bucket(client, args, params, workflow_name, report)
        _upload_all(client, report, specs, params)
        _refuse_missing(client, report.bucket, needs)
    _print_report(report)
    return report


def _refuse_param_conflicts(specs: list[DataSpec], params: Mapping[str, Any]) -> None:
    for spec in specs:
        if spec.param and params.get(spec.param):
            raise SetupError(
                f"--data {spec.param}=… and the parameter {spec.param} are both set: use one"
            )


def bucket_alias(args: Namespace, workflow_name: str) -> str:
    """The alias of the bucket to create: ``--bucket-alias`` or the name."""
    raw = getattr(args, "bucket_alias", None) or workflow_name
    alias = _ALIAS_RE.sub("-", str(raw).lower()).strip("-")
    if not alias:
        raise SetupError("no usable bucket alias: pass --bucket-alias <letters, digits, ->")
    return alias


def _project(args: Namespace, client: Any) -> str:
    project = getattr(args, "project_id", None) or getattr(
        getattr(client, "_config", None), "project_id", None
    )
    if not project:
        raise SetupError("no project: pass --project or run `r4 project switch <id>`")
    return str(project)


def _resolve_bucket(
    client: Any, args: Namespace, params: dict[str, Any], workflow_name: str, report: SetupReport
) -> None:
    given = str(params.get(BUCKET_PARAM) or "").strip()
    if given:
        report.bucket = given
        return
    try:
        info = client.create_bucket(_project(args, client), bucket_alias(args, workflow_name))
    except SetupError:
        raise
    except Exception as exc:  # noqa: BLE001 - surface the gateway message
        raise SetupError(f"could not create the input bucket: {exc}") from exc
    report.bucket = str(info.get("bucket") or "")
    if not report.bucket:
        raise SetupError("the gateway created no bucket name; pass -p bucket=<yours>")
    report.bucket_created = True
    params[BUCKET_PARAM] = report.bucket


def _upload_all(
    client: Any, report: SetupReport, specs: list[DataSpec], params: dict[str, Any]
) -> None:
    for spec in specs:
        keys = _upload_spec(client, report, spec)
        if spec.param:
            params[spec.param] = keys


def _upload_spec(client: Any, report: SetupReport, spec: DataSpec) -> list[str]:
    """Upload one item; returns its keys. Same-size objects are skipped."""
    present = _sizes(client, report.bucket, spec.prefix)
    keys: list[str] = []
    for path, key in _files_of(spec):
        keys.append(key)
        if present.get(key) == path.stat().st_size:
            report.skipped.append(key)
            continue
        try:
            client.upload_file(path, key=key, bucket=report.bucket)
        except Exception as exc:  # noqa: BLE001 - surface the gateway message
            raise SetupError(f"upload of {path} to {report.bucket}/{key} failed: {exc}") from exc
        report.uploaded.append(key)
        print(f"  uploaded {key}", file=sys.stderr)
    if not keys:
        raise SetupError(f"--data {spec.source}: the folder holds no files")
    return keys


def _sizes(client: Any, bucket: str, prefix: str) -> dict[str, int]:
    """Size per key under *prefix*; an unreadable bucket is a setup error."""
    try:
        objects = client.list_objects(bucket, prefix)
    except Exception as exc:  # noqa: BLE001 - surface the gateway message
        raise SetupError(f"cannot read bucket {bucket}: {exc}") from exc
    return {str(o.get("key")): int(o.get("size") or 0) for o in objects}


def _refuse_missing(client: Any, bucket: str, needs: Needs) -> None:
    missing = [p for p in needs.prefixes if not _sizes(client, bucket, p)]
    if missing:
        hint = " ".join(f"--data {p}=<path>" for p in missing)
        raise SetupError(
            f"the workflow stages {', '.join(missing)} but {bucket} holds nothing there. "
            f"Add: {hint}"
        )


# ── output ──────────────────────────────────────────────────────────────────


def _print_report(report: SetupReport) -> None:
    """The setup lines, on stderr so ``--json`` stdout stays one object."""
    if report.bucket:
        state = "created" if report.bucket_created else "in use"
        print(f"setup        : bucket {report.bucket} ({state})", file=sys.stderr)
        print(
            f"setup        : {len(report.uploaded)} file(s) uploaded, "
            f"{len(report.skipped)} already there",
            file=sys.stderr,
        )
    for line in _model_lines(report.models):
        print(line, file=sys.stderr)


def _model_lines(models: list[str]) -> list[str]:
    return [
        f"setup        : model {model}: the run starts it when it is not serving "
        "(see `r4 workflow status <id>`)"
        for model in models
    ]


def _print_plan(
    args: Namespace,
    params: Mapping[str, Any],
    needs: Needs,
    specs: list[DataSpec],
    workflow_name: str,
) -> None:
    given = str(params.get(BUCKET_PARAM) or "").strip()
    bucket = given or f"<you>.<project>.{bucket_alias(args, workflow_name)} (created if missing)"
    lines = [f"plan: bucket {bucket}", *_plan_uploads(specs), *_plan_open(needs, specs, params)]
    lines += [line.replace("setup        :", "plan:") for line in _model_lines(list(needs.models))]
    lines.append("plan: nothing was created, uploaded or run (--plan-setup)")
    print("\n".join(lines))


def _plan_uploads(specs: list[DataSpec]) -> list[str]:
    lines = []
    for spec in specs:
        target = f"parameter {spec.param}" if spec.param else f"prefix {spec.prefix}"
        lines.append(f"plan: upload {len(_files_of(spec))} file(s) from {spec.source} to {target}")
    return lines


def _plan_open(needs: Needs, specs: list[DataSpec], params: Mapping[str, Any]) -> list[str]:
    """Declared inputs that no ``--data`` and no parameter covers."""
    covered = {spec.prefix for spec in specs}
    set_params = set(params) | {spec.param for spec in specs}
    lines = [
        f"plan: {prefix} must already hold objects in the bucket"
        for prefix in needs.prefixes
        if prefix not in covered
    ]
    lines += [
        f"plan: parameter {param} is staged when given (not set)"
        for param in needs.params
        if param not in set_params
    ]
    return lines


# ── --download ──────────────────────────────────────────────────────────────


def download_outputs(
    args: Namespace, params: Mapping[str, Any], execution_id: str, *, files: Any = None
) -> int:
    """Mirror ``runs/<execution_id>/`` of the output bucket into ``--download``."""
    bucket = str(params.get(BUCKET_PARAM) or "").strip()
    if not bucket or not execution_id:
        print("download     : skipped (no bucket parameter or no execution id)", file=sys.stderr)
        return 1
    return mirror_run(f"{bucket}-output", execution_id, Path(args.download), files=files)


def artifact_bucket(artifacts: list[Any]) -> str:
    """The bucket of a run's first artifact ref (``bucket/key`` or ``s3://…``)."""
    if not artifacts:
        return ""
    ref = str(artifacts[0])
    return ref.removeprefix("s3://").split("/", 1)[0]


def mirror_run(out_bucket: str, execution_id: str, dest: Path, *, files: Any = None) -> int:
    """Download every object under ``runs/<execution_id>/`` of *out_bucket*
    into *dest*; 1 when the listing fails, a file fails or nothing is there."""
    from .files import _download_one

    client = files or FilesClient()
    prefix = f"runs/{execution_id}/"
    try:
        objects = client.list_objects(out_bucket, prefix)
    except Exception as exc:  # noqa: BLE001 - surface the gateway message
        print(f"download     : listing {out_bucket}/{prefix} failed: {exc}", file=sys.stderr)
        return 1
    failed = sum(
        not _download_one(client, out_bucket, str(o.get("key")), prefix, dest, i, len(objects))
        for i, o in enumerate(objects, 1)
    )
    print(f"download     : {len(objects) - failed}/{len(objects)} object(s) in {dest}")
    return 1 if failed or not objects else 0
