"""A site's drift report as R4 reads it (ADR-141 slice 6).

``GET {prefix}/sites/me/capabilities/drift`` answers, for a site admin, where
the site's declared profile and its measured record disagree. UMRS compares
(the declaration exists only there) and serves typed values; R4 writes every
sentence itself.

Four rules hold for every reader of a :class:`DriftReport`:

* the report changes nothing (:data:`CLOSING`): the declared profile stays the
  site's policy, and a measured value is not the allowed limit;
* absence is not a fact: a kind is a finding, agreed or not compared, and R4
  reads "agreed" only from the site's own ``agreed`` list. An empty list of
  partitions is "nothing declared to compare", never "no drift", and a flag
  that did not change prints nothing. A finding is kept only when the report
  itself lets it stand: its own values show it, a record was measured and the
  declaration read, a listing kind has a listing read in full, and the site
  named the kind once in the partition;
* everything served is text the cluster or the site chose. :func:`parse`
  keeps none of it as served: a kind, a reason, a lane and a source are words
  of a closed set, a name fits the partition charset, a number is a whole
  number, a date has one form. What does not fit is dropped and counted
  (:attr:`DriftReport.dropped`), and the count is printed. Unknown keys are
  never read; the served site name is ignored;
* a person reads it, never an agent: the client refuses first, the request is
  marked where an agent acts (:mod:`r4.actor`) so the site refuses it, and the
  shell fence asks. There is no tool, no prompt block and no cache.

Eight kinds are compared. Not in this slice: CPUs and memory per node (the
scheduler's listing gives a minimum there), GPU memory, a refused survey job
(``r4 hpc capabilities`` shows it), the gate's override block and ``gpu_form``.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable, NamedTuple, Optional, Union

from .site_record import _PARTITION, _WHEN, _Drops, _fits, _int, _items, _num, _rows

Value = Union[int, str, None]

FORMAT = 1
MAX_PARTITIONS = 64

STATUSES = ("measured", "stale", "never", "unreadable")
_SERVED_STATUSES = ("measured", "stale", "never")
DECLARATIONS = ("read", "unreadable")
LANES = ("step", "serving", "profile")
SOURCES = ("profile", "no_profile", "site")
GPU_VENDORS = ("nvidia", "amd")
KINDS = (
    "partition_not_listed",
    "time_above_max",
    "gpu_not_listed",
    "gpus_above_node",
    "gpu_type_not_listed",
    "nodes_above_partition",
    "arch_differs",
    "gpu_vendor_differs",
)

#: Why a kind was not compared, each with R4's own phrase.
WHY_TEXT = {
    "no_record": "no record was measured",
    "incomplete_listing": "the scheduler's listing was not read in full",
    "not_listed": "the partition is not in the scheduler's listing",
    "no_value": "the declaration or the record holds no value to compare",
    "no_profile": "the partition has no profile entry",
    "not_surveyed": "no compute node of the partition was surveyed",
    "pending": "the compute-node survey is pending",
    "not_measured": "the compute-node survey did not measure the node",
    "part_error": "the survey could not read that part of the node",
    "no_compute_part": "the record has no compute-node part",
    "not_applicable": "the declaration asks nothing to compare",
}
WHYS = tuple(WHY_TEXT)

CLOSING = (
    "This report changes nothing: the declared profile stays the site's policy, "
    "and a measured value is not the allowed limit."
)
NOTHING_DECLARED = "nothing declared to compare"
DECLARATION_UNREADABLE = "the site's declaration could not be read: nothing was compared."
DECLARATION_UNSTATED = (
    "the site did not say whether its declaration could be read: nothing was compared."
)
LISTING_INCOMPLETE = (
    "the scheduler's listing in this record was not read in full: nothing was compared against it."
)
LISTING_UNSTATED = (
    "the site did not say whether the scheduler's listing was read in full: "
    "nothing was compared against it."
)
FLAGS_CHANGED = "the site's execution flags are not the ones this record was measured with."
TARGETS_CHANGED = (
    "the step lane's partitions are not the ones this record surveyed: "
    "a compute-node entry may be of a partition no longer declared."
)
ENTRIES_DROPPED = "{n} entries could not be read"
PARTITIONS_PAST_LIMIT = (
    "{n} declared partitions are past the report's limit and are not shown: "
    "nothing is said about them."
)
NAMES_NOT_SERVED = "{n} declared partition names could not be served: nothing is said about them."
NOTHING_COMPARED = "nothing was compared"
AGREED = "compared and agreed: {kinds}"
NOT_COMPARED = "not compared ({why}): {kinds}"
ONE_NODE = " (one node of {n} node groups)"

_SOURCE_TEXT = {
    "profile": "from its profile entry, written or default",
    "no_profile": "no profile entry, the default",
}

_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
#: A CPU architecture as the node survey may name it (UMRS ``_CPU_ARCH``).
_ARCH = re.compile(r"[a-z0-9_]{1,16}")
#: A GPU type as a profile's gres may name it (UMRS ``_GPU_TYPE``).
_GPU_TYPE = re.compile(r"[A-Za-z0-9_.-]{1,64}")
_NOT_LISTED = "partition_not_listed"

Check = Optional[Callable[[Any], Value]]


def _arch(value: Any) -> Value:
    return value if _fits(value, _ARCH) else None


def _gpu_type(value: Any) -> Value:
    return value if _fits(value, _GPU_TYPE) else None


def _vendor(value: Any) -> Value:
    return value if isinstance(value, str) and value in GPU_VENDORS else None


def _any(_declared: Any, _measured: Any) -> bool:
    return True


def _above(declared: Any, measured: Any) -> bool:
    return bool(declared > measured)


def _above_a_count(declared: Any, measured: Any) -> bool:
    """Above a count that is there: a measured 0 is another kind's finding."""
    return bool(1 <= measured < declared)


