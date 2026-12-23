"""The claims of a published loop round (D-32, D-45).

One claim per published round: the reviewers' winning design's hypothesis,
carrying the evidence ``round_evidence.claim_evidence`` collected. A claim
with no evidence is never made: a round with zero evidence has no claim and
does not publish. The statement is agent-written, so the claim is marked
``untrusted`` (a person reviews it; ADR-050).

Pure: no I/O, no client, no clock. Stdlib only.
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any, Dict, List, Mapping, Sequence

#: Longest statement / refuting outcome kept on a claim (as ``loop_plan.MAX_TEXT``).
MAX_CLAIM_TEXT = 2000


def round_claims(
    *,
    loop_id: str,
    iteration: int,
    winner: Mapping[str, Any],
    evidence: Sequence[Mapping[str, Any]],
) -> List[Dict[str, Any]]:
    """The round's claims: ``[claim]`` or ``[]`` (see the rules).

    Rules (each one pinned by ``r4/tests/test_loop_publication.py``):

    - ``statement`` is ``str(winner.get("hypothesis") or "").strip()``
      cut to ``MAX_CLAIM_TEXT`` characters. A non-Mapping ``winner``, an
      empty statement or an empty ``evidence`` returns ``[]``.
    - Otherwise return exactly one claim, exactly these keys::

          {"id": f"claim-{loop_id}-it{iteration}-1",
           "statement": statement,
           "refuting_outcome": str(winner.get("refuting_outcome") or "")
                               .strip()[:MAX_CLAIM_TEXT],
           "evidence": [deepcopy(dict(item)) for item in evidence],
           "untrusted": True}

    - The evidence items and their nested values are deep-copied, never
      shared with the input; the inputs are never mutated.
    """
    if not isinstance(winner, Mapping) or not evidence:
        return []
    statement = str(winner.get("hypothesis") or "").strip()[:MAX_CLAIM_TEXT]
    if not statement:
        return []
    return [
        {
            "id": f"claim-{loop_id}-it{iteration}-1",
            "statement": statement,
            "refuting_outcome": str(winner.get("refuting_outcome") or "").strip()[:MAX_CLAIM_TEXT],
            "evidence": [deepcopy(dict(item)) for item in evidence],
            "untrusted": True,
        }
    ]


def evidence_linked(claims: Sequence[Mapping[str, Any]]) -> bool:
    """True when at least one claim carries at least one evidence item."""
    return any(isinstance(c, Mapping) and c.get("evidence") for c in claims)


__all__ = ["MAX_CLAIM_TEXT", "evidence_linked", "round_claims"]
