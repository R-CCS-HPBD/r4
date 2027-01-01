"""The evidence a published loop round's claim rests on (D-32, D-45).

A plan-run loop round (``r4.runtime.plan_executor``) publishes when the
reviewers pick one design. Before anything is published, code (never a
model) collects the evidence the pick rests on: the reviewers' scored
judgement of the winning design, linked to the team run that produced it.
A round whose pick links to no such judgement has zero evidence and does
not publish (the loop goes on instead).

Pure: no I/O, no client, no clock. Stdlib only.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from typing import Any, Dict, List, Mapping

#: ``kind`` of one evidence item: a reviewers' score of the winning design.
EVIDENCE_REVIEW_SCORE = "review_score"


def _is_integer(value: Any) -> bool:
    """Whether ``value`` is an integer index, excluding booleans."""
    return isinstance(value, int) and not isinstance(value, bool)


def _finite_float(value: Any) -> float | None:
    """Return a finite numeric score as a float, or ``None`` if unusable."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        score = float(value)
    except (OverflowError, ValueError):
        return None
    return score if math.isfinite(score) else None


def _winning_score(entry: Any, winner_index: int) -> float | None:
    """Return an entry's score when it judges the winning design."""
    if not isinstance(entry, Mapping):
        return None
    index = entry.get("index")
    if not _is_integer(index) or index != winner_index:
        return None
    return _finite_float(entry.get("score"))


def _run_id(doc: Any) -> str:
    """Return the stripped run id, or an empty string for an invalid document."""
    if not isinstance(doc, Mapping):
        return ""
    return str(doc.get("run_id") or "").strip()


def _winner_index(review: Any) -> int | None:
    """Return the verdict's integer winner index, or ``None`` when invalid."""
    if not isinstance(review, Mapping):
        return None
    winner_index = review.get("winner_index")
    if not _is_integer(winner_index):
        return None
    return winner_index


def _ranking_entries(review: Mapping[str, Any]) -> Iterable[Any]:
    """Return the verdict's ranking entries, or no entries when unusable."""
    ranking = review.get("ranking") or []
    return ranking if isinstance(ranking, Iterable) else []


def _evidence_item(
    run_id: str,
    winner_index: int,
    score: float,
    result_path: str,
    content_uri: str,
    job_id: str,
) -> Dict[str, Any]:
    """Build one evidence item without sharing any input container."""
    item = {
        "kind": EVIDENCE_REVIEW_SCORE,
        "ref": f"team_run:{run_id}#review/design-{winner_index}",
        "run_id": run_id,
        "design": winner_index,
        "score": score,
        "result_path": result_path,
    }
    if content_uri:
        item["content_uri"] = content_uri
    if job_id:
        item["job_ids"] = [job_id]
    return item


def _recorded_job_id(doc: Mapping[str, Any]) -> str:
    """Return only the durable UMRS job id recorded in the run document."""
    durable = doc.get("durable")
    if not isinstance(durable, Mapping):
        return ""
    job_id = durable.get("job_id")
    return str(job_id) if job_id else ""


def claim_evidence(
    doc: Mapping[str, Any], review: Mapping[str, Any], *, content_uri: str = ""
) -> List[Dict[str, Any]]:
    """The evidence items of a round's pick; ``[]`` when it has none.

    ``doc`` is the team run's result document (``run_id``, ``result_path``,
    and optionally ``durable.job_id``); ``review`` is the reviewers' verdict
    (a plan ``rank`` result: ``winner_index`` and ``ranking``, a list of
    ``{"index", "score"}``).

    Rules (pinned by the loop evidence tests):

    - ``run_id`` is ``str(doc.get("run_id") or "").strip()``; when it is
      empty, return ``[]`` (a judgement linked to no run is no evidence).
      A non-Mapping ``doc`` or ``review`` returns ``[]``.
    - ``winner_index`` is ``review.get("winner_index")``; it must be an
      ``int`` and not a ``bool``, else return ``[]``.
    - Walk ``review.get("ranking") or []`` in order. Skip an entry that is
      not a Mapping, whose ``index`` is not exactly the winner index (an
      ``int``, not a ``bool``, equal to ``winner_index``), or whose
      ``score`` is not a finite number (``int``/``float``, not ``bool``,
      not NaN or infinite).
    - Each kept entry gives one item with these keys::

          {"kind": EVIDENCE_REVIEW_SCORE,
           "ref": f"team_run:{run_id}#review/design-{winner_index}",
           "run_id": run_id,
           "design": winner_index,
           "score": float(score),
           "result_path": str(doc.get("result_path") or ""),
           **({"content_uri": content_uri} if content_uri else {}),
           **({"job_ids": [durable.job_id]} if the run recorded one else {})}

    ``content_uri`` is the caller-supplied URI of the stored result.
    ``job_ids`` comes only from the run document's ``durable.job_id``; no id
    is derived from the run id or another field. Empty optional values are
    omitted.
    - The inputs are never mutated.
    """
    run_id = _run_id(doc)
    winner_index = _winner_index(review)
    if not run_id or winner_index is None:
        return []

    items: List[Dict[str, Any]] = []
    job_id = _recorded_job_id(doc)
    for entry in _ranking_entries(review):
        score = _winning_score(entry, winner_index)
        if score is None:
            continue
        items.append(
            _evidence_item(
                run_id,
                winner_index,
                score,
                str(doc.get("result_path") or ""),
                content_uri,
                job_id,
            )
        )
    return items


__all__ = ["EVIDENCE_REVIEW_SCORE", "claim_evidence"]
