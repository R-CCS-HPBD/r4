"""``r4 hpc capabilities`` and ``r4 hpc checkup`` (ADR-141 D-1, D-4).

``capabilities`` prints what a site measured about itself: partitions and
their limits, one compute node of each surveyed partition, modules, tools and
file systems. ``checkup`` asks the site to measure again; it is a site admin's
own act at a terminal, never an agent's.

Three rules shape every line printed here:

* measured facts grant nothing: the view ends with that sentence, and r4
  refuses, picks or fills nothing from a record;
* absence is not a fact: an unknown count prints ``?``, a part the survey
  could not read prints ``not measured``, a listing the site could not
  read in full is marked as a lower bound, a value the re-check may have
  dropped prints ``unknown``, and facts an entry kept from an earlier survey
  are dated (``facts from <date>``), never shown as fresh. A known size is
  never rounded down to 0: under 1 GB it prints in MB;
* everything printed was rebuilt by :mod:`r4.site_record` from a closed
  schema. Only ``--json --raw`` prints the body as the site served it, and
  that is refused when an agent acts here.

This module imports nothing from :mod:`r4._cli.hpc`: the two handlers there
pass in what they resolve (the site names, ``_site_client``, ``_confirm``).
"""

from __future__ import annotations

import json
import sys
from argparse import Namespace
from typing import Any, Callable, Optional

CHECKUP_TIMEOUT_SEC = 200

RAW_REFUSAL = "--raw prints the record as the site served it; it is for a person's terminal."
RAW_NEEDS_JSON = "--raw goes with --json."
NO_SITES = "No HPC sites: register one with `r4 source add <name> <url>`."
CONFIRM = (
    "Run a site check-up at {site}? It runs a read-only survey on the login node "
    "and one 2-minute job per step-lane partition under the site's service account."
)
PENDING = (
    'Compute entries are pending: read "r4 hpc capabilities {site} --refresh" in a few minutes.'
)
NOTHING_PENDING = "No compute entry is pending: no compute-node job was started."

_NO_ANSWER = (
    "no answer within {n} s. The check-up may still be running at the site. "
    'Read "r4 hpc capabilities {site} --refresh" in a few minutes; do not start another.'
)
_NO_ROUTE = "{site}'s server has no check-up route (older server)."
#: The site's typed refusals of a check-up, each with its one sentence.
REFUSALS = {
    "auth.admin_required": (
        "only an admin of {site} starts a check-up. Ask the site's operator; "
        '"r4 hpc capabilities {site}" shows the record.'
    ),
    "hpcaccess.person_required": (
        "the site took this for an assistant's or a work level's request. "
        "Run it in your own terminal, outside a work level."
    ),
    "workflows.conflict": (
        "a check-up is running or began less than ten minutes ago. "
        'Read its progress: "r4 hpc capabilities {site} --refresh".'
    ),
    "workflows.lane_unavailable": (
        "{site} has no connected-HPC step lane; there is nothing to survey."
    ),
    "workflows.bad_gateway": (
        "the cluster's survey failed or could not read the partitions. "
        "The earlier record is kept; the cause is in the site's server log."
    ),
    "projects.unavailable": "{site}'s database does not answer; nothing was measured.",
}
_BY_STATUS = {404: _NO_ROUTE, 504: _NO_ANSWER}

_COLUMNS = ("PARTITION", "STATE", "MAX-TIME", "NODES", "CPUS", "MEM-GB", "GPUS", "COMPUTE-NODE")
_LEFT_COLUMNS = 3
_GB = 2**30
_MB = 2**20

#: An empty login part. The record does not say whether the site looked and
#: found none or left the part out, so the words claim neither.
_NONE_HELD = "none in this record"

#: Compute entries r4 could not read: "not surveyed" would claim too much.
_ENTRIES_DROPPED = (
    "  r4 could not read some compute-node entries of this record ({n}): a "
    "partition shown with ? under COMPUTE-NODE may have a survey after all."
)

SiteClient = Callable[[Optional[str]], Any]


# ── small texts ──────────────────────────────────────────────────────────────


def _day(when: str) -> str:
    return when[:10] or "an unknown date"