def _spans_above(declared: Any, measured: Any) -> bool:
    """More than one node, and more than listed: one node asks no span."""
    return bool(declared > 1 and declared > measured)


def _differs(declared: Any, measured: Any) -> bool:
    return bool(declared != measured)


class _Spec(NamedTuple):
    """How one kind is re-checked and said. A value without a check is not
    read: its sentence does not use it. ``holds`` is what the two values must
    show for the kind to be a finding at all: one whose own numbers refute it
    is dropped. A kind that is not ``node`` is compared against the
    scheduler's listing."""

    text: str
    declared: Check = None
    measured: Check = None
    sources: tuple[str, ...] = ("site",)  # what the site serves for the kind
    holds: Callable[[Any, Any], bool] = _any
    lanes: bool = False  # the sentence names the lanes
    node: bool = False  # the measured side is one surveyed node
    step: bool = False  # compared only for a partition of the step lane


_SPECS: dict[str, _Spec] = {
    "partition_not_listed": _Spec(
        "partition {p} is declared for the {lanes} and is not in the scheduler's "
        "listing as the survey account saw it ({date}).",
        lanes=True,
    ),
    "time_above_max": _Spec(
        "the step lane's time limit ({d} s) is above partition {p}'s maximum time "
        "as listed ({m} s, {date}).",
        _num,
        _num,
        holds=_above,
        step=True,
    ),
    "gpu_not_listed": _Spec(
        "the step lane asks a GPU on partition {p} for a step that needs one; "
        "the scheduler's listing names none there ({date}).",
        sources=("profile", "site"),
        step=True,
    ),
    "gpus_above_node": _Spec(
        "the declared GPU count for a job on partition {p} is {d}; "
        "the largest count a node there lists is {m} ({date}).",
        _num,
        _num,
        sources=("profile", "site"),
        holds=_above_a_count,
        step=True,
    ),
    "gpu_type_not_listed": _Spec(
        "the profile's gres names GPU type {d}; the listing of partition {p} "
        "names GPUs but not that type ({date}).",
        _gpu_type,
        sources=("profile",),
    ),
    "nodes_above_partition": _Spec(
        "the profile lets a step span {d} nodes on partition {p}; "
        "the partition lists {m} ({date}).",
        _num,
        _num,
        sources=("profile",),
        holds=_spans_above,
    ),
    "arch_differs": _Spec(
        "the effective architecture for partition {p} is {d} ({src}); "
        "the node surveyed on {date} is {m}.",
        _arch,
        _arch,
        sources=("profile", "no_profile"),
        holds=_differs,
        node=True,
    ),
    "gpu_vendor_differs": _Spec(
        "the effective profile of partition {p} says GPU vendor {d}; "
        "the node surveyed on {date} showed {m}.",
        _vendor,
        _vendor,
        sources=("profile",),
        holds=_differs,
        node=True,
    ),
}


