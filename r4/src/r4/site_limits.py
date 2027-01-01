"""A plan against the site's measured record: warnings only (ADR-141 D-1, D-5).

After UMRS answered a plan, R4 compares the values that answer states with
the site's measured record (:mod:`r4.site_record`) and says where they
disagree. Four rules hold:

* a finding is a warning, never a refusal: the plan stands as UMRS answered
  it, and the site's policy decides. Nothing here changes, fills or picks a
  value, ranks partitions, stores anything, or stops or repeats a plan call;
* absence is not a fact: no finding is made from a value that is unknown
  (``None``, a partition without a listed node group, a listing that is a
  lower bound for the count rules, a flag the site does not state, a record
  that is ``unsupported`` or ``unreadable``);
* the values compared are those of UMRS's own plan answer and of the
  workflow's definition package. R4 reads no sbatch argument itself, and
  compares like with like only: the answer's CPUs are those of one attempt
  over all its nodes, so they are held against all the CPUs the partition's
  listing can hold, never against one node. The planned time is not
  compared: the answer states the time of every array task together, not
  one job's (2026-12-30);
* every message is a fixed sentence. The only text in it that R4 did not
  write is a partition name that fits the record's own charset, whole
  numbers and a date, each as :mod:`r4.site_record` rebuilt it.

:func:`check_job_plan` and :func:`check_workflow` make the findings,
:func:`site_check` the dict a plan result carries under ``site_check``.
:func:`job_plan_check`, :func:`workflow_check` and :func:`refusal_hint` read
the record for a client and never raise: a failure is logged at debug and
reads as "no check".
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from typing import Any, Optional, TypeVar
from urllib.parse import quote

from . import site_record
from .site_record import PartitionView, SiteRecord

logger = logging.getLogger(__name__)

#: The one code of a check. It is never a UMRS refusal code.
CODE = "measured_mismatch"
NOTE_CHECK = (
    "These are warnings from the site's measured record, not refusals: the plan "
    "above stands and the site's policy decides. A value the record does not "
    "hold was not checked."
)
HINT_REFUSED = (
    "The refusal is the site's policy. hpc_capabilities shows what was measured "
    "at the site; measured values are not the allowed limit."
)
#: The closed set of :attr:`Finding.field`. No rule makes ``time`` in this
#: wave: UMRS's plan answer states no time of one job (see ``_PARTITION_RULES``).
FIELDS = ("partition", "time", "cpus", "gpus", "multi_node", "mpi")

#: Seconds R4 waits for the record, and for a workflow's definition package:
#: a plan is never held up by either.
RECORD_TIMEOUT = 3
_STALE = " (the site marks this record stale)"
#: A record that holds measurements.
_MEASURED = ("measured", "stale")
#: A site that answered with its declared flags (a record or none yet).
_DECLARED = ("measured", "stale", "never")

T = TypeVar("T")


@dataclass(frozen=True)
class Finding:
    """One place where a plan and the measured record disagree."""

    field: str  # one of FIELDS
    message: str  # a fixed sentence with whole numbers and a checked name
    #: ``{"partition", "field", "measured", "requested"}``: the partition
    #: (None for a site-wide flag), which measured value was compared and how
    #: the requested one is counted, and the two values.
    limit: dict[str, Any]


def _finding(field: str, message: str, partition: Optional[str], *limit: Any) -> Finding:
    """A finding; ``limit`` is ``(field, measured, requested)``."""
    names = ("field", "measured", "requested")
    return Finding(field, message, {"partition": partition, **dict(zip(names, limit))})


def _whole(value: Any) -> Optional[int]:
    """A whole number from 0 (a bool is not one), else None."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if value >= 0 else None


def _date(when: str) -> str:
    return when[:10] or "an unknown date"


def _present(found: list[Optional[Finding]]) -> list[Finding]:
    return [finding for finding in found if finding is not None]


# ── a script job's plan ──────────────────────────────────────────────────────


def _named_partition(plan: Mapping[str, Any]) -> Optional[str]:
    """The partition the plan answer names, when it fits the record's own
    charset for one; else None (the script or Slurm decides, or a text R4
    does not repeat)."""
    name = plan.get("partition")
    if not isinstance(name, str):
        return None
    return name if site_record._PARTITION.fullmatch(name) else None


