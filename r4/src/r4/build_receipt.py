"""The receipt of a native build, as r4 shows it (ADR-141 slice 4, gate v6).

``GET /umrs/jobs/{id}/receipt`` carries ``build`` for a build job: three
classes of statement under three keys.

- ``signed``: what the person signed, copied from the build message;
- ``recorded_by_umrs``: what the server did or received itself, and inside it
  ``gate_reported``: what the person's gate answered;
- ``reported_by_job``: the job's own report. The job ran the build's code, so
  nothing in it was observed by anyone else.

Every value here is text a server sent, and part of it text a job wrote
(ADR-141 D-5). :func:`checked` never copies one: it builds each value again
from a closed set, a bounded whole number or one of r4's own short patterns.
What does not fit is left out, shown as ``unknown`` and counted. Absence is
never a fact: a flag that is not a real boolean is ``unknown``, not "no".
The served ``note``, ``artefact_note`` and labels are not read at all: the
sentences printed are r4's own.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from r4_contracts import hpc_gate

UNKNOWN = "unknown"
HEAD_SIGNED = "You signed"
HEAD_RECORDED = "Recorded by UMRS"
HEAD_REPORTED = "Reported by the job (not checked)"
GATE_LABEL = "answered by your gate, not checked by UMRS"
ARTEFACT_NOTE = (
    "A file listed here came out of the job; UMRS did not check that it was "
    "built from the source above."
)
NO_REPORT = "The job left no report and no outputs, so nothing here is reported by the job."

OUTCOMES = ("built", "failed", "no_report")
JOB_OUTCOMES = ("built", "failed")
STAGES = ("modules", "configure", "build", "install", "package", "done")
TIMED_STAGES = ("configure", "build", "install", "package")
ISOLATION = ("bwrap", "unshare")
FATALS = (
    "no_isolated_namespace",
    "source_not_signed",
    "no_build_directories",
    "no_report",
    "wrong_login",
)
COMPILER_KEYS = ("c", "cxx", "fortran")
FLAG_KEYS = ("c", "cxx", "fortran", "ld")
DIGEST_KEYS = (
    "build_id",
    "plan_digest",
    "source_sha256",
    "src_manifest_sha256",
    "record_digest",
    "site_profile_sha256",
)
MAX_ROWS = 64
MAX_INT = 1 << 40

_HEX64 = re.compile(r"[0-9a-f]{64}")
_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}")
_SITE = re.compile(r"[a-z0-9-]{1,40}")
_MEM = re.compile(r"(?:[1-9][0-9]{0,8}[KMGT]?)?")
_WORD = re.compile(r"[A-Za-z0-9_+=:,.@%~/-]{1,200}")
_VALUE = re.compile(r"[A-Za-z0-9_+=:,.@%-]{0,200}")
_MODULE = re.compile(
    r"(?=[^\n]{3,120}\Z)[A-Za-z0-9][A-Za-z0-9+_.@-]*(?:/[A-Za-z0-9][A-Za-z0-9+_.@-]*){1,3}"
)
_VERSION = re.compile(r"[0-9A-Za-z.+_-]{0,40}")
_CPU_MODEL = re.compile(r"[A-Za-z0-9 ()@.+_-]{0,80}")
_ARCH = re.compile(r"[A-Za-z0-9_]{0,16}")
_WHEN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
_ELAPSED = re.compile(r"(?:[0-9]{1,4}-)?[0-9]{1,3}:[0-9]{2}:[0-9]{2}")
_DIGITS = re.compile(r"[0-9]{1,18}")
_STATE = re.compile(r"[A-Z_]{1,32}")
_JOB_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
_RUN_ID = re.compile(r"wf-[0-9a-f]{12}")
_KEY = re.compile(r"[A-Za-z0-9._+@%,=~/-]{1,512}")


class _Reader:
    """Builds values again and counts what did not fit."""

    def __init__(self) -> None:
        self.dropped = 0

    def text(self, value: Any, pattern: re.Pattern[str]) -> str:
        if isinstance(value, str) and pattern.fullmatch(value):
            return value
        self.dropped += 1
        return UNKNOWN

    def word(self, value: Any, allowed: tuple[str, ...]) -> str:
        if isinstance(value, str) and value in allowed:
            return value
        self.dropped += 1
        return UNKNOWN

    def num(self, value: Any, high: int = MAX_INT) -> Optional[int]:
        if type(value) is int and 0 <= value <= high:
            return value
        self.dropped += 1
        return None

    def flag(self, value: Any) -> Optional[bool]:
        if isinstance(value, bool):
            return value
        self.dropped += 1
        return None

    def obj(self, value: Any) -> dict[str, Any]:
        if isinstance(value, dict):
            return value
        self.dropped += 1
        return {}

    def rows(self, value: Any, cap: int = MAX_ROWS) -> list[Any]:
        if not isinstance(value, list):
            self.dropped += 1
            return []
        self.dropped += max(0, len(value) - cap)
        return value[:cap]

    def texts(self, value: Any, pattern: re.Pattern[str]) -> list[str]:
        """The rows that fit *pattern*; the others are counted, not shown."""
        rows = self.rows(value)
        kept = [row for row in rows if isinstance(row, str) and pattern.fullmatch(row)]
        self.dropped += len(rows) - len(kept)
        return kept


# ── what the person signed ──────────────────────────────────────────────────


def _define(raw: Any, reader: _Reader) -> Optional[str]:
    row = reader.obj(raw)
    name, value = row.get("name"), row.get("value")
    if isinstance(name, str) and isinstance(value, str):
        if _NAME.fullmatch(name) and _VALUE.fullmatch(value):
            return f"{name}={value}"
    reader.dropped += 1
    return None


def _toolchain(spec: dict[str, Any], reader: _Reader) -> dict[str, Any]:
    """The four keys of a build that a sweep's variants differ in."""
    compilers, flags = reader.obj(spec.get("compilers")), reader.obj(spec.get("flags"))
    names = ("", *hpc_gate.BUILD_COMPILERS)
    defines = [_define(row, reader) for row in reader.rows(spec.get("defines"))]
    return {
        "modules": reader.texts(spec.get("modules"), _MODULE),
        "compilers": {key: reader.word(compilers.get(key), names) for key in COMPILER_KEYS},
        "flags": {key: reader.texts(flags.get(key), _WORD) for key in FLAG_KEYS},
        "defines": [row for row in defines if row is not None],
    }


