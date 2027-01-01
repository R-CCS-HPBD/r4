"""A site's measured capability record as R4 reads it (ADR-141 D-1, D-3).

``GET {prefix}/sites/me/capabilities`` serves the site's execution flags and
its one measured record: partitions and their limits, modules, tools, file
systems, and what one compute node of each surveyed partition answered.

Everything in that answer is text the cluster chose. :func:`parse` keeps none
of it as served: every value is rebuilt from a closed schema (a charset, a
closed set of words, a bounded whole number, one date-time form). What does
not fit is dropped and counted in :attr:`SiteRecord.dropped`; unknown keys are
never read. The served site name is ignored: a record is named by R4's own
source name.

Three rules hold for every reader of a :class:`SiteRecord`:

* measured facts grant nothing (:data:`NOTE_GRANT`): R4 never refuses, picks
  or fills a value from a record;
* absence is not a fact: a missing, stale, pending, not measured or unreadable
  entry is named as such, never shown as 0 or "not offered"
  (``gpus`` is ``None`` when unknown; ``lower_bound`` marks a listing the
  site or R4's own re-check could not read in full, a listing key that is
  absent included; a node's ``errors`` name the parts its survey did not
  measure; a node's ``isolation`` is ``None`` when the survey did not say
  whether a build namespace could be made, never ``False``;
  ``compute_dropped`` counts the compute entries R4 could not read;
  facts an entry kept from an earlier survey are dated, never fresh);
* a person starts a check-up, never an agent (the client refuses first).

The body as the site served it (:func:`raw_body`, the CLI's ``--json --raw``)
is for a person's terminal: it is refused wherever an agent acts
(``actor.is_agent()``). A process that clears the companion marker from its
environment is outside this guarantee, as it is outside the client's other
person-only guards: the companion's shell fence
(``companion/permissions.py``) is what makes such a command ask first.

:func:`summary` is the one bounded dict the CLI's ``--json`` and the agent's
tool both return, with the fixed sentences (``NOTE_*``) that say how to read
it. :func:`for_client` caches a parsed record in memory per gateway and
credential; nothing is written to disk and the served body is never kept.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from dataclasses import asdict, dataclass
from typing import Any, Callable, NamedTuple, Optional

from . import sites

STATUSES = ("measured", "stale", "never", "unsupported", "unreadable")
COMPUTE_STATES = ("measured", "pending", "not_measured", "not_surveyed")
REASONS = (
    "queue",
    "timeout",
    "unreachable",
    "interrupted",
    "unavailable",
    "refused",
    "failed",
    "unreadable",
    "no_python",
    "identity",
)
#: The execution flags a site may state (UMRS ``site_checkup.FLAG_KEYS``).
FLAG_KEYS = (
    "single_node",
    "arrays",
    "multi_node",
    "mpi",
    "cancel_verification",
    "queue_estimate",
    "accounting_receipt",
)
#: The parts of the login survey a site may name as not measured.
LOGIN_PARTS = ("scheduler", "partitions", "modules", "tools", "filesystems")
#: The parts of a compute node's survey (UMRS ``site_checkup.COMPUTE_PARTS``).
#: ``isolation`` is the part a ``slurm-node/2`` survey adds (ADR-141 amendment
#: of 2026-12-30); a record of an older survey holds no such part: unknown.
NODE_PARTS = ("cpu", "memory", "gpus", "interconnect", "scratch", "isolation")
#: The two tools of the ``isolation`` part, in the order of
#: :attr:`NodeFacts.isolation`, each with the word R4 prints for it.
ISOLATION_TOOLS = (("bwrap", "bubblewrap"), ("unshare", "unshare"))
TOOL_KINDS = ("compiler", "mpi", "runtime", "build")
#: The reasons after which UMRS keeps the facts an entry measured earlier
#: (UMRS ``site_checkup.SOFT_REASONS``).
SOFT_REASONS = ("queue", "timeout", "unreachable", "interrupted", "unavailable")

NOTE_GRANT = (
    "Measured facts say what the cluster has, as the surveying account sees it. "
    "They grant nothing: the site's policy and UMRS decide what a job may ask."
)
NOTE_NEVER = (
    "The site serves no record (none measured, or its store did not answer). "
    "Nothing is known about its partitions, modules or nodes; this says nothing "
    "about what the site has. A person who is a site admin runs the check-up in "
    "their own terminal; you cannot start it."
)
NOTE_UNSUPPORTED = "This site's server does not serve a capability record. Nothing was measured."
NOTE_UNREADABLE = "The capability record could not be read. Nothing is known from it."
NOTE_STALE = (
    "The site marks this record stale (measured {date}). Say so when you use it; "
    "only a person who is a site admin can start a new check-up."
)
#: The site's count is one tally for its whole login survey (module lines,
#: tool, file-system and partition rows): it does not say which rows.
NOTE_LOWER_BOUND = (
    "Some rows of the login survey could not be read ({n} dropped at the site); "
    "they may include partition rows: counts are lower bounds, and a partition "
    "or GPU missing here proves nothing."
)
#: The same, when no count of the site's says how many (the count could not be
#: read, or the rows were dropped at R4's own re-check of the listing).
NOTE_LOWER_BOUND_UNCOUNTED = (
    "Some rows of the login survey or of its partition listing could not be "
    "read: counts are lower bounds, and a partition or GPU missing here proves "
    "nothing."
)
NOTE_LOGIN_ERRORS = (
    "Not measured on the login node: {parts}. A zero or empty value for these means unknown."
)
NOTE_MODULES_CUT = "The module list is cut ({n} not shown): a name missing from it proves nothing."
NOTE_NODE = (
    "Compute facts describe one node as the survey job saw it (the job asked for "
    "at most one GPU); other node groups can differ. GPU counts come from the "
    "scheduler's listing only."
)
NOTE_NODE_ERRORS = (
    "Not measured on a compute node: {parts} (each entry names its own in "
    "facts.errors). A zero or empty value for these means unknown."
)
NOTE_NODE_LOWER_BOUND = (
    "Some rows of a compute node's facts could not be read (facts.lower_bound): "
    "a GPU model or a link missing there proves nothing."
)
#: What the survey job found when it tried to make a new user and mount
#: namespace that hides the home directory. A fact about one node on one day:
#: it grants nothing, and "not measured" is neither yes nor no.
ISOLATION_MADE = "an isolated build namespace could be made on the surveyed node ({tools})"
ISOLATION_NOT_MADE = (
    "an isolated build namespace could not be made on the surveyed node: no build job there"
)
ISOLATION_NOT_MEASURED = "build isolation: not measured"
NOTE_FLAGS = (
    "Flags describe service-account step runs the site declares; a flag not "
    "stated is unknown, not false."
)
NOTE_NOT_SURVEYED = (
    "A partition marked not_surveyed has no compute-node survey; that says nothing about its nodes."
)
NOTE_ATTEMPT = "Some compute facts are older than the last attempt (see last_attempt)."
NOTE_COMPUTE_DROPPED = (
    "Some compute-node entries of this record could not be read: a partition "
    "marked not_surveyed here may have a survey after all."
)
NOTE_NOT_LISTED = (
    "A partition with listed=false has no node group in the scheduler's "
    "listing as the survey account sees it: nothing is known of its state or size."
)
NOTE_NO_SUCH_PARTITION = (
    "The record lists no partition of that name. That proves nothing about the "
    "site: the survey sees what its account sees."
)

#: Why :func:`raw_body` refuses where an agent acts.
RAW_PERSON_ONLY = (
    "the record as served is for a person's terminal; the assistant reads hpc_capabilities."
)

#: Rows a summary shows without ``partition=``; module names with ``modules=``.
MAX_SUMMARY_PARTITIONS = 32
MAX_SUMMARY_MODULES = 50

#: The largest whole number UMRS itself accepts. A reader that keeps numbers
#: as doubles (JavaScript) rounds a value above 2**53.
_MAX_INT = 2**63 - 1
_MAX_NAMED = 64
_MAX_PARTITIONS = 256
_MAX_NODE_GROUPS = 64
_MAX_GRES = 32
_MAX_FEATURES = 64
_MAX_MODULES = 4000
_MAX_TOOLS = 64
_MAX_FILESYSTEMS = 16
_MAX_COMPUTE = 64
_MAX_ROWS = 16
_MAX_ISA = 32
_RECORD_FORMATS = (1, 2)
_SERVED_STATUSES = ("measured", "stale", "never")
_SERVED_STATES = ("measured", "pending", "not_measured")

_PARTITION = re.compile(r"[A-Za-z0-9_.+-]{1,64}")
_TOKEN = re.compile(r"[A-Za-z0-9_.:+-]{1,64}")
_MODULE = re.compile(r"[A-Za-z0-9][A-Za-z0-9+_.@/-]{0,63}")
_MODULE_LONG = re.compile(r"[A-Za-z0-9][A-Za-z0-9+_.@/-]{64,254}")
_TOOL = re.compile(r"[a-z0-9_+.-]{1,32}")
#: A version starts at a boundary (the start, a space or ``(``), so the
#: ``86_64`` of a target triple and the ``2`` of a product name are not one.
#: The dotted form (digits, a dot, more) is looked for first.
_VERSION_DOTTED = re.compile(r"(?<![^\s(])(?=[0-9]+\.[A-Za-z0-9_+-])[0-9][A-Za-z0-9._+-]{0,31}")
_VERSION_BARE = re.compile(r"(?<![^\s(])[0-9][A-Za-z0-9._+-]{0,31}")
_WORD = re.compile(r"[A-Za-z0-9_./-]{1,48}")
_SCHEDULER_VERSION = re.compile(r"[0-9A-Za-z._-]{1,32}")
_WHEN = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", re.ASCII)
_TIME = re.compile(r"infinite|[0-9:-]{1,20}")
_MODEL_JUNK = re.compile(r"[^A-Za-z0-9._+-]+")
_SLURM_TIME = re.compile(r"(?:(\d{1,5})-)?(\d{1,7})(?::(\d{1,7}))?(?::(\d{1,7}))?", re.ASCII)


@dataclass(frozen=True)
class NodeFacts:
    """The compute facts of ONE node, as the survey job saw it. There is no
    GPU count: the job's allocation is not the node. A part named in
    ``errors`` was not measured: its zero or empty value means unknown."""

    cpu_arch: str
    cpu_model: str
    sockets: int
    cores: int
    threads: int
    isa: tuple[str, ...]
    memory_bytes: int
    gpu_models: tuple[str, ...]
    gpu_memory_bytes: int  # the largest
    interconnect: tuple[tuple[str, str, int], ...]  # (kind, driver, rate_gbps)
    scratch_type: str
    scratch_total_bytes: int
    scratch_free_bytes: int
    errors: tuple[str, ...] = ()  # parts of NODE_PARTS the node did not measure
    lower_bound: bool = False  # rows were dropped, at the site or at the re-check
    #: Whether the survey job could make an isolated build namespace with
    #: (bubblewrap, unshare). None = not measured: the part is absent (an
    #: older survey), named in ``errors``, or not exactly two booleans.
    isolation: Optional[tuple[bool, bool]] = None


@dataclass(frozen=True)
class PartitionView:
    """One partition: the scheduler's listing and its compute-node entry."""

    name: str
    available: bool
    max_time: str
    max_seconds: Optional[int]  # None = infinite or unknown
    default_time: str
    default_seconds: Optional[int]
    nodes: int
    node_groups: int
    cpus: int  # the largest per node over the groups
    memory_mb: int
    #: The largest per-node count over the groups (a group's gres summed);
    #: None = unknown, also for a partition without a listed node group.
    gpus: Optional[int]
    gres: tuple[str, ...]
    features: tuple[str, ...]
    compute: str  # one of COMPUTE_STATES
    reason: str  # "" or one of REASONS
    compute_at: str  # when ``facts`` were measured, "" without facts
    attempt_at: str
    attempt_reason: str
    #: With ``compute`` ``pending`` or ``not_measured`` these are the facts an
    #: earlier survey measured (``compute_at`` is their date), never fresh.
    facts: Optional[NodeFacts]


