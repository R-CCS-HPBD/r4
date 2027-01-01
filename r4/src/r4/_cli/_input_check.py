"""Wait while UMRS checks the selected files, then start the run once.

A selected file without a checksum is refused with
``selection.input_verifying``: the server queued the check and started
nothing, so the same request may be sent again. No other failure is tried
again: it may have started a run.
"""

from __future__ import annotations

import json
import sys
import time
from typing import Any, Callable

from ..errors import R4Error

VERIFYING = "selection.input_verifying"
#: How long one command waits for the check, in all.
MAX_WAIT_SECONDS = 600
_ASK_AGAIN_SECONDS = 30


def _say(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def _details(exc: R4Error) -> dict[str, Any]:
    """The refusal's ``details`` (the answer's body); {} when unreadable."""
    try:
        body = json.loads(exc.details.get("response_body") or "")
    except (TypeError, ValueError):
        return {}
    details = body.get("details") if isinstance(body, dict) else None
    return details if isinstance(details, dict) else {}


def _count(details: dict[str, Any], key: str) -> int:
    value = details.get(key)
    return value if isinstance(value, int) and value > 0 else 0


def _announce(details: dict[str, Any], first: bool) -> None:
    files = _count(details, "unverified")
    what = f"{files} selected file(s)" if files else "the selected files"
    if not first:
        _say(f"Still checking {what}; no run was started yet.")
        return
    _say(
        f"The platform is checking {what} that have no checksum yet; no run was started. "
        f"r4 starts the run when the check is done and waits up to "
        f"{MAX_WAIT_SECONDS // 60} minutes. Ctrl-C stops waiting; the check goes on."
    )


def _pause(seconds: float) -> None:
    try:
        time.sleep(seconds)
    except KeyboardInterrupt:
        _say("\nStopped waiting. No run was started; run the same command again later.")
        raise


def start_when_checked(start: Callable[[], Any]) -> Any:
    """``start()``'s result; while the server checks the selected files, ask
    again until :data:`MAX_WAIT_SECONDS` have passed."""
    deadline = None
    while True:
        try:
            return start()
        except R4Error as exc:
            if exc.details.get("code") != VERIFYING:
                raise
            now = time.monotonic()
            details = _details(exc)
            if deadline is not None and now >= deadline:
                _say("The check is not done yet. Run the same command again later.")
                raise
        _announce(details, first=deadline is None)
        deadline = deadline or now + MAX_WAIT_SECONDS
        _pause(min(_count(details, "retry_after_seconds") or _ASK_AGAIN_SECONDS, deadline - now))