def _spec(raw: Any, reader: _Reader) -> dict[str, Any]:
    spec = reader.obj(raw)
    return {
        "system": reader.word(spec.get("system"), tuple(hpc_gate.BUILD_SYSTEMS)),
        "source_dir": reader.text(spec.get("source_dir"), _WORD),
        **_toolchain(spec, reader),
        "targets": reader.texts(spec.get("targets"), _WORD),
        "install": reader.flag(spec.get("install")),
    }


def _resources(raw: Any, reader: _Reader) -> dict[str, Any]:
    resources = reader.obj(raw)
    return {
        "partition": reader.text(resources.get("partition"), _NAME),
        "cpus": reader.num(resources.get("cpus"), 1 << 20),
        "mem": reader.text(resources.get("mem"), _MEM),
        "time": reader.num(resources.get("time")),
    }


def _signed(raw: Any, reader: _Reader) -> dict[str, Any]:
    signed = reader.obj(raw)
    digests = {key: reader.text(signed.get(key), _HEX64) for key in DIGEST_KEYS}
    return {
        **digests,
        "site": reader.text(signed.get("site"), _SITE),
        "account": reader.text(signed.get("account"), _NAME),
        "resources": _resources(signed.get("resources"), reader),
        "build": _spec(signed.get("build"), reader),
    }


# ── what UMRS recorded ──────────────────────────────────────────────────────


def _output(raw: Any, reader: _Reader) -> dict[str, Any]:
    row = reader.obj(raw)
    return {
        "key": reader.text(row.get("key"), _KEY),
        "sha256": reader.text(row.get("sha256"), _HEX64),
        "size": reader.num(row.get("size")),
    }


