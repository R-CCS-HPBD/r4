"""The wording of a workflow run's serving block (slice 5b).

UMRS puts ``execution.serving`` (v1) on the workflow status GET and the ZMQ
status reply: which endpoint each serving step uses, in what state, and for
how long. The server computes every fact, remaining times included; this
module only formats them. It is pure (no I/O, no clock), and
``packages/r4-tui-v3/src/lib/workflow-serving.ts`` is its twin: both are held
to ``contracts/workflow-serving/v1/cases.json`` byte for byte.

Three signals stay apart: no ``serving`` key (an older server,
:func:`serving_view` gives None), ``{"v": 1, "unavailable": <reason>}`` (a
view with ``unavailable`` set), and an empty block (a view that is
:attr:`ServingView.empty`: print nothing). Every string from the payload
passes :func:`clean` when it is parsed.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field, replace
from typing import Any, Mapping

SERVING_VERSION = 1

#: The console state glyphs (packages/r4-console-core/src/render/glyphs.ts
#: ``STATE_GLYPHS`` / ``STATE_GLYPHS_ASCII``); the fixture asserts each one.
GLYPHS: dict[str, str] = {
    "runningStatic": "●",
    "done": "✓",
    "failed": "✗",
    "blocked": "⊘",
    "stopped": "■",
    "waiting": "◦",
}
GLYPHS_ASCII: dict[str, str] = {
    "runningStatic": "*",
    "done": "+",
    "failed": "x",
    "blocked": "!",
    "stopped": "#",
    "waiting": "o",
}

#: States of a row that still holds, or is about to hold, its GPUs.
LIVE_STATES = frozenset({"waiting", "runningStatic", "blocked"})

SEP = " · "
ELLIPSIS = "…"

#: C0, DEL, C1, then the zero-width marks (U+200B-200F) and the bidi
#: embeddings, overrides and isolates (U+202A-202E, U+2066-2069): they can
#: reorder or hide what a printed job id, error or hint reads as.
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")

#: Registry status word (lowercase) -> (state, WORD).
_STATUS: dict[str, tuple[str, str]] = {
    "pending": ("waiting", "PENDING"),
    "provisioning": ("waiting", "PROVISIONING"),
    "starting": ("waiting", "STARTING"),
    "queued": ("waiting", "QUEUED"),
    "ready": ("runningStatic", "READY"),
    "degraded": ("blocked", "DEGRADED"),
    "draining": ("stopped", "DRAINING"),
    "expired": ("stopped", "EXPIRED"),
    "terminated": ("stopped", "STOPPED"),
    "stopped": ("stopped", "STOPPED"),
    "gone": ("stopped", "GONE"),
    "failed": ("failed", "FAILED"),
    "refused": ("failed", "REFUSED"),
}

#: Origins that name the state whatever the status says.
_ORIGIN: dict[str, tuple[str, str]] = {
    "external": ("done", "HOSTED"),
    "refused": ("failed", "REFUSED"),
    "gone": ("stopped", "GONE"),
    "unknown": ("waiting", "UNKNOWN"),
}

#: Step phase -> (state, WORD), for every phase but ``routed``.
_PHASE: dict[str, tuple[str, str]] = {
    "waiting": ("waiting", "WAITING"),
    "deferred": ("waiting", "DEFERRED"),
    "planned": ("waiting", "PLANNED"),
    "routing_error": ("failed", "NO ROUTE"),
    "gave_up": ("failed", "GAVE UP"),
    "not_run": ("stopped", "NOT RUN"),
}

_KEEP_NOTE = {"default": " (default)", "kept": " (kept)"}
_RELEASE = {"pending": "release pending", "releasing": "releasing"}
_UNAVAILABLE = {
    "record_not_in_memory": "run record not in memory",
    "error": "server error",
}

#: The ``unavailable`` reason a view gets for a block newer than v1.
NEWER_FORMAT = "newer_format"

#: What a ``shared`` row may not carry (UMRS sends it on ``full`` rows only);
#: the client drops it too, so a server bug cannot show another owner's
#: identifiers.
_FULL_ONLY: dict[str, Any] = {
    "job_id": None,
    "serve_ceiling_at": None,
    "expires_in_sec": None,
    "error": None,
    "keep_source": None,
    "release": None,
    "start": None,
    "lead_sec": None,
}
#: A ``hidden`` row keeps key, model, origin, visibility and steps only.
_NOT_HIDDEN: dict[str, Any] = {
    **_FULL_ONLY,
    "variant": None,
    "status": None,
    "hard_deadline": False,
    "serve_remaining_sec": None,
    "keep": None,
}


# ── the parsed view ──────────────────────────────────────────────────────


@dataclass(frozen=True)
class EndpointRow:
    """One ``serving.endpoints`` row. Any key may be missing on the wire."""

    key: str = ""
    model: str | None = None
    variant: str | None = None
    origin: str = ""
    visibility: str = ""
    status: str | None = None
    steps: tuple[str, ...] = ()
    job_id: str | None = None
    hard_deadline: bool = False
    serve_remaining_sec: int | None = None
    serve_ceiling_at: str | None = None
    expires_in_sec: int | None = None
    error: str | None = None
    keep: str | None = None
    keep_source: str | None = None
    release: str | None = None
    start: str | None = None
    lead_sec: int | None = None


@dataclass(frozen=True)
class StepServe:
    """One ``serving.steps`` entry: the step's endpoint key and phase."""

    name: str = ""
    endpoint: str | None = None
    phase: str = ""
    model: str | None = None
    requires: tuple[str, ...] = ()
    wait_status: str | None = None
    since: float | None = None
    gives_up_in_sec: int | None = None
    start: str | None = None
    waits_for: tuple[str, ...] = ()