@dataclass(frozen=True)
class Finding:
    """One disagreement, every value re-checked. ``declared`` and ``measured``
    are None for a kind whose sentence names neither."""

    kind: str
    declared: Value
    measured: Value
    source: str
    at: str  # when the measured side was measured; "" when the site gave none
    node_groups: int


@dataclass(frozen=True)
class PartitionDrift:
    """One declared partition. A kind is in at most one of the three lists;
    ``dropped`` counts the entries of this partition R4 could not read."""

    name: str
    lanes: tuple[str, ...]
    findings: tuple[Finding, ...]
    agreed: tuple[str, ...]
    unknown: tuple[tuple[str, str], ...]  # (kind, why)
    dropped: int = 0


@dataclass(frozen=True)
class DriftReport:
    """A site's drift report after the re-check. ``site`` is R4's own name."""

    site: str
    status: str  # one of STATUSES
    measured_at: str = ""
    digest: str = ""
    declaration: str = ""  # one of DECLARATIONS, "" when the site did not say
    complete_listing: Optional[bool] = None  # None = not said
    flags_changed: bool = False  # True only when the site said so
    targets_changed: bool = False
    partitions: tuple[PartitionDrift, ...] = ()
    partitions_dropped: int = 0  # past the site's limit
    names_dropped: int = 0  # names the site could not serve
    dropped: int = 0  # what R4's own re-check dropped, everywhere


def blank(site: str, status: str = "unreadable") -> DriftReport:
    return DriftReport(site=site, status=status)


# ── the re-check ─────────────────────────────────────────────────────────────

_BAD = object()


def _closed(value: Any, allowed: tuple[str, ...]) -> bool:
    return isinstance(value, str) and value in allowed


def _checked(check: Check, value: Any) -> Any:
    """The value as ``check`` rebuilds it; None without a check (not read);
    ``_BAD`` when it does not fit."""
    if check is None:
        return None
    kept = check(value)
    return _BAD if kept is None else kept


def _when_or_bad(value: Any) -> Any:
    """A date-time, "" when absent, ``_BAD`` otherwise: a finding is never
    dated by text R4 could not check."""
    if value is None or value == "":
        return ""
    return value if _fits(value, _WHEN) else _BAD


def _count_or_bad(value: Any) -> Any:
    if value is None:
        return 0
    number = _num(value)
    return _BAD if number is None else number


def _spec_of(raw: Any) -> Optional[_Spec]:
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    return _SPECS.get(kind) if isinstance(kind, str) else None


def _in_lane(spec: _Spec, lanes: tuple[str, ...]) -> bool:
    """Whether a partition of ``lanes`` can hold the kind: a step-lane kind
    needs the step lane, and a sentence that names the lanes needs one."""
    if spec.step:
        return "step" in lanes
    return bool(lanes) or not spec.lanes


def _values(spec: _Spec, raw: dict[str, Any]) -> Optional[tuple[Any, Any, str, int]]:
    """The four values a sentence may use, or None when one does not fit."""
    values = (
        _checked(spec.declared, raw.get("declared")),
        _checked(spec.measured, raw.get("measured")),
        _when_or_bad(raw.get("at")),
        _count_or_bad(raw.get("node_groups")),
    )
    return None if any(value is _BAD for value in values) else values


def _finding(raw: Any, lanes: tuple[str, ...]) -> Optional[Finding]:
    """One finding, or None when a value its sentence needs does not fit, the
    partition is not of the kind's lane, or its own values refute it."""
    spec = _spec_of(raw)
    if spec is None or not _in_lane(spec, lanes):
        return None
    values = _values(spec, raw)
    if values is None or not _closed(raw.get("source"), spec.sources):
        return None
    if not spec.holds(values[0], values[1]):
        return None
    return Finding(raw["kind"], values[0], values[1], raw["source"], values[2], values[3])