def _module_row(raw: Any, reader: _Reader) -> dict[str, Any]:
    row = reader.obj(raw)
    return {"name": reader.text(row.get("name"), _MODULE), "listed": reader.flag(row.get("listed"))}


def _record(raw: Any, reader: _Reader) -> Optional[dict[str, Any]]:
    """The site's record at the end of the job; None when the server held none."""
    if raw is None:
        return None
    record = reader.obj(raw)
    isolation = reader.obj(record.get("isolation"))
    return {
        "measured_at": reader.text(record.get("measured_at"), _WHEN),
        "current": reader.flag(record.get("current")),
        "modules": [_module_row(row, reader) for row in reader.rows(record.get("modules"))],
        "isolation": {
            "measured_at": reader.text(isolation.get("measured_at"), _WHEN),
            **{tool: reader.flag(isolation.get(tool)) for tool in ISOLATION},
        },
    }


def _gate(raw: Any, reader: _Reader) -> dict[str, Any]:
    gate = reader.obj(raw)
    fatal = gate.get("fatal")
    return {
        "slurm_job_id": reader.text(gate.get("slurm_job_id"), _DIGITS),
        "state": reader.text(gate.get("state"), _STATE),
        "elapsed": reader.text(gate.get("elapsed"), _ELAPSED),
        "alloc_cpus": reader.num(gate.get("alloc_cpus"), 1 << 20),
        "gate_sha256": reader.text(gate.get("gate_sha256"), _HEX64),
        "fatal": "" if fatal in ("", None) else reader.word(fatal, FATALS),
    }


def _recorded(raw: Any, reader: _Reader) -> dict[str, Any]:
    recorded = reader.obj(raw)
    return {
        "job_id": reader.text(recorded.get("job_id"), _JOB_ID),
        "run_id": reader.text(recorded.get("run_id"), _RUN_ID),
        "outputs": [_output(row, reader) for row in reader.rows(recorded.get("outputs"))],
        "record": _record(recorded.get("record"), reader),
        "gate_reported": _gate(recorded.get("gate_reported"), reader),
    }


# ── what the job reported ───────────────────────────────────────────────────


def _compiler(raw: Any, reader: _Reader) -> dict[str, str]:
    row = reader.obj(raw)
    names = ("", *hpc_gate.BUILD_COMPILERS)
    return {
        "name": reader.word(row.get("name"), names),
        "version": reader.text(row.get("version"), _VERSION),
    }


def _cpu(raw: Any, reader: _Reader) -> dict[str, Any]:
    cpu = reader.obj(raw)
    return {
        "arch": reader.text(cpu.get("arch"), _ARCH),
        "model": reader.text(cpu.get("model"), _CPU_MODEL),
        "cores": reader.num(cpu.get("cores"), 1 << 20),
    }


def _reported(raw: Any, reader: _Reader) -> Optional[dict[str, Any]]:
    """The job's own report; None when it left none."""
    if raw is None:
        return None
    job = reader.obj(raw)
    seconds, tools = reader.obj(job.get("seconds")), reader.obj(job.get("tools"))
    compilers = reader.obj(job.get("compilers"))
    return {
        "isolation": reader.word(job.get("isolation"), ISOLATION),
        "node": reader.num(job.get("node"), 999_999),
        "outcome": reader.word(job.get("outcome"), JOB_OUTCOMES),
        "stage": reader.word(job.get("stage"), STAGES),
        "exit_status": reader.num(job.get("exit_status"), 255),
        "seconds": {stage: reader.num(seconds.get(stage)) for stage in TIMED_STAGES},
        "modules_loaded": reader.texts(job.get("modules_loaded"), _MODULE),
        "compilers": {key: _compiler(compilers.get(key), reader) for key in COMPILER_KEYS},
        "tools": {tool: reader.text(tools.get(tool), _VERSION) for tool in ("cmake", "make")},
        "cpu": _cpu(job.get("cpu"), reader),
        "module_init_sha256": reader.text(job.get("module_init_sha256"), _HEX64),
        "dropped": reader.num(job.get("dropped")),
        "rejected": reader.num(job.get("rejected")),
    }