def _missing(rec: SiteRecord, name: str) -> Optional[Finding]:
    """The plan's partition is not in a listing that was read in full."""
    if rec.lower_bound:
        return None
    message = (
        f"partition {name} is not in the site's measured listing "
        f"({_date(rec.measured_at)}); your own account may see more than the survey did."
    )
    return _finding("partition", message, name, "listed", False, name)


def _down(rec: SiteRecord, view: PartitionView, _plan: Mapping[str, Any]) -> Optional[Finding]:
    if view.available:
        return None
    message = f"partition {view.name} was down when measured ({_date(rec.measured_at)})."
    return _finding("partition", message, view.name, "available", False, view.name)


#: What the CPU and GPU rules compare (:attr:`Finding.limit` ``field``).
_CPUS_COMPARED = "cpus of the largest node x nodes; requested = one attempt, all its nodes"
_GPUS_COMPARED = "gpus per node; requested = one attempt, all its nodes"


def _cpus(rec: SiteRecord, view: PartitionView, plan: Mapping[str, Any]) -> Optional[Finding]:
    """The plan's CPUs against all the CPUs the partition can hold. UMRS's
    answer counts the CPUs of one attempt over all its nodes, so they are not
    held against one node: the bound is the largest node times the nodes
    listed, which no job of the partition goes above."""
    asked, room = _whole(plan.get("cpus")), view.cpus * view.nodes
    if asked is None or rec.lower_bound or room < 1 or asked <= room:
        return None
    message = (
        f"{asked} CPUs are above all the CPUs of partition {view.name} as measured "
        f"({view.nodes} nodes of at most {view.cpus} CPUs, {_date(rec.measured_at)})."
    )
    return _finding("cpus", message, view.name, _CPUS_COMPARED, room, asked)


def _gpus(rec: SiteRecord, view: PartitionView, plan: Mapping[str, Any]) -> Optional[Finding]:
    """A plan with GPUs on a partition whose complete listing names none.
    UMRS's answer counts the GPUs of one attempt, not per node, so a count
    above a measured count that is not 0 is no finding."""
    asked = _whole(plan.get("gpus"))
    if not asked or rec.lower_bound or view.gpus != 0:
        return None
    message = (
        f"partition {view.name} lists no GPU in the scheduler's listing ({_date(rec.measured_at)})."
    )
    return _finding("gpus", message, view.name, _GPUS_COMPARED, 0, asked)


#: No rule compares the planned time. ``attempt_seconds`` in UMRS's answer is
#: the time of every array task together (``script_estimate``), the answer
#: states neither one job's time nor that the job is an array, and R4 reads
#: no sbatch argument: a sentence about the partition's time limit would say
#: more than the answer does.
_PARTITION_RULES = (_down, _cpus, _gpus)


def _partition_findings(rec: SiteRecord, name: str, plan: Mapping[str, Any]) -> list[Finding]:
    view = next((row for row in rec.partitions if row.name == name), None)
    if view is None:
        return _present([_missing(rec, name)])
    if view.node_groups < 1:  # no listed node group: nothing is known of it
        return []
    return _present([rule(rec, view, plan) for rule in _PARTITION_RULES])


def _marked_stale(finding: Finding) -> Finding:
    return Finding(finding.field, finding.message + _STALE, finding.limit)


def check_job_plan(rec: SiteRecord, plan: Mapping[str, Any]) -> list[Finding]:
    """Where UMRS's answer to a script-job plan and ``rec`` disagree.

    Only the keys of the answer are read (``partition``, ``cpus``,
    ``gpus``); a key it lacks skips that rule, and a plan that names no
    partition has no finding. ``rec`` must be ``measured`` or ``stale``; a
    stale record says so in every message. A record whose site names the
    partitions as not measured has no finding at all: its rows are unknown."""
    if rec.status not in _MEASURED or not isinstance(plan, Mapping):
        return []
    if "partitions" in rec.login_errors:
        return []
    name = _named_partition(plan)
    if name is None:
        return []
    found = _partition_findings(rec, name, plan)
    if rec.status == "stale":
        return [_marked_stale(finding) for finding in found]
    return found


# ── a workflow's definition package ──────────────────────────────────────────