@dataclass(frozen=True)
class ServingView:
    """A parsed ``serving`` block (or its ``unavailable`` form)."""

    v: int = SERVING_VERSION
    run_terminal: bool = False
    endpoints: tuple[EndpointRow, ...] = ()
    steps: Mapping[str, StepServe] = field(default_factory=dict)
    unavailable: str | None = None

    @property
    def empty(self) -> bool:
        """Nothing to show: clients print nothing (today's bytes)."""
        return not (self.endpoints or self.steps or self.unavailable)

    def row(self, key: str | None) -> EndpointRow | None:
        """The endpoint row with *key*, if any."""
        return next((r for r in self.endpoints if key and r.key == key), None)


def clean(text: Any) -> str:
    """*text* with control characters (C0, C1, ESC, DEL), zero-width marks
    and bidi controls dropped."""
    if text is None:
        return ""
    return _CONTROL_RE.sub("", str(text))


def _str(value: Any) -> str | None:
    return (clean(value) or None) if isinstance(value, str) else None


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if math.isfinite(value) else None


def _num(value: Any) -> float | None:
    number = _int(value)
    return None if number is None else float(value)


def _strs(value: Any) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    return tuple(clean(item) for item in value if isinstance(item, str))


def _scoped(row: EndpointRow) -> EndpointRow:
    """*row* without what its visibility does not allow: everything on a
    ``full`` row, no identifiers on any other, the bare row when hidden."""
    if row.visibility == "full":
        return row
    return replace(row, **(_NOT_HIDDEN if row.visibility == "hidden" else _FULL_ONLY))


def parse_endpoint(raw: Mapping[str, Any]) -> EndpointRow:
    """One wire row -> :class:`EndpointRow` (strings cleaned, bad types
    dropped, and the keys its visibility does not allow dropped)."""
    return _scoped(_endpoint_row(raw))


def _endpoint_row(raw: Mapping[str, Any]) -> EndpointRow:
    return EndpointRow(
        key=_str(raw.get("key")) or "",
        model=_str(raw.get("model")),
        variant=_str(raw.get("variant")),
        origin=_str(raw.get("origin")) or "",
        visibility=_str(raw.get("visibility")) or "",
        status=_str(raw.get("status")),
        steps=_strs(raw.get("steps")),
        job_id=_str(raw.get("job_id")),
        hard_deadline=raw.get("hard_deadline") is True,
        serve_remaining_sec=_int(raw.get("serve_remaining_sec")),
        serve_ceiling_at=_str(raw.get("serve_ceiling_at")),
        expires_in_sec=_int(raw.get("expires_in_sec")),
        error=_str(raw.get("error")),
        keep=_str(raw.get("keep")),
        keep_source=_str(raw.get("keep_source")),
        release=_str(raw.get("release")),
        start=_str(raw.get("start")),
        lead_sec=_int(raw.get("lead_sec")),
    )


def parse_step(name: str, raw: Mapping[str, Any]) -> StepServe:
    """One wire step entry -> :class:`StepServe`."""
    wait = raw.get("wait")
    wait = wait if isinstance(wait, Mapping) else {}
    return StepServe(
        name=clean(name),
        endpoint=_str(raw.get("endpoint")),
        phase=_str(raw.get("phase")) or "",
        model=_str(raw.get("model")),
        requires=_strs(raw.get("requires")),
        wait_status=_str(wait.get("status")),
        since=_num(wait.get("since")),
        gives_up_in_sec=_int(wait.get("gives_up_in_sec")),
        start=_str(raw.get("start")),
        waits_for=_strs(raw.get("waits_for")),
    )


def _parse_steps(raw: Any) -> dict[str, StepServe]:
    if not isinstance(raw, Mapping):
        return {}
    return {
        clean(name): parse_step(str(name), entry)
        for name, entry in raw.items()
        if isinstance(entry, Mapping)
    }