@dataclass(frozen=True)
class SiteRecord:
    """A site's record after the re-check. ``site`` is R4's own source name."""

    site: str
    status: str  # one of STATUSES
    measured_at: str
    collector: str
    flags: dict[str, bool]  # only the keys served with a real boolean
    scheduler_kind: str
    scheduler_version: str
    partitions: tuple[PartitionView, ...]
    #: Rows of the login survey were dropped at the site (one tally for the
    #: whole survey: they may be partition rows), or R4's own re-check dropped
    #: rows of the listing (or the site's count is no whole number): maxima
    #: are lower bounds, ``gpus`` is None where no GPU is seen, and a missing
    #: partition proves nothing.
    lower_bound: bool
    #: The rows of its login survey the site says it dropped (any part of
    #: it, not the partitions only); 0 = no such count.
    login_dropped: int
    login_errors: tuple[str, ...]
    modules_system: str
    module_names: tuple[str, ...]
    #: Names not shown: the site's count plus the names R4's re-check dropped
    #: or cut (a count R4 cannot read is one).
    modules_dropped: int
    modules_long: int
    tools: tuple[tuple[str, str, str], ...]  # (name, kind, version)
    filesystems: tuple[tuple[str, str, int, int], ...]  # (role, type, total, free)
    dropped: int  # values R4 itself dropped at the re-check
    error: str  # safe text of a failed read, "" otherwise
    #: Compute entries R4 could not read (a name outside the charset, beyond
    #: the cap, a compute part that is no object): ``not_surveyed`` may be
    #: wrong for any partition of this record.
    compute_dropped: int = 0


