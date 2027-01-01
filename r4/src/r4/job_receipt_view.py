"""Who started a job and how far its cancel got, in words (ADR-139 D-6).

The UMRS job receipt carries two sections beside the results: ``attribution``
(who started the job) and ``cancellation`` (the stored cancel record), and it
names in ``warnings`` why something in either is not shown. Every surface that
shows a receipt (``r4 job receipt``, the assistant's ``job_receipt`` tool, the
ACP ``jobs/receipt`` read) takes its lines from here, so none of them claims
more than the server recorded.

Two rules hold in every line. A null is never turned into a statement: a
missing approver prints nothing, because the server also sends null for an
approver it does not show. And every string of the server is printed without
control characters: a cancel reason is free text a person typed.

A cancelled workflow run also carries ``step_cancellations``: the cancel
record of each scheduler job of its steps. Each becomes one line under the
run's own cancel, in the same words.

An older server sends neither section. Then there are no lines and
:func:`without_sections` returns the receipt as it is, so each surface shows
exactly what it showed before.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

from .cancel_state import cancel_sentence
from .workflow_serving import clean

ATTRIBUTION = "attribution"
CANCELLATION = "cancellation"
STEP_CANCELLATIONS = "step_cancellations"

# What each recorded actor says, and no more: ``agent`` is a marker the server
# recorded, ``user`` is a start the server decided with no such marker.
_ACTORS = {
    "agent": "an assistant (the server recorded an agent marker)",
    "user": "a person (the server recorded no agent marker)",
}
_NOT_RECORDED = "not recorded"

_ATTRIBUTION_FIELDS = (
    ("session_id", "Session"),
    ("plan_id", "Plan"),
    ("approved_by", "Approved by"),
)
_CANCEL_FIELDS = (
    ("requested_by", "Cancel requested by"),
    ("actor", "Cancel requested as"),
    ("requested_at", "Cancel requested at"),
    ("reason", "Cancel reason"),
    ("scheduler_job_id", "Scheduler job"),
    ("acknowledged_at", "Scheduler accepted the cancel at"),
    # The witness is the end the scheduler reported, which need not be a
    # cancel (a job can complete before the cancel reaches it): the labels
    # name what the fields hold, and the first line says whether it counted.
    ("confirmed_at", "End reported at"),
    ("witness", "End reported as"),
)


def _safe(value: Any) -> Optional[str]:
    """A server string on one line without control or bidi characters; None
    for anything that is not text or has nothing left to print."""
    if not isinstance(value, str):
        return None
    return clean(" ".join(value.split())) or None


def _fields(section: Mapping[str, Any], fields: tuple[tuple[str, str], ...]) -> list[str]:
    """One ``Label: value`` line per field of *section* that holds text."""
    pairs = ((label, _safe(section.get(key))) for key, label in fields)
    return [f"{label}: {text}" for label, text in pairs if text]


def _shown(receipt: Any) -> tuple[str, ...]:
    """The sections of *receipt* this module puts into words: an attribution
    that is an object, and a cancellation that is an object or null. A
    section the server did not send, or sent in another shape, is left to
    the surface as it was."""
    if not isinstance(receipt, Mapping):
        return ()
    shown = []
    if isinstance(receipt.get(ATTRIBUTION), Mapping):
        shown.append(ATTRIBUTION)
    if CANCELLATION in receipt and isinstance(receipt[CANCELLATION], (Mapping, type(None))):
        shown.append(CANCELLATION)
    if isinstance(receipt.get(STEP_CANCELLATIONS), list):
        shown.append(STEP_CANCELLATIONS)
    return tuple(shown)


def _step_entries(receipt: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """The step job cancel records of *receipt* that are objects; none for a
    receipt without the list or with another shape under its key."""
    entries = receipt.get(STEP_CANCELLATIONS)
    if not isinstance(entries, list):
        return []
    return [entry for entry in entries if isinstance(entry, Mapping)]


def _is_note(warning: Any, sections: tuple[str, ...]) -> bool:
    """*warning* is the server's note on one of *sections*."""
    return isinstance(warning, Mapping) and warning.get("section") in sections


def _notes(receipt: Mapping[str, Any], section: str) -> list[str]:
    """The server's warnings on *section*, in its words."""
    warnings = receipt.get("warnings")
    if not isinstance(warnings, list):
        return []
    reasons = (_safe(w.get("reason")) for w in warnings if _is_note(w, (section,)))
    return [f"Note ({section}): {reason}" for reason in reasons if reason]