def checked(build: Any) -> Optional[dict[str, Any]]:
    """The ``build`` field of a job receipt, built again from checked values
    only; None when the receipt has none (not a build job, or not ended).
    ``unfit`` counts the values left out or shown as ``unknown``."""
    if not isinstance(build, dict):
        return None
    reader = _Reader()
    return {
        "outcome": reader.word(build.get("outcome"), OUTCOMES),
        "signed": _signed(build.get("signed"), reader),
        "recorded_by_umrs": _recorded(build.get("recorded_by_umrs"), reader),
        "reported_by_job": _reported(build.get("reported_by_job"), reader),
        "unfit": reader.dropped,
    }


def with_checked(receipt: Any) -> Any:
    """*receipt* with its ``build`` built again: what ``--json`` and the
    assistant's tool get, never the field as served."""
    if not isinstance(receipt, dict) or receipt.get("build") is None:
        return receipt
    return {**receipt, "build": checked(receipt["build"])}


# ── the block `r4 job receipt` prints ───────────────────────────────────────


def _show(value: Any) -> str:
    """A checked value in words: ``unknown`` for what was not stated."""
    if isinstance(value, bool):
        return "yes" if value else "no"
    return UNKNOWN if value is None else str(value)


def _listed(values: list[str], none: str = "none") -> str:
    return ", ".join(values) if values else none


def _spec_lines(spec: dict[str, Any], resources: dict[str, Any]) -> list[str]:
    compilers = [f"{key} {spec['compilers'][key] or 'not named'}" for key in COMPILER_KEYS]
    flags = [f"{key}: {_listed(spec['flags'][key])}" for key in FLAG_KEYS]
    return [
        f"    system {spec['system']}   source dir {spec['source_dir']}   "
        f"install {_show(spec['install'])}",
        f"    modules: {_listed(spec['modules'])}",
        f"    compilers: {', '.join(compilers)}",
        f"    flags: {'   '.join(flags)}",
        f"    defines: {_listed(spec['defines'])}",
        f"    targets: {_listed(spec['targets'], 'the default target')}",
        f"    resources: partition {resources['partition']}, cpus {_show(resources['cpus'])}, "
        f"mem {resources['mem'] or 'site default'}, time {_show(resources['time'])} s",
    ]


def _signed_lines(signed: dict[str, Any]) -> list[str]:
    return [
        f"  {HEAD_SIGNED}",
        f"    build {signed['build_id']}",
        f"    plan {signed['plan_digest']}",
        f"    source sha256 {signed['source_sha256']}",
        f"    source file list sha256 {signed['src_manifest_sha256']}",
        f"    site {signed['site']}   account {signed['account']}",
        f"    site record {signed['record_digest']}",
        f"    site profile {signed['site_profile_sha256']}",
        *_spec_lines(signed["build"], signed["resources"]),
    ]


def _record_lines(record: Optional[dict[str, Any]]) -> list[str]:
    if record is None:
        return ["    site record: UMRS held none when the job ended"]
    isolation = record["isolation"]
    tools = ", ".join(f"{tool} {_show(isolation[tool])}" for tool in ISOLATION)
    modules = [f"{row['name']} {_show(row['listed'])}" for row in record["modules"]]
    return [
        f"    site record measured {record['measured_at']}; still the record you signed "
        f"against: {_show(record['current'])}",
        f"    modules listed in it: {_listed(modules)}",
        f"    build namespace measured {isolation['measured_at']}: {tools}",
    ]