def blank(
    site: str,
    status: str,
    *,
    flags: Optional[dict[str, bool]] = None,
    error: str = "",
    dropped: int = 0,
) -> SiteRecord:
    """A record that holds no measurement: ``never``, ``unsupported`` or
    ``unreadable`` (also for a status outside :data:`STATUSES`)."""
    return SiteRecord(
        site=sites.safe_text(site, 64),
        status=status if status in STATUSES else "unreadable",
        measured_at="",
        collector="",
        flags=dict(flags or {}),
        scheduler_kind="",
        scheduler_version="",
        partitions=(),
        lower_bound=False,
        login_dropped=0,
        login_errors=(),
        modules_system="",
        module_names=(),
        modules_dropped=0,
        modules_long=0,
        tools=(),
        filesystems=(),
        dropped=dropped,
        error=sites.safe_text(error),
    )


# ── field checks ─────────────────────────────────────────────────────────────


class _Drops:
    """Counts the values the re-check drops.

    A count made for one part of the record (``_Drops(total)``) also feeds
    ``total``; ``aside`` is where a drop inside that part is counted when it
    does not shorten the part (a feature, a time text)."""

    def __init__(self, total: Optional["_Drops"] = None) -> None:
        self.n = 0
        self.aside: _Drops = self if total is None else total

    def add(self, count: int = 1) -> None:
        count = max(count, 0)
        self.n += count
        if self.aside is not self:
            self.aside.add(count)

    def mark(self) -> None:
        """This part is not whole, though no served value was dropped (a
        listing key is absent): counted here only, not in the total."""
        self.n += 1


def _fits(value: Any, pattern: re.Pattern[str]) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _absent(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value == "")


def _text(value: Any, pattern: re.Pattern[str], drops: _Drops) -> str:
    """``value`` when the whole of it fits ``pattern``; "" when absent, and ""
    with a counted drop otherwise."""
    if _absent(value):
        return ""
    if _fits(value, pattern):
        return str(value)
    drops.add()
    return ""


def _member(value: Any, allowed: tuple[str, ...], drops: _Drops) -> str:
    """``value`` when it is a word of ``allowed``; else as :func:`_text`."""
    if _absent(value):
        return ""
    if isinstance(value, str) and value in allowed:
        return value
    drops.add()
    return ""


def _num(value: Any) -> Optional[int]:
    """A whole number from 0 to 2**63-1 (a bool is not one), else None."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 0 <= value <= _MAX_INT else None


def _int(value: Any, drops: _Drops) -> int:
    """:func:`_num`; 0 when absent, and 0 with a counted drop otherwise."""
    if value is None:
        return 0
    number = _num(value)
    if number is None:
        drops.add()
        return 0
    return number


def _when(value: Any, drops: _Drops) -> str:
    return _text(value, _WHEN, drops)


def _model(value: Any, drops: _Drops) -> str:
    """A CPU or GPU model as one token: every run of other characters becomes
    one ``-``, at most 32 characters. No sentence survives as a sentence."""
    if value is None:
        return ""
    if not isinstance(value, str):
        drops.add()
        return ""
    return _MODEL_JUNK.sub("-", value[:512]).strip("-")[:32].strip("-")


def _version_run(text: str) -> str:
    """The first dotted version at a boundary of ``text``, else the first
    bare number at one, else ""."""
    found = _VERSION_DOTTED.search(text) or _VERSION_BARE.search(text)
    return found.group(0).rstrip(".") if found else ""


def _version(value: Any, drops: _Drops) -> str:
    """The version in a tool's version text (:func:`_version_run`), else ""
    with a counted drop."""
    if _absent(value):
        return ""
    found = _version_run(value[:512]) if isinstance(value, str) else ""
    if not found:
        drops.add()
    return found


def _obj(value: Any, drops: _Drops) -> dict[str, Any]:
    """``value`` when it is an object; else an empty one (counted unless absent)."""
    if isinstance(value, dict):
        return value
    if value is not None:
        drops.add()
    return {}


def _items(value: Any, cap: int, drops: _Drops) -> list[Any]:
    """The first ``cap`` items of a list; the rest are counted, and so is a
    value that is no list."""
    if value is None:
        return []
    if not isinstance(value, list):
        drops.add()
        return []
    drops.add(len(value) - cap)
    return value[:cap]


def _listing_key(raw: dict[str, Any], key: str, drops: _Drops) -> Any:
    """``raw[key]`` for a key that holds a listing. An absent key is no empty
    listing: it marks ``drops``, as a value that is no list does."""
    value = raw.get(key)
    if value is None:
        drops.mark()
    return value


def _rows(value: Any, cap: int, read: Callable[[Any, _Drops], Any], drops: _Drops) -> list[Any]:
    """Each item of a capped list as ``read`` rebuilds it; one it cannot read
    is dropped and counted."""
    rows = []
    for item in _items(value, cap, drops):
        row = read(item, drops)
        if row is None:
            drops.add()
        else:
            rows.append(row)
    return rows


def _tokens(value: Any, pattern: re.Pattern[str], cap: int, drops: _Drops) -> tuple[str, ...]:
    """The tokens of a capped list that fit ``pattern``, each once, in order."""

    def read(item: Any, _drops: _Drops) -> Optional[str]:
        return item if _fits(item, pattern) else None

    return tuple(sorted(set(_rows(value, cap, read, drops))))


# ── Slurm time and gres ──────────────────────────────────────────────────────


def _whole(text: Optional[str]) -> int:
    return int(text) if text else 0


def _clock_seconds(first: str, second: Optional[str], third: Optional[str]) -> int:
    """``M``, ``M:S`` or ``H:M:S`` in seconds."""
    if third is not None:
        return _whole(first) * 3600 + _whole(second) * 60 + _whole(third)
    return _whole(first) * 60 + _whole(second)


def slurm_seconds(text: str) -> Optional[int]:
    """A Slurm time limit in seconds: ``M``, ``M:S``, ``H:M:S``, ``D-H``,
    ``D-H:M`` or ``D-H:M:S``. ``infinite``, "" and anything else give None."""
    found = _SLURM_TIME.fullmatch(text) if isinstance(text, str) else None
    if found is None:
        return None
    days, first, second, third = found.groups()
    if days is None:
        return _clock_seconds(first, second, third)
    return _whole(days) * 86400 + _whole(first) * 3600 + _whole(second) * 60 + _whole(third)


def _gpu_token(token: str) -> Optional[tuple[bool, int]]:
    """``(typed, count)`` of a GPU gres token, None for another gres.
    ``gpu`` and ``gpu:4`` are untyped, ``gpu:x100:4`` and ``gpu:x100`` name a
    type; a token without a count is 1."""
    parts = token.split(":")
    if parts[0] != "gpu":
        return None
    tail = parts[-1]
    counted = len(parts) > 1 and tail.isdigit() and len(tail) <= 6
    typed = len(parts) > (2 if counted else 1)
    return typed, int(tail) if counted else 1


def _group_gpus(gres: tuple[str, ...]) -> Optional[int]:
    """The GPUs per node of one node group: its typed tokens summed
    (``gpu:x100:4`` and ``gpu:x200:2`` are 6). An untyped token beside them
    (``gpu:6``) names the same GPUs again, so the larger of the two is taken,
    never their sum. None when the group names no GPU."""
    read = [found for found in map(_gpu_token, gres) if found is not None]
    if not read:
        return None
    untyped = max((count for typed, count in read if not typed), default=0)
    return max(untyped, sum(count for typed, count in read if typed))


# ── the login part ───────────────────────────────────────────────────────────


class _Group(NamedTuple):
    nodes: int
    cpus: int
    memory_mb: int
    gres: tuple[str, ...]
    features: tuple[str, ...]


class _Listed(NamedTuple):
    """A partition as the scheduler listed it."""

    name: str
    available: bool
    max_time: str
    default_time: str
    groups: tuple[_Group, ...]


class _Entry(NamedTuple):
    """A partition's compute-node entry."""

    state: str
    reason: str
    at: str
    attempt_at: str
    attempt_reason: str
    facts: Optional[NodeFacts]