def _unknown(raw: Any) -> Optional[tuple[str, str]]:
    if not isinstance(raw, dict):
        return None
    kind, why = raw.get("kind"), raw.get("why")
    return (str(kind), str(why)) if _closed(kind, KINDS) and _closed(why, WHYS) else None


def _lane(raw: Any, _drops: _Drops) -> Optional[str]:
    return raw if _closed(raw, LANES) else None


def _lanes(value: Any, drops: _Drops) -> tuple[str, ...]:
    served = _rows(value, len(LANES), _lane, drops)
    return tuple(lane for lane in LANES if lane in served)


def _kinds_in(value: Any) -> list[str]:
    """The kinds a served list names, read or not: a finding R4 drops for a
    value still says what the site claimed of its kind."""
    items = value[: len(KINDS)] if isinstance(value, list) else []
    named = [item.get("kind") if isinstance(item, dict) else item for item in items]
    return [str(kind) for kind in named if _closed(kind, KINDS)]


class _Scope(NamedTuple):
    """What the report as a whole lets a partition say."""

    compared: bool  # a record was measured and the declaration was read
    listing: bool  # the site said the scheduler's listing was read in full


class _Entries:
    """Reads one partition's three lists so that they cannot contradict the
    report or each other. A finding or an agreement is kept only when

    * something was compared at all (:class:`_Scope`);
    * a listing kind has a listing read in full behind it, and the partition
      is not itself a ``partition_not_listed`` finding (the other listing
      kinds are then not compared);
    * the site named the kind once: a kind in two places is neither a finding
      nor agreed. "Not compared" claims nothing, so it is kept, once.
    """

    def __init__(self, raw: dict[str, Any], lanes: tuple[str, ...], scope: _Scope) -> None:
        found = _kinds_in(raw.get("findings"))
        named = found + _kinds_in(raw.get("agreed")) + _kinds_in(raw.get("unknown"))
        self.lanes, self.scope = lanes, scope
        self.twice = {kind for kind in named if named.count(kind) > 1}
        self.absent = _NOT_LISTED in found
        self.unknown_seen: set[str] = set()

    def _may_say(self, kind: str) -> bool:
        if not self.scope.compared or kind in self.twice:
            return False
        if _SPECS[kind].node:
            return True
        return self.scope.listing and not (self.absent and kind != _NOT_LISTED)

    def finding(self, raw: Any, _drops: _Drops) -> Optional[Finding]:
        found = _finding(raw, self.lanes)
        return found if found is not None and self._may_say(found.kind) else None

    def agreed(self, raw: Any, _drops: _Drops) -> Optional[str]:
        if not _closed(raw, KINDS) or (_SPECS[raw].step and "step" not in self.lanes):
            return None
        return raw if self._may_say(raw) else None

    def unknown(self, raw: Any, _drops: _Drops) -> Optional[tuple[str, str]]:
        row = _unknown(raw)
        if row is None or row[0] in self.unknown_seen:
            return None
        self.unknown_seen.add(row[0])
        return row


def _partition(raw: Any, scope: _Scope, seen: set[str], drops: _Drops) -> Optional[PartitionDrift]:
    """One partition; None for a name outside the charset or seen before."""
    if not isinstance(raw, dict) or not _fits(raw.get("name"), _PARTITION):
        return None
    name = raw["name"]
    if name in seen:
        return None
    seen.add(name)
    cut = _Drops(drops)
    lanes = _lanes(raw.get("lanes"), cut)
    entries, cap = _Entries(raw, lanes, scope), len(KINDS)
    findings = _rows(raw.get("findings"), cap, entries.finding, cut)
    unknown = _rows(raw.get("unknown"), cap, entries.unknown, cut)
    agreed = _rows(raw.get("agreed"), cap, entries.agreed, cut)
    return PartitionDrift(name, lanes, tuple(findings), tuple(agreed), tuple(unknown), cut.n)


def _partitions(value: Any, scope: _Scope, drops: _Drops) -> tuple[PartitionDrift, ...]:
    """The served partitions, at most :data:`MAX_PARTITIONS`. A missing list
    is no empty list: it counts as one entry R4 could not read."""
    if value is None:
        drops.add()
    seen: set[str] = set()
    kept = []
    for raw in _items(value, MAX_PARTITIONS, drops):
        part = _partition(raw, scope, seen, drops)
        if part is None:
            drops.add()
        else:
            kept.append(part)
    return tuple(kept)


