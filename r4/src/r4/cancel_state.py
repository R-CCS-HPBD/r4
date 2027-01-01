"""What a cancel answer knows, in words (ADR-139 D-5).

A cancel answered with HTTP 200 means the cancel was requested, not that the
scheduler ended the work. UMRS says how far the cancel got in ``cancel_state``
on its two cancel answers and on the ``job.cancelled`` event. Every surface
that reports a cancel (the commands, the assistant's tools, the job watch)
takes its sentence from here, so none of them claims more than the server
knows. An older server sends no ``cancel_state``: the sentence then says only
that the cancel was requested.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

CANCEL_REQUESTED = "cancel_requested"
CANCEL_ACKNOWLEDGED = "cancel_acknowledged"
CANCELLED = "cancelled"

_SENTENCES = {
    CANCEL_REQUESTED: "Cancel requested; the work may still be running.",
    CANCEL_ACKNOWLEDGED: (
        "The scheduler accepted the cancel; the end of the work is not confirmed yet, "
        "so it may still be running."
    ),
    CANCELLED: "Cancelled.",
}
# No state (an older server, or a run that had already ended) and a state this
# client does not know: say what was done, and nothing about the scheduler.
_UNKNOWN = "Cancel requested."

NOT_THE_END = "This is not the end of the work: check its status before relying on it."


def _text(value: Any) -> Optional[str]:
    """*value* when it is a non-empty string (a test double's attribute is not)."""
    return value if isinstance(value, str) and value else None


def cancel_state_of(source: Any) -> Optional[str]:
    """The ``cancel_state`` a cancel answer, an event detail or a returned
    job or status carries; None when it carries none."""
    if isinstance(source, Mapping):
        return _text(source.get("cancel_state"))
    return _text(getattr(source, "cancel_state", None))


def cancel_message_of(source: Any) -> Optional[str]:
    """The server's own ``message`` of a job cancel answer (it carries the
    Slurm note), or the one kept on the job that answer returned."""
    if isinstance(source, Mapping):
        return _text(source.get("message"))
    return _text(getattr(source, "cancel_message", None))


def cancel_sentence(state: Any) -> str:
    """The sentence a person or the model reads for one ``cancel_state``."""
    return _SENTENCES.get(state, _UNKNOWN) if isinstance(state, str) else _UNKNOWN


def cancel_unconfirmed(state: Any) -> bool:
    """True for a named state other than ``cancelled``: the work may still run."""
    return _text(state) is not None and state != CANCELLED


def job_cancel_text(handle: str, job: Any) -> str:
    """One line for the assistant about the job a cancel returned: the
    sentence, the job status, the state as sent and the server's message."""
    state, message = cancel_state_of(job), cancel_message_of(job)
    facts = f"status={getattr(job, 'status', None)}"
    if state:
        facts += f", cancel_state={state}"
    line = f"Job {handle}: {cancel_sentence(state)} ({facts})"
    return f"{line} Server message: {message}" if message else line