_NO_ENTRY = _Entry("not_surveyed", "", "", "", "", None)


def _group(raw: Any, drops: _Drops) -> Optional[_Group]:
    if not isinstance(raw, dict):
        return None
    nodes, cpus, memory = (_num(raw.get(key)) for key in ("nodes", "cpus", "memory_mb"))
    if nodes is None or cpus is None or memory is None:
        return None
    gres = _tokens(_listing_key(raw, "gres", drops), _TOKEN, _MAX_GRES, drops)
    features = _tokens(raw.get("features"), _TOKEN, _MAX_FEATURES, drops.aside)
    return _Group(nodes, cpus, memory, gres, features)


def _listed(raw: Any, drops: _Drops) -> Optional[_Listed]:
    if not isinstance(raw, dict):
        return None
    name, available = raw.get("name"), raw.get("available")
    if not _fits(name, _PARTITION) or not isinstance(available, bool):
        return None
    groups = _rows(_listing_key(raw, "node_groups", drops), _MAX_NODE_GROUPS, _group, drops)
    return _Listed(
        str(name),
        available,
        _text(raw.get("max_time"), _TIME, drops.aside),
        _text(raw.get("default_time"), _TIME, drops.aside),
        tuple(groups),
    )


def _modules(value: Any, drops: _Drops) -> tuple[str, tuple[str, ...], int, int]:
    """``(system, names, names not shown, long names not kept)``. A name the
    re-check drops or cuts is a name not shown, as one dropped at the site;
    so is a count of the site's that R4 cannot read."""
    cut = _Drops(drops)
    raw = _obj(value, cut)
    names, long_names = set(), 0
    for item in _items(raw.get("names"), _MAX_MODULES, cut):
        if _fits(item, _MODULE):
            names.add(item)
        elif _fits(item, _MODULE_LONG):
            long_names += 1
        else:
            cut.add()
    system = _text(raw.get("system"), _WORD, drops)
    not_shown = min(_int(raw.get("dropped"), cut) + cut.n, _MAX_INT)
    return system, tuple(sorted(names)), not_shown, long_names


def _tool(raw: Any, drops: _Drops) -> Optional[tuple[str, str, str]]:
    if not isinstance(raw, dict):
        return None
    name, kind = raw.get("name"), raw.get("kind")
    if not _fits(name, _TOOL) or not isinstance(kind, str) or kind not in TOOL_KINDS:
        return None
    return str(name), kind, _version(raw.get("version"), drops)


def _filesystem(raw: Any, _drops: _Drops) -> Optional[tuple[str, str, int, int]]:
    if not isinstance(raw, dict):
        return None
    role, kind = raw.get("role"), raw.get("type")
    total, free = _num(raw.get("total_bytes")), _num(raw.get("free_bytes"))
    if not _fits(role, _WORD) or not _fits(kind, _WORD):
        return None
    if total is None or free is None:
        return None
    return str(role), str(kind), total, free


def _flags(value: Any, drops: _Drops) -> dict[str, bool]:
    """The flags served with a known key and a real boolean."""
    raw = _obj(value, drops)
    kept = {key: raw[key] for key in FLAG_KEYS if isinstance(raw.get(key), bool)}
    drops.add(len(raw) - len(kept))
    return kept


def _named_parts(value: Any, parts: tuple[str, ...], drops: _Drops) -> tuple[str, ...]:
    """The parts a survey names as not measured, in the order of ``parts``.
    The whole list is read, each part once, so a list padded with repeats
    hides none. A value that is no list, or a list too long to be one of the
    survey's, says nothing about any part: every part is named."""
    if not isinstance(value, list) or len(value) > _MAX_NAMED:
        drops.add()
        return parts
    drops.add(sum(1 for item in value if item not in parts))
    return tuple(part for part in parts if part in value)


def _login_errors(login: dict[str, Any], drops: _Drops) -> tuple[str, ...]:
    """The login parts not measured. A login part without a partitions list
    did not measure the partitions, whatever its ``errors`` say."""
    named = _named_parts(login.get("errors"), LOGIN_PARTS, drops)
    if isinstance(login.get("partitions"), list):
        return named
    return tuple(part for part in LOGIN_PARTS if part in named or part == "partitions")


# ── the compute part ─────────────────────────────────────────────────────────