def _amount(size: int) -> str:
    """A known size: whole GB from 1 GB up, whole MB under it. Only 0 bytes
    print as ``0 GB``: a size above 0 is never rounded down to nothing."""
    if size >= _GB:
        return f"{size // _GB} GB"
    if size >= _MB:
        return f"{size // _MB} MB"
    return "<1 MB" if size > 0 else "0 GB"


def _count(number: int) -> str:
    """A count of a node's; ``?`` for 0. No node has 0 sockets or cores: a 0
    here is a value the node did not give or the re-check dropped."""
    return str(number) if number > 0 else "?"


def _size(size: int) -> str:
    """A size of a node's; ``? GB`` for 0 bytes (unknown, as in ``_count``)."""
    return _amount(size) if size > 0 else "? GB"


def _labelled(label: str, text: str, indent: str = "  ") -> str:
    return f"{indent}{label + ':':<14}{text}"


def _login_part(rec: Any, part: str, text: str) -> str:
    """One part of the login survey; a part the site could not read is not a zero."""
    return _labelled(part, "not measured" if part in rec.login_errors else text)


# ── the header and the flags ─────────────────────────────────────────────────


def _measured_header(rec: Any, word: str) -> str:
    collector = f" (collector {rec.collector})" if rec.collector else ""
    return f"{rec.site}: {word} {_day(rec.measured_at)}{collector}"


def _unreadable_header(rec: Any) -> str:
    why = f": {rec.error}" if rec.error else ""
    return f"{rec.site}: the capability record could not be read{why}. Nothing is known from it."


def _header(rec: Any) -> str:
    fixed = {
        "measured": _measured_header(rec, "measured"),
        "stale": _measured_header(rec, "STALE, measured"),
        "never": (
            f"{rec.site}: no capability record (none measured, or the site's store did "
            f"not answer). A site admin starts a check-up: r4 hpc checkup {rec.site}"
        ),
        "unsupported": (
            f"{rec.site}: this site's server does not serve a capability record "
            "(older server). Nothing was measured."
        ),
    }
    return fixed.get(rec.status) or _unreadable_header(rec)


def _flag_lines(rec: Any) -> list[str]:
    """The flags three ways: served true, served false, and not served at all
    (unknown, never "not offered")."""
    from ..site_record import FLAG_KEYS

    groups = (
        ("flags", [key for key in FLAG_KEYS if rec.flags.get(key) is True]),
        ("not offered", [key for key in FLAG_KEYS if rec.flags.get(key) is False]),
        ("not stated", [key for key in FLAG_KEYS if key not in rec.flags]),
    )
    return [_labelled(label, ", ".join(keys) or "-") for label, keys in groups]


# ── the partition table ──────────────────────────────────────────────────────


def _cpu_text(facts: Any) -> str:
    if "cpu" in facts.errors:
        return "CPU not measured"
    return f"{_count(facts.sockets)} sockets, {_count(facts.cores)} cores"


def _memory_text(facts: Any) -> str:
    if "memory" in facts.errors:
        return "memory not measured"
    return _size(facts.memory_bytes)


def _gpu_text(facts: Any) -> str:
    """The GPU models the survey job saw. Never a count: the job asked for at
    most one GPU, so its allocation is not the node."""
    if facts.gpu_models:
        return f"GPU {', '.join(facts.gpu_models)} (seen by the survey job)"
    if "gpus" in facts.errors or facts.lower_bound:
        return "GPU not measured"
    return "no GPU seen by the survey job"


def _node_text(facts: Any) -> str:
    return ", ".join((_cpu_text(facts), _memory_text(facts), _gpu_text(facts)))


def _attempt_text(view: Any) -> str:
    """A later attempt that did not replace the facts shown."""
    if not view.attempt_at or view.attempt_at <= view.compute_at:
        return ""
    reason = f" ({view.attempt_reason})" if view.attempt_reason else ""
    return f"; last attempt {_day(view.attempt_at)}{reason}"


def _measured_text(view: Any) -> str:
    node = f": {_node_text(view.facts)}" if view.facts is not None else ""
    return f"measured {_day(view.compute_at)}{node}{_attempt_text(view)}"


def _facts_from(view: Any) -> str:
    """The date of the facts an entry kept from an earlier survey."""
    return f"facts from {_day(view.compute_at)}"