def _word(value: Any, allowed: tuple[str, ...], drops: _Drops) -> str:
    """A word of ``allowed``; "" when absent, and "" with a counted drop else."""
    if _closed(value, allowed):
        return str(value)
    if value is not None:
        drops.add()
    return ""


def _pattern(value: Any, pattern: re.Pattern[str], drops: _Drops) -> str:
    if _fits(value, pattern):
        return str(value)
    if value is not None:
        drops.add()
    return ""


def _said(value: Any, drops: _Drops) -> Optional[bool]:
    """A real boolean, else None (counted unless absent)."""
    if isinstance(value, bool):
        return value
    if value is not None:
        drops.add()
    return None


def _parse(site: str, body: Any) -> DriftReport:
    if not isinstance(body, dict) or _num(body.get("format")) != FORMAT:
        return blank(site)
    status = body.get("status")
    if not _closed(status, _SERVED_STATUSES):
        return blank(site)
    drops = _Drops()
    declaration = _word(body.get("declaration"), DECLARATIONS, drops)
    listing = _said(body.get("complete_listing"), drops)
    scope = _Scope(status != "never" and declaration == "read", listing is True)
    partitions = _partitions(body.get("partitions"), scope, drops)
    return DriftReport(
        site=site,
        status=str(status),
        measured_at=_pattern(body.get("measured_at"), _WHEN, drops),
        digest=_pattern(body.get("digest"), _DIGEST, drops),
        declaration=declaration,
        complete_listing=listing,
        flags_changed=_said(body.get("flags_changed"), drops) is True,
        targets_changed=_said(body.get("targets_changed"), drops) is True,
        partitions=partitions,
        partitions_dropped=_int(body.get("partitions_dropped"), drops),
        names_dropped=_int(body.get("names_dropped"), drops),
        dropped=drops.n,
    )


def parse(site: str, body: Any) -> DriftReport:
    """The served ``body`` as a :class:`DriftReport` named ``site``. Never
    raises: what cannot be read as a report at all is ``unreadable``."""
    try:
        return _parse(site, body)
    except Exception:  # noqa: BLE001 - hostile text never becomes a traceback
        return blank(site)


def read(client: Any, *, site: str = "", timeout: float = 10.0) -> DriftReport:
    """Read and parse the site's drift report through ``client``. Nothing is
    cached. Raises as the client does: it refuses before any request where an
    agent acts, and the site's refusals (not an admin, an older server) are
    the caller's to say."""
    return parse(site, client.site_capability_drift(timeout=timeout))


# ── the sentences ────────────────────────────────────────────────────────────


def _date(when: str) -> str:
    return when[:10] or "an unknown date"


def _lane_words(lanes: tuple[str, ...]) -> str:
    return f"{' and '.join(lanes)} {'lanes' if len(lanes) > 1 else 'lane'}"


def sentence(part: PartitionDrift, finding: Finding) -> str:
    """R4's own sentence for one finding: fixed text around re-checked values."""
    spec = _SPECS[finding.kind]
    text = spec.text.format(
        p=part.name,
        lanes=_lane_words(part.lanes),
        d=finding.declared,
        m=finding.measured,
        date=_date(finding.at),
        src=_SOURCE_TEXT.get(finding.source, ""),
    )
    if spec.node and finding.node_groups > 0:
        text = text[:-1] + ONE_NODE.format(n=finding.node_groups) + "."
    return text


def _unknown_lines(part: PartitionDrift) -> list[str]:
    """The kinds not compared, grouped by why. Never "agreed"."""
    lines = []
    for why in WHYS:
        kinds = [kind for kind, reason in part.unknown if reason == why]
        if kinds:
            lines.append(NOT_COMPARED.format(why=WHY_TEXT[why], kinds=", ".join(kinds)))
    return lines