def _gpu(raw: Any, drops: _Drops) -> Optional[tuple[str, int]]:
    """``(model, memory_bytes)`` of a GPU row; its count is never read."""
    if not isinstance(raw, dict):
        return None
    model = _model(raw.get("model"), drops)
    return (model, _int(raw.get("memory_bytes"), drops)) if model else None


def _link(raw: Any, drops: _Drops) -> Optional[tuple[str, str, int]]:
    if not isinstance(raw, dict) or not _fits(raw.get("kind"), _WORD):
        return None
    driver = _text(raw.get("driver"), _WORD, drops)
    return str(raw["kind"]), driver, _int(raw.get("rate_gbps"), drops)


def _scratch(value: Any, drops: _Drops) -> tuple[str, int, int]:
    rows = _items(value, 1, drops)
    row = _obj(rows[0], drops) if rows else {}
    return (
        _text(row.get("type"), _WORD, drops),
        _int(row.get("total_bytes"), drops),
        _int(row.get("free_bytes"), drops),
    )


def _two_booleans(value: Any) -> bool:
    """Exactly the two tools of :data:`ISOLATION_TOOLS`, each a real boolean
    (``1``, ``"true"`` and ``None`` are not), and no other key."""
    names = [name for name, _word in ISOLATION_TOOLS]
    if not isinstance(value, dict) or set(value) != set(names):
        return False
    return all(isinstance(value[name], bool) for name in names)


def _isolation(
    raw: dict[str, Any], errors: tuple[str, ...], drops: _Drops
) -> Optional[tuple[bool, bool]]:
    """``(bwrap, unshare)`` as the node measured them, else None: the part is
    absent (no drop: an older survey has none), is anything but two real
    booleans under the two names (a counted drop), or is named in ``errors``.
    None is "not measured", never "no"."""
    if "isolation" not in raw:
        return None
    value = raw["isolation"]
    if not _two_booleans(value):
        drops.add()
        return None
    if "isolation" in errors:
        return None
    bwrap, unshare = (value[name] for name, _word in ISOLATION_TOOLS)
    return bwrap, unshare


def _facts(raw: Any, drops: _Drops) -> Optional[NodeFacts]:
    """One node's facts rebuilt; None when the entry holds none. The parts
    the node could not measure are named in ``errors``; ``lower_bound`` says
    rows were dropped, at the site or here."""
    if not isinstance(raw, dict):
        return None
    cut = _Drops(drops)
    cpu = _obj(raw.get("cpu"), cut)
    gpus = _rows(raw.get("gpus"), _MAX_ROWS, _gpu, cut)
    scratch = _scratch(raw.get("scratch"), cut)
    parts: dict[str, Any] = {
        "cpu_arch": _text(cpu.get("arch"), _WORD, cut),
        "cpu_model": _model(cpu.get("model"), cut),
        "sockets": _int(cpu.get("sockets"), cut),
        "cores": _int(cpu.get("cores"), cut),
        "threads": _int(cpu.get("threads"), cut),
        "isa": _tokens(cpu.get("isa"), _WORD, _MAX_ISA, cut),
        "memory_bytes": _int(_obj(raw.get("memory"), cut).get("total_bytes"), cut),
        "gpu_models": tuple(sorted({model for model, _size in gpus})),
        "gpu_memory_bytes": max((size for _model_name, size in gpus), default=0),
        "interconnect": tuple(sorted(_rows(raw.get("interconnect"), _MAX_ROWS, _link, cut))),
        "scratch_type": scratch[0],
        "scratch_total_bytes": scratch[1],
        "scratch_free_bytes": scratch[2],
        "errors": _named_parts(raw.get("errors"), NODE_PARTS, cut),
    }
    parts["isolation"] = _isolation(raw, parts["errors"], cut)
    # Only a whole-number 0 of the site's says that it dropped nothing.
    return NodeFacts(**parts, lower_bound=_dropped_some(raw.get("dropped_rows"), cut))


def _dropped_some(site_count: Any, cut: _Drops) -> bool:
    """Whether rows are missing: the re-check dropped some (``cut``), or the
    site's own count is anything but a whole-number 0. A count that is absent
    or that R4 cannot read is not "nothing was dropped"."""
    return cut.n > 0 or _num(site_count) != 0


def _state(value: Any, facts: Optional[NodeFacts], drops: _Drops) -> str:
    """The entry's state; an unknown one, and ``measured`` without facts,
    read ``not_measured``."""
    known = isinstance(value, str) and value in _SERVED_STATES
    if not known or (value == "measured" and facts is None):
        drops.add()
        return "not_measured"
    return str(value)


def _earlier_facts(state: str, reason: str, facts: Optional[NodeFacts]) -> Optional[NodeFacts]:
    """The facts an entry holds. UMRS keeps the facts measured earlier, with
    their own date, on a pending entry and after an attempt that failed for a
    soft reason; a ``not_measured`` entry with another reason (or one whose
    state R4 replaced, which has no reason) holds none."""
    if state == "not_measured" and reason not in SOFT_REASONS:
        return None
    return facts


def _entry(raw: Any, drops: _Drops) -> _Entry:
    raw = _obj(raw, drops)
    facts = _facts(raw.get("facts"), drops)
    state = _state(raw.get("state"), facts, drops)
    known = raw.get("state") == state
    attempt = _obj(raw.get("last_attempt"), drops)
    # A reason beside a state R4 replaced is not that state's reason.
    reason = _member(raw.get("reason"), REASONS, drops) if known else ""
    return _Entry(
        state=state,
        reason=reason,
        at=_when(raw.get("measured_at"), drops),
        attempt_at=_when(attempt.get("at"), drops),
        attempt_reason=_member(attempt.get("reason"), REASONS, drops),
        facts=_earlier_facts(state, reason, facts),
    )


def _entries(value: Any, drops: _Drops) -> tuple[dict[str, _Entry], int]:
    """The compute entries by partition name, and how many R4 could not read:
    a name outside the charset or beyond the cap is dropped and counted, and
    so is a compute part that is no object."""
    cut = _Drops(drops)
    raw = _obj(value, cut)
    names = sorted(name for name in raw if _fits(name, _PARTITION))
    cut.add(len(raw) - len(names))
    cut.add(len(names) - _MAX_COMPUTE)
    return {name: _entry(raw[name], drops) for name in names[:_MAX_COMPUTE]}, cut.n


# ── one partition ────────────────────────────────────────────────────────────


def _largest(numbers: list[int]) -> int:
    return max(numbers, default=0)