def _step_rows(package: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    steps = package.get("steps")
    if not isinstance(steps, list):
        return []
    return [step for step in steps if isinstance(step, Mapping)]


def _step_resources(default: Any, step: Mapping[str, Any]) -> Any:
    """What one step runs with, as UMRS resolves it: a gate runs nothing, a
    step's own ``resources`` replaces the workflow's whole, and only a step
    without one takes the workflow's."""
    if step.get("gate") or step.get("manual_gate"):
        return None
    own = step.get("resources")
    return default if own is None else own


def _resources(package: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """The ``resources`` objects the steps run with; the workflow's own
    alone when the package lists no step."""
    default, rows = package.get("resources"), _step_rows(package)
    found = [_step_resources(default, step) for step in rows] if rows else [default]
    return [item for item in found if isinstance(item, Mapping)]


def _multi_node(rec: SiteRecord, asked: list[Mapping[str, Any]]) -> Optional[Finding]:
    if rec.flags.get("multi_node") is not False:
        return None
    nodes = max((_whole(item.get("node_count")) or 0 for item in asked), default=0)
    if nodes <= 1:
        return None
    message = f"this workflow asks for {nodes} nodes; the site does not offer multi-node step runs."
    return _finding("multi_node", message, None, "multi_node", False, nodes)


def _mpi(rec: SiteRecord, asked: list[Mapping[str, Any]]) -> Optional[Finding]:
    """Only a ``parallelism`` the definition states is read: R4 applies no
    default of UMRS's."""
    if rec.flags.get("mpi") is not False:
        return None
    if all(item.get("parallelism") != "mpi" for item in asked):
        return None
    message = "this workflow uses MPI; the site does not offer MPI step runs."
    return _finding("mpi", message, None, "mpi", False, "mpi")


def check_workflow(rec: SiteRecord, package: Mapping[str, Any]) -> list[Finding]:
    """Where a workflow's typed resources and the flags the site declares
    disagree. ``package`` is the definition package; ``rec`` may be
    ``measured``, ``stale`` or ``never`` (the flags come from the site's
    declared profile, not from a survey). A flag not stated is unknown."""
    if rec.status not in _DECLARED or not isinstance(package, Mapping):
        return []
    return _flag_findings(rec, _resources(package))


def _flag_findings(rec: SiteRecord, asked: list[Mapping[str, Any]]) -> list[Finding]:
    return _present([_multi_node(rec, asked), _mpi(rec, asked)])


# ── the result ───────────────────────────────────────────────────────────────


def site_check(rec: SiteRecord, findings: list[Finding]) -> Optional[dict[str, Any]]:
    """The findings as the dict a plan result carries under ``site_check``;
    None when there is none."""
    if not findings:
        return None
    return {
        "code": CODE,
        "status": rec.status,
        "measured_at": rec.measured_at,
        "warnings": [asdict(finding) for finding in findings],
        "note": NOTE_CHECK,
    }


def warning_lines(check: Mapping[str, Any]) -> list[str]:
    """A :func:`site_check` dict as the lines ``r4 job plan`` prints."""
    head = f"! site record ({check['status']}, measured {_date(check['measured_at'])}): "
    return [head + row["message"] for row in check["warnings"]] + [f"! {NOTE_CHECK}"]


# ── for a client: these never raise ──────────────────────────────────────────


def _quiet(read: Callable[[], Optional[T]]) -> Optional[T]:
    """``read()``; anything it raises is logged at debug and reads as None."""
    try:
        return read()
    except Exception:  # noqa: BLE001 - a check never changes or stops a plan
        logger.debug("site check skipped", exc_info=True)
        return None


def _record(client: Any) -> SiteRecord:
    return site_record.for_client(client, timeout=RECORD_TIMEOUT)


def job_plan_check(client: Any, answer: Any) -> Optional[dict[str, Any]]:
    """The ``site_check`` of UMRS's ``answer`` to a script-job plan made
    through ``client``; None when there is no finding or no check."""

    def read() -> Optional[dict[str, Any]]:
        rec = _record(client)
        return site_check(rec, check_job_plan(rec, answer))

    return _quiet(read)


def _refuses_a_shape(rec: SiteRecord) -> bool:
    return rec.flags.get("multi_node") is False or rec.flags.get("mpi") is False


#: Seconds the two values read from a definition package are kept, and how
#: many workflows at most. Only ``node_count`` and ``parallelism`` of each
#: ``resources`` object are kept, never the package or its files.
PACKAGE_TTL = 300.0
_PACKAGE_CAP = 64
_PACKAGES: dict[tuple[Any, ...], tuple[float, list[Mapping[str, Any]]]] = {}
_LOCK = threading.Lock()
_clock = time.monotonic


def clear_cache() -> None:
    """Forget every workflow's kept values (tests)."""
    with _LOCK:
        _PACKAGES.clear()


def _planned(answer: Any) -> Optional[tuple[str, Optional[str]]]:
    """The workflow and the version UMRS's plan answer names; None when it
    names no workflow."""
    name = answer.get("workflow_name") if isinstance(answer, Mapping) else None
    if not isinstance(name, str) or not name:
        return None
    version = answer.get("version")
    return name, (str(version) if version not in (None, "") else None)


def _read_package(client: Any, name: str, version: Optional[str]) -> Any:
    """One bounded read of the definition package. The client's own
    ``workflows.definition_package`` waits its full default timeout, so the
    same route is asked here with :data:`RECORD_TIMEOUT`."""
    url = client.workflows._wf_url(f"/{quote(name, safe='')}/package")  # noqa: SLF001
    params = {"version": version} if version else None
    return client.http.get(url, params=params, timeout=RECORD_TIMEOUT)


def _kept(item: Mapping[str, Any]) -> Mapping[str, Any]:
    return {key: item.get(key) for key in ("node_count", "parallelism")}


def _source(answer: Any) -> str:
    """The digest of the files UMRS signed for this plan, "" when the answer
    states none. A version uploaded again after a delete has another."""
    digest = answer.get("source_sha256") if isinstance(answer, Mapping) else None
    return digest if isinstance(digest, str) else ""


def _asked(
    client: Any, name: str, version: Optional[str], source: str = ""
) -> list[Mapping[str, Any]]:
    """What the steps of ``name`` ask, from the cache while fresh. Only a
    version the plan answer states is kept: the default may move. The key
    holds the plan's source digest, so other files under the same version
    are read anew."""
    key = (*site_record._cache_key(client, ""), name, version, source)  # noqa: SLF001
    with _LOCK:
        hit = _PACKAGES.get(key)
    if hit is not None and _clock() - hit[0] < PACKAGE_TTL:
        return hit[1]
    package = _read_package(client, name, version)
    asked = [_kept(item) for item in _resources(package)] if isinstance(package, Mapping) else []
    if version is not None:
        with _LOCK:
            if len(_PACKAGES) >= _PACKAGE_CAP:
                _PACKAGES.clear()
            _PACKAGES[key] = (_clock(), asked)
    return asked


def workflow_check(
    client: Any, answer: Any, may_read: Callable[[], bool] = lambda: True
) -> Optional[dict[str, Any]]:
    """The ``site_check`` of the workflow UMRS's plan ``answer`` names. The
    definition package is read only when the site states a flag as false and
    ``may_read()`` allows it (the caller's policy for a describe read); the
    read is bounded by :data:`RECORD_TIMEOUT`, and a failed read is no check."""

    def read() -> Optional[dict[str, Any]]:
        rec, planned = _record(client), _planned(answer)
        if rec.status not in _DECLARED or not _refuses_a_shape(rec):
            return None
        if planned is None or not may_read():
            return None
        return site_check(rec, _flag_findings(rec, _asked(client, *planned, _source(answer))))

    return _quiet(read)


def refusal_hint(client: Any) -> Optional[str]:
    """:data:`HINT_REFUSED` when the site of ``client`` holds a measured
    record, else None. No measured value goes with a refusal."""

    def read() -> Optional[str]:
        return HINT_REFUSED if _record(client).status in _MEASURED else None

    return _quiet(read)


__all__ = [
    "CODE",
    "FIELDS",
    "HINT_REFUSED",
    "NOTE_CHECK",
    "Finding",
    "check_job_plan",
    "check_workflow",
    "clear_cache",
    "job_plan_check",
    "refusal_hint",
    "site_check",
    "warning_lines",
    "workflow_check",
]