def _partition_lines(part: PartitionDrift) -> list[str]:
    lanes = f" ({', '.join(part.lanes)})" if part.lanes else ""
    body = [f"- {sentence(part, finding)}" for finding in part.findings]
    if part.agreed:
        body.append(AGREED.format(kinds=", ".join(part.agreed)))
    body += _unknown_lines(part)
    if part.dropped:
        body.append(ENTRIES_DROPPED.format(n=part.dropped))
    return [
        f"  partition {part.name}{lanes}:",
        *(f"    {line}" for line in body or [NOTHING_COMPARED]),
    ]


def _header(report: DriftReport) -> str:
    day = _date(report.measured_at)
    fixed = {
        "measured": f"{report.site}: declared profile against the record measured {day}",
        "stale": f"{report.site}: declared profile against the STALE record measured {day}",
        "never": (
            f"{report.site}: no capability record was measured, so nothing was compared. "
            f"A site admin starts a check-up: r4 hpc checkup {report.site}"
        ),
    }
    unreadable = f"{report.site}: the drift report could not be read. Nothing is known from it."
    return fixed.get(report.status, unreadable)


def _nothing_declared(report: DriftReport) -> bool:
    """An empty list the site served whole, with its declaration read: only
    then is there nothing declared. Never said of a list R4 or the site cut."""
    cut = report.dropped + report.partitions_dropped + report.names_dropped
    return not report.partitions and cut == 0 and report.declaration == "read"


def _state_lines(report: DriftReport) -> list[str]:
    measured = report.status in ("measured", "stale")
    checks = (
        (report.declaration == "unreadable", DECLARATION_UNREADABLE),
        (report.declaration == "", DECLARATION_UNSTATED),
        (measured and report.complete_listing is False, LISTING_INCOMPLETE),
        (measured and report.complete_listing is None, LISTING_UNSTATED),
        (report.flags_changed, FLAGS_CHANGED),
        (report.targets_changed, TARGETS_CHANGED),
        (_nothing_declared(report), NOTHING_DECLARED),
    )
    return [f"  {text}" for on, text in checks if on]


def _count_lines(report: DriftReport) -> list[str]:
    counts = (
        (report.partitions_dropped, PARTITIONS_PAST_LIMIT),
        (report.names_dropped, NAMES_NOT_SERVED),
        (report.dropped, ENTRIES_DROPPED),
    )
    return [f"  {text.format(n=count)}" for count, text in counts if count > 0]


def lines(report: DriftReport) -> list[str]:
    """The report for a person. It always ends with :data:`CLOSING`."""
    out = [_header(report)]
    if report.status != "unreadable":
        out += _state_lines(report)
        for part in report.partitions:
            out += _partition_lines(part)
        out += _count_lines(report)
    return [*out, f"  {CLOSING}"]


# ── the summary (--json) ─────────────────────────────────────────────────────


def _finding_row(part: PartitionDrift, finding: Finding) -> dict[str, Any]:
    row: dict[str, Any] = {"kind": finding.kind}
    for key in ("declared", "measured"):
        if getattr(finding, key) is not None:
            row[key] = getattr(finding, key)
    row.update(source=finding.source, at=finding.at, node_groups=finding.node_groups)
    row["text"] = sentence(part, finding)
    return row


def _partition_row(part: PartitionDrift) -> dict[str, Any]:
    return {
        "name": part.name,
        "lanes": list(part.lanes),
        "findings": [_finding_row(part, finding) for finding in part.findings],
        "agreed": list(part.agreed),
        "unknown": [{"kind": kind, "why": why} for kind, why in part.unknown],
        "dropped": part.dropped,
    }


def summary(report: DriftReport) -> dict[str, Any]:
    """The report as one dict of re-checked values only (the CLI's ``--json``).
    ``flags_changed`` and ``targets_changed`` are present only when true: a
    false one would read as "unchanged", which the site does not know."""
    out: dict[str, Any] = {
        "site": report.site,
        "status": report.status,
        "measured_at": report.measured_at,
        "digest": report.digest,
        "declaration": report.declaration,
        "complete_listing": report.complete_listing,
        "partitions": [_partition_row(part) for part in report.partitions],
        "partitions_dropped": report.partitions_dropped,
        "names_dropped": report.names_dropped,
        "dropped": report.dropped,
        "nothing_declared": _nothing_declared(report),
        "notes": [CLOSING],
    }
    out.update({key: True for key in ("flags_changed", "targets_changed") if getattr(report, key)})
    return out