def _gpus(groups: tuple[_Group, ...], lower_bound: bool) -> Optional[int]:
    """The largest per-node GPU count over the node groups, each group's
    gres summed (:func:`_group_gpus`). 0 only when the listing is complete
    and names no GPU; None when rows were dropped, at the site or at the
    re-check, and for a partition the listing holds no node group of."""
    if not groups:
        return None
    seen = map(_group_gpus, (group.gres for group in groups))
    known = [count for count in seen if count is not None]
    if known:
        return max(known)
    return None if lower_bound else 0


def _view(row: _Listed, entry: _Entry, *, lower_bound: bool) -> PartitionView:
    groups = row.groups
    return PartitionView(
        name=row.name,
        available=row.available,
        max_time=row.max_time,
        max_seconds=slurm_seconds(row.max_time),
        default_time=row.default_time,
        default_seconds=slurm_seconds(row.default_time),
        nodes=min(sum(group.nodes for group in groups), _MAX_INT),
        node_groups=len(groups),
        cpus=_largest([group.cpus for group in groups]),
        memory_mb=_largest([group.memory_mb for group in groups]),
        gpus=_gpus(groups, lower_bound),
        gres=tuple(sorted({token for group in groups for token in group.gres})),
        features=tuple(sorted({token for group in groups for token in group.features})),
        compute=entry.state,
        reason=entry.reason,
        compute_at=entry.at,
        attempt_at=entry.attempt_at,
        attempt_reason=entry.attempt_reason,
        facts=entry.facts,
    )


def _listing(login: dict[str, Any], drops: _Drops) -> tuple[dict[str, _Listed], bool]:
    """The listed partitions by name, and whether the listing is a lower
    bound: the site dropped rows, or the re-check dropped a partition row, a
    node group or a gres token (also beyond a cap, or a name listed twice),
    or a listing key (partitions, node_groups, gres) is absent."""
    cut = _Drops(drops)
    listed: dict[str, _Listed] = {}
    for row in _rows(_listing_key(login, "partitions", cut), _MAX_PARTITIONS, _listed, cut):
        if row.name in listed:
            cut.add()
        else:
            listed[row.name] = row
    return listed, _dropped_some(login.get("dropped_rows"), cut)


def _partitions(
    listed: dict[str, _Listed], entries: dict[str, _Entry], lower_bound: bool
) -> tuple[PartitionView, ...]:
    """Every listed partition with its compute entry (``not_surveyed`` without
    one), and every compute entry the listing does not name: no node
    group, so its state and counts are unknown (``summary`` and the views
    say so; the view's own ``available`` and zeros there are not facts)."""
    views = [
        _view(row, entries.get(name, _NO_ENTRY), lower_bound=lower_bound)
        for name, row in listed.items()
    ]
    for name in entries.keys() - listed.keys():
        unlisted = _Listed(name, False, "", "", ())
        views.append(_view(unlisted, entries[name], lower_bound=True))
    return tuple(sorted(views, key=lambda view: view.name))


# ── parse ────────────────────────────────────────────────────────────────────


def _served_status(value: Any) -> str:
    known = isinstance(value, str) and value in _SERVED_STATUSES
    return str(value) if known else "unreadable"


def _is_record(record: dict[str, Any]) -> bool:
    """A record of a format R4 reads, with a login part."""
    if not isinstance(record.get("login"), dict):
        return False
    version = record.get("format")
    return not isinstance(version, bool) and version in _RECORD_FORMATS


def _measured(
    site: str, status: str, flags: dict[str, bool], record: dict[str, Any], drops: _Drops
) -> SiteRecord:
    login = record["login"]
    scheduler = _obj(login.get("scheduler"), drops)
    listed, lower_bound = _listing(login, drops)
    entries, compute_dropped = _entries(record.get("compute"), drops)
    system, names, modules_dropped, modules_long = _modules(login.get("modules"), drops)
    fields: dict[str, Any] = {
        "measured_at": _when(record.get("measured_at"), drops),
        "collector": _text(record.get("collector"), _WORD, drops),
        "scheduler_kind": _text(scheduler.get("kind"), _WORD, drops),
        "scheduler_version": _text(scheduler.get("version"), _SCHEDULER_VERSION, drops),
        "partitions": _partitions(listed, entries, lower_bound),
        "compute_dropped": compute_dropped,
        "login_dropped": _int(login.get("dropped_rows"), drops),
        "login_errors": _login_errors(login, drops),
        "tools": tuple(sorted(_rows(login.get("tools"), _MAX_TOOLS, _tool, drops))),
        "filesystems": tuple(
            sorted(_rows(login.get("filesystems"), _MAX_FILESYSTEMS, _filesystem, drops))
        ),
    }
    return SiteRecord(
        site=sites.safe_text(site, 64),
        status=status,
        flags=flags,
        lower_bound=lower_bound,
        modules_system=system,
        module_names=names,
        modules_dropped=modules_dropped,
        modules_long=modules_long,
        dropped=drops.n,
        error="",
        **fields,
    )


def _parse(site: str, body: Any) -> SiteRecord:
    if not isinstance(body, dict):
        return blank(site, "unreadable")
    drops = _Drops()
    status = _served_status(body.get("status"))
    flags = _flags(body.get("flags"), drops)
    if status == "never":
        return blank(site, "never", flags=flags, dropped=drops.n)
    record = body.get("record")
    if status == "unreadable" or not isinstance(record, dict) or not _is_record(record):
        return blank(site, "unreadable")
    return _measured(site, status, flags, record, drops)


def parse(site: str, body: Any) -> SiteRecord:
    """The served ``body`` as a :class:`SiteRecord` named ``site`` (R4's own
    source name; the served one is never read). Never raises: a body that is
    no object, an unknown status or a record R4 cannot read is ``unreadable``."""
    try:
        return _parse(site, body)
    except Exception:  # noqa: BLE001 - hostile input reads as unreadable, never a crash
        return blank(site, "unreadable")


# ── read and cache ───────────────────────────────────────────────────────────


def _error_text(exc: BaseException) -> str:
    lines = str(exc).strip().splitlines()
    return sites.safe_text(lines[0] if lines else "") or type(exc).__name__


def read(client: Any, *, site: str = "", timeout: float = 10.0) -> SiteRecord:
    """Read and parse the site's record through ``client``. Never raises: a
    404 is ``unsupported`` (an older server), any other failure ``unreadable``
    with its safe text in ``error``."""
    try:
        body = client.site_capability_record(timeout=timeout)
    except Exception as exc:  # noqa: BLE001 - a site's refusal is that record's status
        if getattr(exc, "status_code", None) == 404:
            return blank(site, "unsupported")
        return blank(site, "unreadable", error=_error_text(exc))
    return parse(site, body)