def _recorded_lines(recorded: dict[str, Any]) -> list[str]:
    gate = recorded["gate_reported"]
    outputs = [
        f"      {row['key']}   {_show(row['size'])} bytes   sha256 {row['sha256']}"
        for row in recorded["outputs"]
    ]
    fatal = f"   ended by: {gate['fatal']}" if gate["fatal"] else ""
    return [
        f"  {HEAD_RECORDED}",
        f"    job {recorded['job_id']}   run {recorded['run_id']}",
        "    outputs (hashed by UMRS over the bytes it received):",
        *(outputs or ["      none"]),
        f"    {ARTEFACT_NOTE}",
        *_record_lines(recorded["record"]),
        f"    {GATE_LABEL}:",
        f"      slurm job {gate['slurm_job_id']}   state {gate['state']}   elapsed "
        f"{gate['elapsed']}   cpus {_show(gate['alloc_cpus'])}{fatal}",
        f"      gate sha256 {gate['gate_sha256']}",
    ]


def _toolchain_lines(job: dict[str, Any]) -> list[str]:
    compilers = [
        f"{key} {job['compilers'][key]['name'] or 'not named'} "
        f"{job['compilers'][key]['version'] or UNKNOWN}"
        for key in COMPILER_KEYS
    ]
    tools = [f"{tool} {job['tools'][tool] or UNKNOWN}" for tool in ("cmake", "make")]
    cpu = job["cpu"]
    return [
        f"    modules loaded: {_listed(job['modules_loaded'])}",
        f"    compilers: {', '.join(compilers)}",
        f"    tools: {', '.join(tools)}",
        f"    cpu: {cpu['arch'] or UNKNOWN}, {cpu['model'] or UNKNOWN}, "
        f"{_show(cpu['cores'])} cores",
        f"    module setup file sha256 {job['module_init_sha256']}",
    ]


def _reported_lines(job: Optional[dict[str, Any]]) -> list[str]:
    if job is None:
        return [f"  {HEAD_REPORTED}", f"    {NO_REPORT}"]
    seconds = ", ".join(f"{stage} {_show(job['seconds'][stage])}" for stage in TIMED_STAGES)
    return [
        f"  {HEAD_REPORTED}",
        f"    outcome {job['outcome']}   stage {job['stage']}   exit status "
        f"{_show(job['exit_status'])}",
        f"    namespace made with {job['isolation']}   node {_show(job['node'])}",
        f"    seconds: {seconds}",
        *_toolchain_lines(job),
        f"    values the job left out: {_show(job['dropped'])}; values UMRS rejected: "
        f"{_show(job['rejected'])}",
    ]


def lines(build: Any) -> list[str]:
    """The "Build" block of ``r4 job receipt``; [] when the receipt has no
    build. Every line is r4's own words around checked values."""
    view = checked(build)
    if view is None:
        return []
    out = [
        f"Build: {view['outcome']}",
        *_signed_lines(view["signed"]),
        *_recorded_lines(view["recorded_by_umrs"]),
        *_reported_lines(view["reported_by_job"]),
    ]
    if view["unfit"]:
        out.append(
            f"  {view['unfit']} values did not fit r4's own patterns: they are left out "
            "or shown as unknown."
        )
    return out


# ── the table of a toolchain sweep (ADR-141 D-6, slice 5) ───────────────────
# ``GET /umrs/workflows/{name}/build/sweeps/{sweep_id}``: one row for each
# member, read from its job and its stored build receipt. The three classes
# keep the receipt's keys and headings. The served ``note`` is not read: the
# sentence printed is :data:`SWEEP_NOTE`.

SWEEP_NOTE = (
    "Build seconds are the job's own report of how long each build stage took. "
    "They are not the speed of the built code, and nothing here is ranked."
)
NOT_QUEUED = "not queued"
MAX_SWEEP_ROWS = 16
BOUND_KEYS = ("builds", "cpus", "seconds_each", "cpu_seconds_total")
_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,31}")
_SWEEP_ID = re.compile(r"bsw-[0-9a-f]{24}")
_PLAIN = re.compile(r"[A-Za-z0-9_][A-Za-z0-9 ._@+:/-]{0,127}")
_WHO = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._@+-]{0,127}")
_STATUS = re.compile(r"[a-z_]{1,32}")
_STAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})?"
)


