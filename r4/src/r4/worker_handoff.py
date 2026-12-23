"""The handoff a worker ends its answer with (ADR-134).

A fenced ``handoff`` block holding one JSON object. It is the model's claim,
stored as ``claimed.handoff`` of the report and never read as evidence. A
missing or unreadable block is ``None``: nothing is guessed from the prose.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional

STATES = ("done", "partial", "blocked")
LISTS = ("done", "failed", "remaining", "findings", "blockers")
MAX_ITEMS = 20
ITEM_CHARS = 500

_BLOCK_RE = re.compile(r"```handoff[ \t]*\n(.*?)```", re.DOTALL)

INSTRUCTIONS = (
    # No "JSON", "object", "schema" or "structured" here: the agent loop reads
    # them as a wish for such output and then keeps a broken reply as one.
    "After that paragraph, end your answer with this block, filled in, keeping its "
    "double quotes and brackets (empty lists where there is nothing to say):\n\n"
    "```handoff\n"
    '{"state": "done", "done": [], "failed": [], "remaining": [], "findings": [], "blockers": []}\n'
    "```\n\n"
    '`state` is "done" (nothing is left to do), "partial" (work remains) or "blocked" '
    "(it cannot be done as written). `done`: what you finished. `failed`: what you tried "
    "that did not work, and why. `remaining`: the next steps, in order. `findings`: facts "
    "the next agent should not have to look up again, each with file:line. `blockers`: "
    "what somebody else has to decide or fix. One short sentence per entry."
)


def _items(value: Any) -> list[str]:
    rows = value if isinstance(value, list) else [value] if value else []
    texts = [row if isinstance(row, str) else json.dumps(row, ensure_ascii=False) for row in rows]
    # One line each, and no half of a surrogate pair: that cannot be written.
    lines = [" ".join(text.split()).encode("utf-8", "replace").decode("utf-8") for text in texts]
    return [line[:ITEM_CHARS] for line in lines if line][:MAX_ITEMS]


def _read(block: str) -> Optional[dict[str, Any]]:
    try:
        data = json.loads(block)
        if not isinstance(data, dict) or data.get("state") not in STATES:
            return None
        return {"state": data["state"], **{name: _items(data.get(name)) for name in LISTS}}
    except (ValueError, TypeError, RecursionError):
        return None


def split(answer: str) -> tuple[str, Optional[dict[str, Any]]]:
    """``(the answer without its last handoff block, the handoff)``. An
    unreadable block stays in the text, so that nothing said is lost."""
    blocks = list(_BLOCK_RE.finditer(answer))
    handoff = _read(blocks[-1].group(1)) if blocks else None
    if handoff is None:
        return answer, None
    last = blocks[-1]
    return (answer[: last.start()] + answer[last.end() :]).strip(), handoff