def raw_body(client: Any, *, timeout: float = 10.0) -> dict[str, Any]:
    """The body as the site served it, uncached and unchecked: for the CLI's
    ``--raw`` in a person's terminal only. Refused before any request where
    an agent acts (:data:`RAW_PERSON_ONLY`); else raises as the client does."""
    from .actor import is_agent
    from .errors import R4Error

    if is_agent():
        raise R4Error(RAW_PERSON_ONLY)
    body = client.site_capability_record(timeout=timeout)
    return body if isinstance(body, dict) else {}


_CACHE: dict[tuple[str, str, str], tuple[float, SiteRecord]] = {}
_LOCK = threading.Lock()
_clock: Callable[[], float] = time.monotonic


def clear_cache() -> None:
    with _LOCK:
        _CACHE.clear()


def _credential_text(config: Any) -> str:
    """What names the caller at this gateway: the user of a site login (its
    token changes every hour), else the key."""
    from .site_tokens import login_user

    profile = getattr(config, "login_profile", None)
    user = login_user(profile) if profile else None
    return f"login {user}" if user else str(getattr(config, "api_key", None) or "")


def _cache_key(client: Any, site: str) -> tuple[str, str, str]:
    """Site name, gateway URL and a digest of the credential, as
    ``sites._cache_key`` keys a row: another key reads again. A client
    without ``_config`` (a test's stand-in) is keyed by its ``config``."""
    config = getattr(client, "_config", None)
    if config is None:
        config = getattr(client, "config", None)
    try:
        text = _credential_text(config)
    except Exception:  # noqa: BLE001 - no readable credential is its own cache line
        text = ""
    digest = hashlib.sha256(text.encode()).hexdigest()[:16] if text else ""
    return (site, str(getattr(config, "gateway_url", "") or ""), digest)


def _ttl(record: SiteRecord) -> float:
    """A record that may change soon (unreadable, or a job still pending) is
    read again soon."""
    pending = any(view.compute == "pending" for view in record.partitions)
    if pending or record.status == "unreadable":
        return sites.ERROR_TTL_SEC
    return sites.SITES_TTL_SEC


def for_client(
    client: Any, *, site: str = "", refresh: bool = False, timeout: float = 10.0
) -> SiteRecord:
    """The site's record, from the in-memory cache while fresh. ``refresh``
    reads again and replaces the cached one. Only the parsed record is kept."""
    key = _cache_key(client, site)
    with _LOCK:
        hit = None if refresh else _CACHE.get(key)
    if hit is not None and _clock() - hit[0] < _ttl(hit[1]):
        return hit[1]
    record = read(client, site=site, timeout=timeout)
    with _LOCK:
        _CACHE[key] = (_clock(), record)
    return record


# ── summary ──────────────────────────────────────────────────────────────────


def _date(when: str) -> str:
    return when[:10] or "an unknown date"


def _status_notes(rec: SiteRecord) -> list[str]:
    fixed = {
        "never": [NOTE_NEVER],
        "unsupported": [NOTE_UNSUPPORTED],
        "unreadable": [NOTE_UNREADABLE],
        "measured": [NOTE_GRANT],
        "stale": [NOTE_GRANT, NOTE_STALE.format(date=_date(rec.measured_at))],
    }
    return fixed.get(rec.status, [NOTE_UNREADABLE])


def _earlier(view: PartitionView) -> bool:
    """Whether the entry's facts are from an earlier survey: kept on a pending
    or not measured entry, or older than the entry's last attempt."""
    if view.facts is None:
        return False
    if view.compute != "measured":
        return True
    return bool(view.compute_at) and view.attempt_at > view.compute_at


def _node_errors(nodes: list[NodeFacts]) -> tuple[str, ...]:
    named = {part for facts in nodes for part in facts.errors}
    return tuple(part for part in NODE_PARTS if part in named)


def _partition_notes(rec: SiteRecord) -> list[str]:
    views = rec.partitions
    nodes = [view.facts for view in views if view.facts is not None]
    unmeasured = _node_errors(nodes)
    checks = (
        (bool(nodes), NOTE_NODE),
        (bool(unmeasured), NOTE_NODE_ERRORS.format(parts=", ".join(unmeasured))),
        (any(facts.lower_bound for facts in nodes), NOTE_NODE_LOWER_BOUND),
        (any(view.compute == "not_surveyed" for view in views), NOTE_NOT_SURVEYED),
        (any(_earlier(view) for view in views), NOTE_ATTEMPT),
    )
    return [text for on, text in checks if on]


def notes(rec: SiteRecord) -> list[str]:
    """The fixed sentences that say how to read ``rec``."""
    cut = rec.modules_dropped + rec.modules_long
    # A number only when the site gave one: never "(0 dropped at the site)".
    counted = NOTE_LOWER_BOUND.format(n=rec.login_dropped)
    checks = (
        (rec.lower_bound, counted if rec.login_dropped else NOTE_LOWER_BOUND_UNCOUNTED),
        (bool(rec.login_errors), NOTE_LOGIN_ERRORS.format(parts=", ".join(rec.login_errors))),
        (cut > 0, NOTE_MODULES_CUT.format(n=cut)),
        (bool(rec.flags), NOTE_FLAGS),
        (rec.compute_dropped > 0, NOTE_COMPUTE_DROPPED),
    )
    general = [text for on, text in checks if on]
    return _status_notes(rec) + general + _partition_notes(rec)


def isolation_text(facts: NodeFacts) -> str:
    """The one fixed sentence on a node's build isolation. It says what the
    survey job could make on that node, never what a job may do."""
    if facts.isolation is None:
        return ISOLATION_NOT_MEASURED
    made = [word for (_name, word), on in zip(ISOLATION_TOOLS, facts.isolation) if on]
    if not made:
        return ISOLATION_NOT_MADE
    return ISOLATION_MADE.format(tools=" and ".join(made))


def _facts_row(facts: NodeFacts) -> dict[str, Any]:
    """The facts as a dict. ``isolation`` is the two named booleans or null
    (not measured, never false); ``isolation_text`` is its sentence."""
    row = asdict(facts)
    names = [name for name, _word in ISOLATION_TOOLS]
    measured = facts.isolation is not None
    row["isolation"] = dict(zip(names, facts.isolation or ())) if measured else None
    row["isolation_text"] = isolation_text(facts)
    return row


def _compute_row(view: PartitionView, with_facts: bool) -> dict[str, Any]:
    attempt = {"at": view.attempt_at, "reason": view.attempt_reason}
    row: dict[str, Any] = {
        "state": view.compute,
        "reason": view.reason,
        "measured_at": view.compute_at,
        "last_attempt": attempt if view.attempt_at or view.attempt_reason else None,
        # True: the entry holds facts of an earlier survey (dated measured_at).
        "earlier_facts": _earlier(view),
    }
    if with_facts and view.facts is not None:
        row["facts"] = _facts_row(view.facts)
    return row


