"""Typed errors for the native ``view_op`` emitter (plan section 2.5).

``rate_limit``, ``auth``, ``model``, ``timeout``, ``tool``, ``policy``,
``bridge_exit``. :func:`classify_error` reads the error object of a failed
RPC reply (``{"type", "message", "hint"}``). It never answers
``bridge_exit``: a failed reply came from a bridge that is alive.
Port of ``packages/r4-console-core/src/project/errors.ts`` (lane UX-V1).
"""

from __future__ import annotations

import re

from r4.companion.ui.view_ops_state import Rec, text

# Python exception class -> kind. ``RateLimitError`` is the model endpoint's
# 429; ``QuotaRefusedError`` is the platform's own quota refusal.
_BY_TYPE: dict[str, str] = {
    "RateLimitError": "rate_limit",
    "QuotaRefusedError": "rate_limit",
    "AuthenticationError": "auth",
    "R4TimeoutError": "timeout",
    "TimeoutError": "timeout",
    "ModelRouteRefusedError": "policy",
    "PermissionError": "policy",
}

# Message patterns, first match wins: used when the type is not in _BY_TYPE.
_BY_TEXT: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"\b429\b|rate.?limit|too many requests|quota\.|limit reached", re.I),
        "rate_limit",
    ),
    (
        re.compile(
            r"\b401\b|\b403\b|unauthori[sz]ed|forbidden|not signed in"
            r"|invalid (?:api )?(?:key|token)",
            re.I,
        ),
        "auth",
    ),
    (re.compile(r"timed? ?out|\b504\b|\b408\b", re.I), "timeout"),
    (re.compile(r"blocked by policy|not allowed by|refused by policy", re.I), "policy"),
)

# ``try again in 20s``, ``retry in 20s``, ``retry after 20 seconds``.
_RETRY_AFTER = re.compile(r"(?:try again|retry)(?: in| after)? (\d+(?:\.\d+)?) ?s", re.I)


def _kind_of(type_name: str, message: str) -> str:
    if type_name in _BY_TYPE:
        return _BY_TYPE[type_name]
    for pattern, kind in _BY_TEXT:
        if pattern.search(message):
            return kind
    return "model"


def retry_after_of(message: str) -> float | None:
    """The delay the message names, in seconds (``20`` stays an ``int``,
    ``1.5`` a ``float``); None when it names none."""
    match = _RETRY_AFTER.search(message)
    if not match:
        return None
    number = float(match.group(1))
    return int(number) if number.is_integer() else number


def classify_error(error: Rec) -> Rec:
    """The typed error of a failed reply's ``error`` object (or of a bare
    ``{"message"}``): ``{"kind"}``, plus ``retryAfterS`` for a ``rate_limit``
    whose message names a delay."""
    message = text(error.get("message"))
    kind = _kind_of(text(error.get("type")), message)
    retry = retry_after_of(message) if kind == "rate_limit" else None
    return {"kind": kind} if retry is None else {"kind": kind, "retryAfterS": retry}