def _stated(value: Any, build: Any, *args: Any) -> Any:
    """``build(value, *args)``; None stays None. What the site does not state
    yet (a job not queued, a build not ended) is not a value that did not
    fit, and it is shown as ``unknown`` all the same."""
    return None if value is None else build(value, *args)


def _artefact(raw: Any, reader: _Reader) -> dict[str, Any]:
    held = reader.obj(raw)
    return {
        "artefact_sha256": _stated(held.get("artefact_sha256"), reader.text, _HEX64),
        "artefact_size": _stated(held.get("artefact_size"), reader.num),
    }


def _sweep_report(raw: Any, reader: _Reader) -> dict[str, Any]:
    """The part of the job's own report a sweep's table shows."""
    job = reader.obj(raw)
    seconds, compilers = reader.obj(job.get("seconds")), reader.obj(job.get("compilers"))
    return {
        "compilers": {key: _compiler(compilers.get(key), reader) for key in COMPILER_KEYS},
        "seconds": {stage: _stated(seconds.get(stage), reader.num) for stage in TIMED_STAGES},
    }


def _signed_toolchain(raw: Any, reader: _Reader) -> dict[str, Any]:
    return _toolchain(reader.obj(raw), reader)


def _sweep_row(raw: Any, reader: _Reader) -> dict[str, Any]:
    row = reader.obj(raw)
    return {
        "label": reader.text(row.get("label"), _LABEL),
        "job_id": _stated(row.get("job_id"), reader.text, _JOB_ID),
        "status": _stated(row.get("status"), reader.text, _STATUS),
        "outcome": _stated(row.get("outcome"), reader.word, OUTCOMES),
        "signed": _stated(row.get("signed"), _signed_toolchain, reader),
        "recorded_by_umrs": _stated(row.get("recorded_by_umrs"), _artefact, reader),
        "reported_by_job": _stated(row.get("reported_by_job"), _sweep_report, reader),
    }


def _sweep_summary(raw: Any, reader: _Reader) -> dict[str, Any]:
    sweep = reader.obj(raw)
    bound = reader.obj(sweep.get("bound"))
    return {
        "sweep_id": reader.text(sweep.get("sweep_id"), _SWEEP_ID),
        "workflow_name": reader.text(sweep.get("workflow_name"), _PLAIN),
        "version": reader.text(sweep.get("version"), _PLAIN),
        "project_id": reader.text(sweep.get("project_id"), _PLAIN),
        "user_id": reader.text(sweep.get("user_id"), _WHO),
        "created_at": reader.text(sweep.get("created_at"), _STAMP),
        "bound": {key: reader.num(bound.get(key)) for key in BOUND_KEYS},
        "labels": reader.texts(sweep.get("labels"), _LABEL),
    }


def checked_sweep(answer: Any) -> dict[str, Any]:
    """One sweep and its rows, built again from checked values only: what
    ``r4 hpc sweep show`` prints and what its ``--json`` carries. ``note``
    is r4's own sentence; ``unfit`` counts the values left out or shown as
    ``unknown``."""
    reader = _Reader()
    view = _sweep_summary(answer, reader)
    rows = reader.rows(reader.obj(answer).get("rows"), MAX_SWEEP_ROWS)
    view["rows"] = [_sweep_row(row, reader) for row in rows]
    return {**view, "note": SWEEP_NOTE, "unfit": reader.dropped}


def checked_sweeps(answer: Any) -> dict[str, Any]:
    """The list of ``r4 hpc sweep list``, built again as :func:`checked_sweep`
    builds one."""
    reader = _Reader()
    rows = reader.rows(reader.obj(answer).get("sweeps"), 200)
    sweeps = [_sweep_summary(row, reader) for row in rows]
    return {"sweeps": sweeps, "unfit": reader.dropped}