_ROW_KEYS = (
    "name",
    "available",
    "max_time",
    "max_seconds",
    "default_time",
    "default_seconds",
    "nodes",
    "node_groups",
    "cpus",
    "memory_mb",
    "gpus",
    "gres",
    "features",
)


#: What a row holds as null when the listing has no node group of the
#: partition (a compute entry alone, a row without its groups).
_UNLISTED_KEYS = ("available", "nodes", "cpus", "memory_mb")


def _partition_row(view: PartitionView, with_facts: bool) -> dict[str, Any]:
    """One row. ``listed`` says whether the scheduler's listing holds a node
    group of the partition; without one its state and counts are null
    (unknown, never "down" or 0), and so is a time limit it does not give."""
    row: dict[str, Any] = {key: getattr(view, key) for key in _ROW_KEYS}
    row["listed"] = view.node_groups > 0
    if not row["listed"]:
        row.update(dict.fromkeys(_UNLISTED_KEYS))
        row["max_time"], row["default_time"] = view.max_time or None, view.default_time or None
    row["gres"], row["features"] = list(view.gres), list(view.features)
    row["compute"] = _compute_row(view, with_facts)
    return row


def _partition_rows(rec: SiteRecord, partition: Optional[str]) -> list[dict[str, Any]]:
    """One named row with its facts, else the first rows without facts:
    those with a compute entry first, then by name."""
    if partition is not None:
        return [_partition_row(view, True) for view in rec.partitions if view.name == partition]
    ordered = sorted(rec.partitions, key=lambda view: (view.compute == "not_surveyed", view.name))
    return [_partition_row(view, False) for view in ordered[:MAX_SUMMARY_PARTITIONS]]


def _module_rows(rec: SiteRecord, modules: Optional[str], limit: int) -> dict[str, Any]:
    wanted = sites.safe_text(modules or "", 64).lower()
    matched = [name for name in rec.module_names if wanted in name.lower()] if wanted else []
    shown = max(1, min(limit, MAX_SUMMARY_MODULES))
    return {
        "system": rec.modules_system,
        "count": len(rec.module_names),
        "dropped": rec.modules_dropped,
        "long": rec.modules_long,
        "filter": wanted,
        "matched": len(matched),
        "names": matched[:shown],
    }


def _size(out: dict[str, Any]) -> int:
    return len(json.dumps(out))


def _without(key: str) -> Callable[[dict[str, Any], int], None]:
    def cut(out: dict[str, Any], _budget: int) -> None:
        for row in out["partitions"]:
            row.pop(key, None)

    return cut


def _without_facts(out: dict[str, Any], _budget: int) -> None:
    for row in out["partitions"]:
        row["compute"].pop("facts", None)


def _fewer(key: str, keep: int = 0) -> Callable[[dict[str, Any], int], None]:
    """Cut the list at ``key`` from its end, down to ``keep`` items."""

    def cut(out: dict[str, Any], budget: int) -> None:
        rows = out["modules"]["names"] if key == "names" else out[key]
        while len(rows) > keep and _size(out) > budget:
            rows.pop()
        out["partitions_shown"] = len(out["partitions"])

    return cut


def _shrink(out: dict[str, Any], budget: int, keep: int) -> None:
    """Cut ``out`` until its JSON fits ``budget`` characters, what nobody
    asked for first: the features, the gres, the tools, the file systems,
    then partition rows down to ``keep``, then the module names (they were
    asked for by a filter), then the node facts. ``keep`` is 1 for a row
    asked by name: it is never removed, and stays without its facts even
    over the budget. A key that is cut is absent, never empty, a list that
    is cut is shorter, and ``truncated`` says so."""
    cuts = (
        _without("features"),
        _without("gres"),
        _fewer("tools"),
        _fewer("filesystems"),
        _fewer("partitions", keep),
        _fewer("names"),
        _without_facts,
    )
    for cut in cuts:
        if _size(out) <= budget:
            return
        out["truncated"] = True
        cut(out, budget)


def _summary_notes(rec: SiteRecord, partition: Optional[str], rows: list[Any]) -> list[str]:
    """The record's notes; a row shown that the listing does not hold is
    said to be unknown, and a name asked for that the record does not list
    to prove nothing."""
    found = notes(rec)
    if any(not row["listed"] for row in rows):
        found.append(NOTE_NOT_LISTED)
    if partition is not None and not rows and rec.status in _SERVED_STATUSES[:2]:
        found.append(NOTE_NO_SUCH_PARTITION)
    return found


def summary(
    rec: SiteRecord,
    *,
    partition: Optional[str] = None,
    modules: Optional[str] = None,
    limit: int = MAX_SUMMARY_MODULES,
    budget: int = 12000,
) -> dict[str, Any]:
    """``rec`` as one bounded dict of re-checked values, with its notes.

    Without ``partition``: at most 32 partition rows, no node facts.
    ``partition=NAME``: that row only, with its facts. ``modules=TEXT``: the
    first ``limit`` (at most 50) module names that contain TEXT, any case.
    ``json.dumps`` of the result is at most ``budget`` characters (a budget
    too small for the fixed part and the one row asked by name is exceeded,
    with ``truncated`` set)."""
    rows = _partition_rows(rec, partition)
    out: dict[str, Any] = {
        "site": rec.site,
        "status": rec.status,
        "measured_at": rec.measured_at,
        "collector": rec.collector,
        "flags": dict(rec.flags),
        "flags_not_stated": [key for key in FLAG_KEYS if key not in rec.flags],
        "scheduler": {"kind": rec.scheduler_kind, "version": rec.scheduler_version},
        "lower_bound": rec.lower_bound,
        "login_errors": list(rec.login_errors),
        "partitions": rows,
        "partitions_total": len(rec.partitions),
        "partitions_shown": len(rows),
        "modules": _module_rows(rec, modules, limit),
        "tools": [dict(zip(("name", "kind", "version"), tool)) for tool in rec.tools],
        "filesystems": [
            dict(zip(("role", "type", "total_bytes", "free_bytes"), row)) for row in rec.filesystems
        ],
        "dropped": rec.dropped,
        "compute_dropped": rec.compute_dropped,
        "truncated": partition is None and len(rows) < len(rec.partitions),
        "notes": _summary_notes(rec, partition, rows),
    }
    _shrink(out, budget, 0 if partition is None else 1)
    return out