def _started_by(actor: Any) -> str:
    """The first attribution line. A value this client does not know is
    shown as sent; nothing, or no text, is "not recorded"."""
    text = _safe(actor)
    return f"Started by: {_ACTORS.get(text, text) if text else _NOT_RECORDED}"


def _attribution_lines(receipt: Mapping[str, Any]) -> list[str]:
    section = receipt[ATTRIBUTION]
    lines = [_started_by(section.get("actor")), *_fields(section, _ATTRIBUTION_FIELDS)]
    return lines + _notes(receipt, ATTRIBUTION)


def _cancellation_lines(receipt: Mapping[str, Any]) -> list[str]:
    """The cancel record in words; for a null record only the server's note
    on it, when it sent one. Nothing is said about a cancel the server kept
    no record of."""
    section = receipt[CANCELLATION]
    lines: list[str] = []
    if section is not None:
        lines = [f"Cancel: {cancel_sentence(section.get('state'))}"]
        lines += _fields(section, _CANCEL_FIELDS)
    return lines + _notes(receipt, CANCELLATION)


# Why the step lane sent the scancel, as the server names it.
_CAUSES = {
    "run_cancelled": "sent for the run's cancel",
    "lane": "sent by the step lane itself",
}
_STEP_FIELDS = (
    ("acknowledged_at", "scheduler accepted the cancel at"),
    ("confirmed_at", "end reported at"),
    ("witness", "end reported as"),
)


def _step_line(entry: Mapping[str, Any]) -> str:
    """One step job's cancel record on one line: which job, how far its
    cancel got, and only the facts the server recorded for it."""
    step = _safe(entry.get("step")) or _NOT_RECORDED
    job = _safe(entry.get("scheduler_job_id")) or _NOT_RECORDED
    cause = _CAUSES.get(_safe(entry.get("cause")) or "")
    facts = [f"{label} {text}" for label, text in _step_facts(entry)]
    line = f"Step {step}, scheduler job {job}: {cancel_sentence(entry.get('state'))}"
    return " ".join([line, *(f"({part})" for part in [cause, *facts] if part)])


def _step_facts(entry: Mapping[str, Any]) -> list[tuple[str, str]]:
    pairs = ((label, _safe(entry.get(key))) for key, label in _STEP_FIELDS)
    return [(label, text) for label, text in pairs if text]


def _step_lines(receipt: Mapping[str, Any]) -> list[str]:
    return [_step_line(entry) for entry in _step_entries(receipt)]


_LINES = {
    ATTRIBUTION: _attribution_lines,
    CANCELLATION: _cancellation_lines,
    STEP_CANCELLATIONS: _step_lines,
}


def receipt_lines(receipt: Any) -> list[str]:
    """The lines a person or the model reads for the attribution and the
    cancellation of *receipt*; an empty list for an older server's receipt."""
    return [line for section in _shown(receipt) for line in _LINES[section](receipt)]


def without_sections(receipt: Any) -> Any:
    """*receipt* without what :func:`receipt_lines` already says: the two
    sections, and their notes in ``warnings``. A surface that prints every
    field prints this, then the lines. The other warnings stay as they are;
    an older server's receipt is returned unchanged."""
    shown = _shown(receipt)
    if not shown:
        return receipt
    rest = {key: value for key, value in receipt.items() if key not in shown}
    if isinstance(rest.get("warnings"), list):
        rest["warnings"] = [w for w in rest["warnings"] if not _is_note(w, shown)]
    return rest


#: The key under which a machine-readable answer carries the lines, beside
#: the receipt's own fields, which it passes through unchanged.
SUMMARY_KEY = "summary_lines"


def summary_field(receipt: Any) -> dict[str, list[str]]:
    """``{SUMMARY_KEY: lines}`` to put beside a receipt, or nothing at all
    for an older server's receipt, whose answer then keeps its old shape."""
    lines = receipt_lines(receipt)
    return {SUMMARY_KEY: lines} if lines else {}


def with_summary(receipt: Any) -> Any:
    """*receipt* with the lines added under :data:`SUMMARY_KEY`, for the
    assistant: it reads the server's fields and, next to them, what they do
    and do not say. An older server's receipt is returned unchanged."""
    extra = summary_field(receipt)
    return {**receipt, **extra} if extra else receipt