def _table(head: list[str], rows: list[list[str]]) -> list[str]:
    """Aligned columns under *head*, indented as a block of a heading."""
    widths = [max(len(cell) for cell in column) for column in zip(head, *rows, strict=True)]
    return [
        "    "
        + "   ".join(cell.ljust(width) for cell, width in zip(row, widths, strict=True)).rstrip()
        for row in [head, *rows]
    ]


def _named(compilers: dict[str, str]) -> str:
    named = [f"{key} {compilers[key]}" for key in COMPILER_KEYS if compilers[key]]
    return _listed(named, "none named")


def _signed_cells(signed: Optional[dict[str, Any]]) -> list[str]:
    if signed is None:
        return [UNKNOWN] * 4
    flags = [
        f"{key}: {' '.join(signed['flags'][key])}" for key in FLAG_KEYS if signed["flags"][key]
    ]
    return [
        _listed(signed["modules"]),
        _named(signed["compilers"]),
        _listed(flags),
        _listed(signed["defines"]),
    ]


def _recorded_cells(row: dict[str, Any]) -> list[str]:
    recorded = row["recorded_by_umrs"] or {}
    digest = recorded.get("artefact_sha256")
    short = digest[:16] if digest and digest != UNKNOWN else UNKNOWN
    return [
        row["job_id"] or NOT_QUEUED,
        _show(row["status"]),
        _show(row["outcome"]),
        short,
        _show(recorded.get("artefact_size")),
    ]


def _reported_cells(job: Optional[dict[str, Any]]) -> list[str]:
    if job is None:
        return ["no report", *([UNKNOWN] * len(TIMED_STAGES))]
    compilers = [
        f"{key} {job['compilers'][key]['name']} {job['compilers'][key]['version'] or UNKNOWN}"
        for key in COMPILER_KEYS
        if job["compilers"][key]["name"]
    ]
    seconds = [_show(job["seconds"][stage]) for stage in TIMED_STAGES]
    return [_listed(compilers, "none named"), *seconds]


def _sweep_head(view: dict[str, Any]) -> list[str]:
    bound = {key: _show(view["bound"][key]) for key in BOUND_KEYS}
    return [
        f"Sweep {view['sweep_id']}: {view['workflow_name']}@{view['version']}, project "
        f"{view['project_id']}, by {view['user_id']}, recorded {view['created_at']}",
        f"  bound: {bound['builds']} builds × {bound['cpus']} cpus × {bound['seconds_each']} "
        f"seconds each = {bound['cpu_seconds_total']} CPU-seconds at most",
    ]


def sweep_lines(view: dict[str, Any]) -> list[str]:
    """The table of ``r4 hpc sweep show`` for a :func:`checked_sweep` view:
    one row for each variant under each of the receipt's three headings."""
    rows = view["rows"]
    signed = [[row["label"], *_signed_cells(row["signed"])] for row in rows]
    recorded = [[row["label"], *_recorded_cells(row)] for row in rows]
    reported = [[row["label"], *_reported_cells(row["reported_by_job"])] for row in rows]
    seconds = [f"{stage} s" for stage in TIMED_STAGES]
    out = [
        *_sweep_head(view),
        f"  {HEAD_SIGNED}",
        *_table(["label", "modules", "compilers", "flags", "defines"], signed),
        f"  {HEAD_RECORDED}",
        *_table(["label", "job", "status", "outcome", "artefact sha256", "bytes"], recorded),
        f"  {HEAD_REPORTED}",
        *_table(["label", "compilers and versions", *seconds], reported),
        f"  {SWEEP_NOTE}",
    ]
    if view["unfit"]:
        out.append(
            f"  {view['unfit']} values did not fit r4's own patterns: they are left out "
            "or shown as unknown."
        )
    return out


__all__ = [
    "ARTEFACT_NOTE",
    "GATE_LABEL",
    "HEAD_RECORDED",
    "HEAD_REPORTED",
    "HEAD_SIGNED",
    "NO_REPORT",
    "SWEEP_NOTE",
    "checked",
    "checked_sweep",
    "checked_sweeps",
    "lines",
    "sweep_lines",
    "with_checked",
]
