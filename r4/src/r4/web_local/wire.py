"""Bridge JSONL lines ``r4 web`` writes and reads (lane UX-W3).

The same lines the TUI writes (``packages/r4-tui-v3/src/bridge/wire.ts``):
a request ``{"id", "method", "params"}``, the out-of-band answers
``approval_response`` and ``ask_user_response``, and ``cancel_turn``. Each
builder returns the line as a dict; :func:`encode` makes the JSON text.
"""

from __future__ import annotations

import json

from r4.web_local.seam import Rec, json_text

CANCEL_TURN: Rec = {"cancel_turn": True}


def request_line(request_id: int, method: str, params: Rec) -> Rec:
    """``{"id": request_id, "method": method, "params": params}``."""
    return {"id": request_id, "method": method, "params": params}


def approval_response_line(wire_request_id: object, decision: str) -> Rec:
    """The answer to an ``approval_request``; ``wire_request_id`` is the id
    exactly as the request carried it (a number stays a number)."""
    return {"approval_response": {"id": wire_request_id, "decision": decision}}


def ask_user_response_line(wire_request_id: object, answer: str | None) -> Rec:
    """The answer to an ``ask_user_request``; None dismisses the question."""
    return {"ask_user_response": {"id": wire_request_id, "answer": answer}}


def cancel_turn_line() -> Rec:
    """Stop the running turn (no reply; the bridge writes ``turn_stopped``)."""
    return dict(CANCEL_TURN)


def encode(line: Rec) -> str:
    """One line as compact JSON text, without a newline; always encodable
    as UTF-8 (``seam.json_text``: a lone surrogate stays an escape, so a
    strict UTF-8 pipe never refuses the line and closes the session)."""
    return json_text(line)


def decode_line(raw: object) -> Rec | None:
    """A wire line as a JSON object: a dict as it is, a str (or bytes as
    UTF-8) decoded; None for anything else (broken JSON, a list, a blank)."""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="replace")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None