def parse_serving(block: Any) -> ServingView | None:
    """The ``serving`` block itself -> a view (None when it is not an object)."""
    if not isinstance(block, Mapping):
        return None
    version = _int(block.get("v")) or SERVING_VERSION
    if version > SERVING_VERSION:
        return ServingView(v=version, unavailable=NEWER_FORMAT)
    reason = _str(block.get("unavailable"))
    if reason:
        return ServingView(v=version, unavailable=reason)
    rows = block.get("endpoints")
    rows = rows if isinstance(rows, list) else []
    return ServingView(
        v=version,
        run_terminal=block.get("run_terminal") is True,
        endpoints=tuple(parse_endpoint(r) for r in rows if isinstance(r, Mapping)),
        steps=_parse_steps(block.get("steps")),
    )


def serving_view(detail: Any) -> ServingView | None:
    """The view of an execution record's ``serving`` key: None when the key
    is absent (an older server), else the parsed block."""
    if not isinstance(detail, Mapping) or "serving" not in detail:
        return None
    return parse_serving(detail["serving"])


# ── wording ──────────────────────────────────────────────────────────────


def format_duration(seconds: int) -> str:
    """A compact remaining time: ``45s``, ``42m``, ``1h05m`` (the serving-window
    wording of ``r4 endpoint``)."""
    seconds = max(int(seconds), 0)
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{seconds // 60}m"
    hours, rest = divmod(seconds, 3600)
    return f"{hours}h{rest // 60:02d}m"


def glyph(state: str, ascii: bool = False) -> str:  # noqa: A002 - the console's word
    """The console glyph of *state* (the ASCII set under ``NO_COLOR``)."""
    table = GLYPHS_ASCII if ascii else GLYPHS
    return table.get(state, table["waiting"])


def fit(text: str, width: int | None = None) -> str:
    """*text* cut to *width* code points, the last one ``…``; None keeps it."""
    if width is None or len(text) <= width:
        return text
    if width <= 1:
        return ELLIPSIS[: max(width, 0)]
    return text[: width - 1] + ELLIPSIS


def status_state(status: str | None) -> tuple[str, str]:
    """A registry status word -> (state, WORD); an unknown word is waiting."""
    word = clean(status).strip().lower()
    return _STATUS.get(word) or ("waiting", word.upper() or "UNKNOWN")


def endpoint_state(row: EndpointRow) -> tuple[str, str]:
    """(state, WORD) of an endpoint row: origin first, then visibility, then
    the registry status."""
    by_origin = _ORIGIN.get(row.origin)
    if by_origin:
        return by_origin
    if row.visibility == "hidden":
        return ("blocked", "NOT VISIBLE")
    if row.status:
        return status_state(row.status)
    if row.origin == "planned":
        return ("waiting", "PLANNED")
    return ("waiting", "PENDING")


def time_text(row: EndpointRow) -> str:
    """``1h12m left`` / ``window@ready`` (hard deadline) or ``idle 40m``
    (soft row), only while the row is live; "" otherwise."""
    if endpoint_state(row)[0] not in LIVE_STATES:
        return ""
    if row.hard_deadline:
        remaining = row.serve_remaining_sec
        return "window@ready" if remaining is None else f"{format_duration(remaining)} left"
    if row.expires_in_sec is not None:
        return f"idle {format_duration(row.expires_in_sec)}"
    return ""


def _label(model: str | None, variant: str | None) -> str:
    if not model:
        return ""
    return f"{model}/{variant}" if variant else model


def model_label(row: EndpointRow) -> str:
    """``<model>[/<variant>]`` of a row; "" when the row names no model."""
    return _label(row.model, row.variant)


def _words(*parts: str) -> str:
    return " ".join(part for part in parts if part)


def endpoint_badge(row: EndpointRow, *, ascii: bool = False, width: int | None = None) -> str:  # noqa: A002
    """``<glyph> <WORD> <model>[/<variant>][ <time>]``."""
    state, word = endpoint_state(row)
    text = _words(glyph(state, ascii), word, _label(row.model, row.variant), time_text(row))
    return fit(text, width)


def keep_text(row: EndpointRow) -> str:
    """``keep:<keep>[ (default)| (kept)]``; "" when the row has no keep."""
    if not row.keep:
        return ""
    return f"keep:{row.keep}{_KEEP_NOTE.get(row.keep_source or '', '')}"


def release_text(row: EndpointRow) -> str:
    """``release pending`` / ``releasing`` (another word as sent); "" without one."""
    return _RELEASE.get(row.release or "", row.release or "")


def _suffixes(row: EndpointRow) -> list[str]:
    parts = [
        keep_text(row),
        "shared" if row.visibility == "shared" else "",
        "reused" if row.origin == "reused" else "",
        release_text(row),
    ]
    return [part for part in parts if part]


def endpoint_line(row: EndpointRow, *, ascii: bool = False, width: int | None = None) -> str:  # noqa: A002
    """The endpoint row: its badge, then ``keep:``, ``shared`` / ``reused``
    and the release word, joined by `` · ``."""
    return fit(SEP.join([endpoint_badge(row, ascii=ascii), *_suffixes(row)]), width)


def error_line(row: EndpointRow, *, width: int | None = None) -> str:
    """``error: <error>`` for a full row with an error (CLI only), else ""."""
    if row.visibility != "full" or not row.error:
        return ""
    return fit(f"error: {row.error}", width)


def extend_hint(row: EndpointRow) -> str:
    """``extend: r4 endpoint extend <job_id> --by 30m`` for a full, live
    hard-deadline row whose window has started; "" otherwise."""
    started = row.hard_deadline and row.serve_remaining_sec is not None
    if not (started and row.visibility == "full" and row.job_id):
        return ""
    if endpoint_state(row)[0] not in LIVE_STATES:
        return ""
    return f"extend: r4 endpoint extend {row.job_id} --by 30m"


def step_state(view: ServingView, step: str) -> tuple[str, str] | None:
    """(state, WORD) of a serving step; None when the view has no such step."""
    entry = view.steps.get(step)
    if entry is None:
        return None
    if entry.phase == "routed":
        row = view.row(entry.endpoint)
        return endpoint_state(row) if row else ("runningStatic", "ROUTED")
    return _PHASE.get(entry.phase) or ("waiting", entry.phase.upper() or "UNKNOWN")


def step_target(view: ServingView, step: str) -> str:
    """What a serving step runs on: its row's ``model[/variant]``, else the
    step's model, else ``any <requires> model``; "" for an unnamed step."""
    entry = view.steps.get(step)
    if entry is None:
        return ""
    return _step_target(entry, view.row(entry.endpoint))


def _step_target(entry: StepServe, row: EndpointRow | None) -> str:
    label = _label(row.model, row.variant) if row else ""
    if label or entry.model:
        return label or str(entry.model)
    if entry.requires:
        return f"any {'+'.join(entry.requires)} model"
    return "any model"


def _waiting_tail(entry: StepServe) -> list[str]:
    parts = [status_state(entry.wait_status)[1] if entry.wait_status else ""]
    if entry.gives_up_in_sec is not None:
        parts.append(f"gives up in {format_duration(entry.gives_up_in_sec)}")
    return [part for part in parts if part]


def _phase_tail(entry: StepServe) -> list[str]:
    if entry.phase == "waiting":
        return _waiting_tail(entry)
    if entry.phase == "deferred" and entry.waits_for:
        return [f"after {', '.join(entry.waits_for)}"]
    return []


def step_badge(
    view: ServingView,
    step: str,
    *,
    ascii: bool = False,
    width: int | None = None,  # noqa: A002
) -> str:
    """The serve badge of a step row: the endpoint badge of a routed step,
    else ``<glyph> <PHASE> <model>`` plus the phase's tail; "" for a step
    the view does not name."""
    entry = view.steps.get(step)
    if entry is None:
        return ""
    row = view.row(entry.endpoint)
    if entry.phase == "routed" and row is not None:
        return endpoint_badge(row, ascii=ascii, width=width)
    state, word = step_state(view, step) or ("waiting", "UNKNOWN")
    head = _words(glyph(state, ascii), word, _step_target(entry, row))
    return fit(SEP.join([head, *_phase_tail(entry)]), width)


def summary(view: ServingView | None) -> str:
    """``serving 1/2 ready`` over the rows this run serves (hosted rows not
    counted); "" when there is none."""
    if view is None:
        return ""
    rows = [row for row in view.endpoints if row.origin != "external"]
    if not rows:
        return ""
    ready = sum(1 for row in rows if endpoint_state(row)[0] == "runningStatic")
    return f"serving {ready}/{len(rows)} ready"


def serving_fields(detail: Any) -> dict[str, Any]:
    """``serving`` (the server block as sent) and ``serving_summary`` (the
    summary, else the notice) for a status payload; {} when the record has
    no ``serving`` key, so an older server's payload is unchanged."""
    if not isinstance(detail, Mapping) or "serving" not in detail:
        return {}
    view = serving_view(detail)
    line = summary(view) or notice(view)
    fields: dict[str, Any] = {"serving": detail["serving"]}
    if line:
        fields["serving_summary"] = line
    return fields


def notice(view: ServingView | None) -> str:
    """The one line for an older server, a newer block format or an
    unavailable block; "" otherwise."""
    if view is None:
        return "serving: not reported by this server"
    if view.v > SERVING_VERSION:
        return f"serving: newer format (v{view.v}), update r4"
    if not view.unavailable:
        return ""
    reason = _UNAVAILABLE.get(view.unavailable, view.unavailable)
    return f"serving: detail unavailable ({reason})"