def _pending_text(view: Any) -> str:
    if view.facts is None:
        return "pending"
    return f"pending ({_facts_from(view)})"


def _not_measured_text(view: Any) -> str:
    """Why and when the last survey failed; the facts an earlier one
    measured are named with their own date, never as this attempt's."""
    why = view.reason or view.attempt_reason
    reason = f" ({why})" if why else ""
    tried = f", tried {_day(view.attempt_at)}" if view.attempt_at else ""
    kept = f"; {_facts_from(view)}" if view.facts is not None else ""
    return f"not measured{reason}{tried}{kept}"


_COMPUTE_TEXT: dict[str, Callable[[Any], str]] = {
    "measured": _measured_text,
    "pending": _pending_text,
    "not_measured": _not_measured_text,
}


def _compute_text(view: Any, entries_dropped: bool = False) -> str:
    """What is known of the partition's node. Without an entry it is
    ``not surveyed``, or ``?`` when r4 could not read some entries of the
    record: this partition may have a survey after all."""
    render = _COMPUTE_TEXT.get(view.compute)
    if render:
        return render(view)
    return "?" if entries_dropped else "not surveyed"


def _memory_gb(memory_mb: int) -> str:
    """``MEM-GB``; a memory above 0 and under 1 GB is ``<1``, not 0."""
    return "<1" if 0 < memory_mb < 1024 else str(memory_mb // 1024)


def _listed_cells(view: Any) -> tuple[str, ...]:
    """State and counts as the scheduler listed them; ``?`` for a partition
    the listing holds no node group of (a compute entry alone, or rows the
    re-check dropped): nothing is known, which is not "down" or 0."""
    if view.node_groups == 0:
        return ("?", view.max_time or "?", "?", "?", "?")
    state = "up" if view.available else "down"
    counts = (str(view.nodes), str(view.cpus), _memory_gb(view.memory_mb))
    return (state, view.max_time or "?", *counts)


def _cells(view: Any, entries_dropped: bool = False) -> tuple[str, ...]:
    gpus = "?" if view.gpus is None else str(view.gpus)
    return (view.name, *_listed_cells(view), gpus, _compute_text(view, entries_dropped))


def _aligned(row: tuple[str, ...], widths: list[int]) -> str:
    cells = [
        cell.ljust(width) if index < _LEFT_COLUMNS else cell.rjust(width)
        for index, (cell, width) in enumerate(zip(row, widths))
    ]
    return "  " + "  ".join([*cells, row[-1]]).rstrip()


def _lower_bound_line(rec: Any) -> str:
    """A number only when the site gave one. Its count is one tally for the
    whole login survey, not for the partition rows alone."""
    if rec.login_dropped:
        return (
            f"  (lower bounds: {rec.login_dropped} rows of the login survey unreadable at the site)"
        )
    return "  (lower bounds: some rows could not be read)"


def _table(rec: Any, views: list[Any]) -> list[str]:
    rows = [_COLUMNS, *(_cells(view, rec.compute_dropped > 0) for view in views)]
    widths = [max(len(row[index]) for row in rows) for index in range(len(_COLUMNS) - 1)]
    lines = [_aligned(row, widths) for row in rows]
    if rec.lower_bound:
        lines.insert(1, _lower_bound_line(rec))
    return lines


def _unread_listing(rec: Any) -> list[str]:
    """The line that says the site could not read its partitions, if so."""
    return [_login_part(rec, "partitions", "")] if "partitions" in rec.login_errors else []


def _no_rows_lines(rec: Any, partition: Optional[str]) -> list[str]:
    """No row to show. A name asked for that the record does not list proves
    nothing about the site, and the view says so in the record's own words."""
    from ..site_record import NOTE_NO_SUCH_PARTITION

    if partition is None:
        proves = " (rows were dropped: that proves nothing)" if rec.lower_bound else ""
        return [_login_part(rec, "partitions", f"none in this record{proves}")]
    missing = _labelled("partition", f"{partition!r} is not in this record")
    return [*_unread_listing(rec), missing, f"  {NOTE_NO_SUCH_PARTITION}"]


# ── one partition in full (--partition NAME) ─────────────────────────────────


def _joined(words: Any, empty: str = "none seen") -> str:
    return ", ".join(word for word in words if word) or empty


def _cpu_detail(facts: Any) -> str:
    numbers = (facts.sockets, "sockets"), (facts.cores, "cores"), (facts.threads, "threads")
    counts = ", ".join(f"{_count(number)} {word}" for number, word in numbers)
    isa = f"; isa {', '.join(facts.isa)}" if facts.isa else ""
    return f"{_joined((facts.cpu_arch, facts.cpu_model), '?')}, {counts}{isa}"


def _gpu_detail(facts: Any) -> str:
    if not facts.gpu_models:
        return "none seen by the survey job"
    # The node survey writes 0 when the driver names no memory size.
    memory = "memory unknown"
    if facts.gpu_memory_bytes > 0:
        memory = f"{_amount(facts.gpu_memory_bytes)} (the largest)"
    return f"{', '.join(facts.gpu_models)}, {memory}; no count: the job is not the node"


def _rate(rate: int) -> str:
    """A link's rate; 0 is a rate the survey could not read, not a measured 0."""
    return f"{rate} Gb/s" if rate > 0 else "rate unknown"


def _link_detail(facts: Any) -> str:
    links = (
        " ".join(filter(None, (kind, driver, _rate(rate))))
        for kind, driver, rate in facts.interconnect
    )
    return _joined(links)


def _scratch_size(facts: Any) -> str:
    """The free space of the total. A free space of 0 beside values the
    re-check dropped (``lower_bound``) may be one of them: unknown, not 0."""
    total = _amount(facts.scratch_total_bytes)
    if facts.scratch_free_bytes == 0 and facts.lower_bound:
        return f"{total}, free space unknown"
    return f"{_amount(facts.scratch_free_bytes)} free of {total}"


def _scratch_detail(facts: Any) -> str:
    if not facts.scratch_type and not facts.scratch_total_bytes:
        return "unknown" if facts.lower_bound else "none seen"
    if not facts.scratch_total_bytes:
        return f"{facts.scratch_type}, size unknown"
    return f"{facts.scratch_type or '?'}, {_scratch_size(facts)}"


_NODE_DETAIL: tuple[tuple[str, Callable[[Any], str]], ...] = (
    ("cpu", _cpu_detail),
    ("memory", _memory_text),
    ("gpus", _gpu_detail),
    ("interconnect", _link_detail),
    ("scratch", _scratch_detail),
)


def _node_lines(view: Any) -> list[str]:
    """One node's facts, part by part; a part the node did not measure says so."""
    from ..site_record import NOTE_NODE, isolation_text

    facts = view.facts
    if facts is None:
        return []
    lines = [f"  compute node of {view.name} ({_compute_text(view).split(':')[0]}):"]
    lines += [
        _labelled(part, "not measured" if part in facts.errors else render(facts), "    ")
        for part, render in _NODE_DETAIL
    ]
    # One fixed sentence, under the date of the header above; it grants nothing.
    lines.append(f"    {isolation_text(facts)}")
    if facts.lower_bound:
        lines.append(
            "    some rows could not be read: a model or a link missing here proves nothing"
        )
    return [*lines, f"  {NOTE_NODE}"]


def _detail_lines(rec: Any, view: Any) -> list[str]:
    """The rest of the scheduler's listing, then the node. A listing that was
    not read in full (no node group of the partition, or rows dropped) has
    ``?`` where it names nothing: unknown, never "none listed"."""
    unlisted = view.node_groups == 0
    empty = "?" if unlisted or rec.lower_bound else "none listed"
    listing = (
        ("default time", view.default_time or "?"),
        ("node groups", "?" if unlisted else str(view.node_groups)),
        ("gres", _joined(view.gres, empty)),
        ("features", _joined(view.features, empty)),
    )
    return [*(_labelled(label, text, "    ") for label, text in listing), *_node_lines(view)]


def _partition_lines(rec: Any, partition: Optional[str]) -> list[str]:
    views = [view for view in rec.partitions if partition in (None, view.name)]
    if not views:
        return _no_rows_lines(rec, partition)
    lines = [*_unread_listing(rec), *_table(rec, views)]
    if partition is not None:
        lines += _detail_lines(rec, views[0])
    return lines


# ── modules, tools, file systems ─────────────────────────────────────────────


def _module_matches(rec: Any, wanted: str) -> list[str]:
    from ..site_record import summary

    found = summary(rec, modules=wanted)["modules"]
    names = found["names"]
    head = f"  {found['matched']} module names contain {found['filter']!r}; {len(names)} shown:"
    return [head, *(f"    {name}" for name in names)]


def _module_lines(rec: Any, wanted: Optional[str]) -> list[str]:
    """Counts only; the names come with ``--modules TEXT`` (at most 50)."""
    cut = rec.modules_dropped + rec.modules_long
    system = f" ({rec.modules_system})" if rec.modules_system else ""
    missing = f"; {cut} more not shown: a name missing from the list proves nothing" if cut else ""
    names = f"{len(rec.module_names)} names" if rec.module_names else _NONE_HELD
    text = f"{names}{system}{missing}"
    if "modules" in rec.login_errors:
        return [_login_part(rec, "modules", text)]
    if not wanted:
        return [_login_part(rec, "modules", f"{text} (list with --modules TEXT)")]
    return [_login_part(rec, "modules", text), *_module_matches(rec, wanted)]


def _tool_text(rec: Any) -> str:
    tools = (f"{name} {version}".strip() + f" ({kind})" for name, kind, version in rec.tools)
    return _joined(tools, _NONE_HELD)


def _filesystem_text(rec: Any) -> str:
    rows = (
        f"{role} {kind} {_amount(free)} free of {_amount(total)}"
        for role, kind, total, free in rec.filesystems
    )
    return _joined(rows, _NONE_HELD)


def _login_lines(rec: Any, partition: Optional[str], modules: Optional[str]) -> list[str]:
    scheduler = f"{rec.scheduler_kind} {rec.scheduler_version}".strip() or "?"
    lines = [_login_part(rec, "scheduler", scheduler), *_partition_lines(rec, partition)]
    lines += _module_lines(rec, modules)
    lines += [
        _login_part(rec, "tools", _tool_text(rec)),
        _login_part(rec, "filesystems", _filesystem_text(rec)),
    ]
    if rec.dropped:
        lines.append(f"  r4 did not show {rec.dropped} values it could not check.")
    if rec.compute_dropped:
        lines.append(_ENTRIES_DROPPED.format(n=rec.compute_dropped))
    return lines


def site_lines(
    rec: Any, *, partition: Optional[str] = None, modules: Optional[str] = None
) -> list[str]:
    """One site's record for a person. A record that holds a measurement ends
    with the sentence that its facts grant nothing."""
    from ..site_record import NOTE_GRANT

    measured = rec.status in ("measured", "stale")
    lines = [_header(rec)]
    if measured or rec.flags:
        lines += _flag_lines(rec)
    if measured:
        lines += [*_login_lines(rec, partition, modules), f"  {NOTE_GRANT}"]
    return lines


# ── r4 hpc capabilities ──────────────────────────────────────────────────────


def _raw_refusal(args: Namespace) -> str:
    """Why ``--raw`` may not run here, or "". The body as served is the
    cluster's own text: it never goes to an agent."""
    from ..actor import is_agent

    if not args.raw:
        return ""
    if is_agent():
        return RAW_REFUSAL
    return "" if args.as_json else RAW_NEEDS_JSON


def _read(name: str, site_client: SiteClient, refresh: bool) -> tuple[str, Any, Any]:
    """``(name, client, record)``; a site r4 cannot make a client for reads
    ``unreadable`` with the reason, and has no client."""
    from .. import site_record
    from ..errors import R4Error

    try:
        client = site_client(name)
    except R4Error as exc:
        return name, None, site_record.blank(name, "unreadable", error=str(exc))
    return name, client, site_record.for_client(client, site=name, refresh=refresh)


def _raw_bodies(entries: list[tuple[str, Any, Any]], errors: dict[str, str]) -> dict[str, Any]:
    """Each site's body as served, read again and never cached."""
    from .. import site_record
    from ..errors import R4Error
    from ..sites import safe_text

    raw: dict[str, Any] = {}
    for name, client, _rec in entries:
        if client is None:
            continue
        try:
            raw[name] = site_record.raw_body(client)
        except R4Error as exc:
            errors.setdefault(name, safe_text(str(exc)))
    return raw


def _json_view(entries: list[tuple[str, Any, Any]], args: Namespace) -> dict[str, Any]:
    from ..site_record import NOTE_UNREADABLE, summary

    errors = {
        name: rec.error or NOTE_UNREADABLE
        for name, _c, rec in entries
        if rec.status == "unreadable"
    }
    out: dict[str, Any] = {
        "sites": {
            name: summary(rec, partition=args.partition, modules=args.modules)
            for name, _client, rec in entries
        },
        "errors": errors,
    }
    if args.raw:
        out["raw"] = _raw_bodies(entries, errors)
    return out


def _human_view(entries: list[tuple[str, Any, Any]], args: Namespace) -> str:
    blocks = [
        "\n".join(site_lines(rec, partition=args.partition, modules=args.modules))
        for _name, _client, rec in entries
    ]
    return "\n\n".join(blocks) or NO_SITES


def show(args: Namespace, names: list[str], site_client: SiteClient) -> int:
    """``r4 hpc capabilities``: 0, or 1 when every site's record is unreadable
    (2 for a refused ``--raw``)."""
    refusal = _raw_refusal(args)
    if refusal:
        print(f"✗ {refusal}", file=sys.stderr)
        return 2
    entries = [_read(name, site_client, bool(args.refresh)) for name in names]
    if args.as_json:
        print(json.dumps(_json_view(entries, args), indent=2, default=str))
    else:
        print(_human_view(entries, args))
    unreadable = [rec for _name, _client, rec in entries if rec.status == "unreadable"]
    return 1 if entries and len(unreadable) == len(entries) else 0


# ── r4 hpc checkup ───────────────────────────────────────────────────────────


def _never_sent(exc: BaseException) -> bool:
    """Whether a timeout came before the request left: no connection to the
    gateway (after the short connect timeout), or none free in the pool."""
    import httpx

    causes = (exc.__cause__, exc.__context__)
    return any(isinstance(cause, (httpx.ConnectTimeout, httpx.PoolTimeout)) for cause in causes)


def _waited_for_the_answer(exc: BaseException) -> bool:
    """A timeout of a request that reached the gateway. One that never did
    started nothing and did not wait the whole time: it is no "no answer",
    and the caller's generic line names the unreachable gateway."""
    from ..errors import R4TimeoutError

    return isinstance(exc, R4TimeoutError) and not _never_sent(exc)


def refusal_text(exc: Exception, site: str) -> Optional[str]:
    """The one sentence for a refusal of a check-up r4 knows (the site's
    typed code, an older server's 404, no answer in time), else None."""
    details = getattr(exc, "details", None)
    details = details if isinstance(details, dict) else {}
    text = REFUSALS.get(str(details.get("code") or ""))
    if text is None and _waited_for_the_answer(exc):
        text = _NO_ANSWER
    text = text or _BY_STATUS.get(details.get("status_code") or 0)
    return text.format(site=site, n=CHECKUP_TIMEOUT_SEC) if text else None


def _after(rec: Any, site: str) -> str:
    pending = any(view.compute == "pending" for view in rec.partitions)
    return PENDING.format(site=site) if pending else NOTHING_PENDING


def checkup(
    args: Namespace, site: str, site_client: SiteClient, confirm: Callable[[str], bool]
) -> int:
    """``r4 hpc checkup``: ask ``site`` to measure itself now, after the
    person confirms. A refusal r4 knows prints its own sentence (rc 1);
    any other error is raised for the caller's error boundary."""
    from .. import site_record
    from ..errors import R4Error

    client = site_client(args.site)
    if not confirm(CONFIRM.format(site=site)):
        print("✗ no check-up was started.", file=sys.stderr)
        return 1
    try:
        body = client.site_checkup(timeout=CHECKUP_TIMEOUT_SEC)
    except R4Error as exc:
        text = refusal_text(exc, site)
        if text is None:
            raise
        print(f"✗ r4 hpc checkup: {text}", file=sys.stderr)
        return 1
    rec = site_record.parse(site, body)
    print("\n".join(site_lines(rec)))
    if rec.status == "unreadable":
        return 1
    print(_after(rec, site))
    return 0
