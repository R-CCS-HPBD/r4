"""The D-45 Publication of a published loop round (D-32).

A plan-run loop round that the reviewers' pick publishes, and whose claim
carries evidence (``round_claims``), yields one DRAFT
``r4_contracts.research.Publication``. Its provenance links back to what
produced it: the team run, every claim, and the pending knowledge proposal
the round staged. Never an invented DOI, author or catalog id.

Pure: no I/O, no client. The only clock read is the timestamps.
"""

from __future__ import annotations

import re
from copy import deepcopy
from datetime import datetime, timezone
from html import unescape
from typing import TYPE_CHECKING, Any, Dict, Mapping, Optional, Sequence

if TYPE_CHECKING:
    from r4_contracts.research import ProvenanceGraph

#: Longest title kept (as ``publish._paper_title``): 80 characters.
MAX_TITLE = 80

#: Keep untrusted values on one line and prevent them from closing links.
_MARKDOWN_ESCAPES = str.maketrans(
    {
        "\\": "\\\\",
        "[": "\\[",
        "]": "\\]",
        "(": "\\(",
        ")": "\\)",
        "<": "\\<",
        ">": "\\>",
    }
)
_REFERENCE_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+._-]*):")
_SAFE_EVIDENCE_SCHEMES = frozenset(
    {"artifact", "catalog", "http", "https", "knowledge_proposal", "team_run"}
)


def _title(goal: str) -> str:
    """The goal as a title, cut to ``MAX_TITLE`` characters with an ellipsis."""
    title = goal.strip()
    if len(title) > MAX_TITLE:
        return title[: MAX_TITLE - 3] + "..."
    return title


def _abstract(loop_id: str, iteration: int, goal: str) -> str:
    """The draft's one-paragraph abstract (an automated draft, human-reviewed)."""
    return (
        f"Research loop {loop_id}, iteration {iteration}: the reviewers picked a design "
        f"for the goal {goal.strip()[:200]!r}. "
        "Automated draft; every claim links to its evidence; a person reviews it."
    )


def _copy_claims(claims: Sequence[Mapping[str, Any]]) -> list[Dict[str, Any]]:
    """A copy of every claim, its evidence list copied too; inputs never mutate."""
    copied: list[Dict[str, Any]] = []
    for claim in claims:
        item = dict(claim)
        item["evidence"] = [dict(e) for e in claim["evidence"]]
        copied.append(deepcopy(item))
    return copied


def _all_evidence_linked(claims: Sequence[Mapping[str, Any]]) -> bool:
    """True when there is a claim and every claim is a Mapping with evidence."""
    if not claims:
        return False
    return all(isinstance(c, Mapping) and c.get("evidence") for c in claims)


def _validate_evidence_entries(claims: Sequence[Mapping[str, Any]]) -> None:
    """Require every evidence entry to provide a usable reference."""
    for claim in claims:
        for entry in claim["evidence"]:
            if not isinstance(entry, Mapping):
                raise ValueError("evidence entry must be a mapping")
            if not str(entry.get("ref") or "").strip():
                raise ValueError("evidence entry must have a non-empty ref")


def _provenance(
    run_id: str,
    claims: Sequence[Mapping[str, Any]],
    finding: Mapping[str, Any],
    catalog_ids: Sequence[str] = (),
) -> ProvenanceGraph:
    """The round's provenance: the team run, each claim, the pending proposal."""
    from r4_contracts.research import PrimitiveKind, ProvenanceGraph, ProvenanceNode

    prov = ProvenanceGraph()
    prov.add(
        ProvenanceNode(
            primitive_id=f"team_run:{run_id}",
            primitive_kind=PrimitiveKind.EXPERIMENT,
            relation="derived_from",
            label="team plan run",
        )
    )
    for claim in claims:
        prov.add(
            ProvenanceNode(
                primitive_id=claim["id"],
                primitive_kind=PrimitiveKind.HYPOTHESIS,
                relation="cites",
                label="claim",
            )
        )
    proposal_id = finding.get("proposal_id")
    if proposal_id:
        prov.add(
            ProvenanceNode(
                primitive_id=f"knowledge_proposal:{proposal_id}",
                primitive_kind=PrimitiveKind.KNOWLEDGE,
                relation="proposed_in",
                label="pending knowledge proposal",
            )
        )
    for catalog_id in catalog_ids:
        prov.add(
            ProvenanceNode(
                primitive_id=catalog_id,
                primitive_kind=PrimitiveKind.CATALOG,
                relation="cataloged_in",
                label="scientific catalog",
            )
        )
    return prov


def build_round_publication(
    *,
    loop_id: str,
    project_id: str,
    iteration: int,
    goal: str,
    run_id: str,
    claims: Sequence[Mapping[str, Any]],
    finding: Mapping[str, Any],
    catalog_ids: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """The Publication record (a plain dict) of one published round.

    Rules (each one pinned by ``r4/tests/test_loop_publication.py``):

    - Refuse (``ValueError`` whose message contains
      ``"no evidence-linked claim"``) when ``claims`` is empty or when any
      claim has an empty ``evidence`` list (or is not a Mapping). Nothing
      is built then.
    - Construct ``r4_contracts.research.Publication`` (import the names
      ``PrimitiveKind``, ``ProvenanceGraph``, ``ProvenanceNode``,
      ``Publication``, ``PublicationStatus`` lazily, inside the functions,
      as ``publish.build_publication`` does) with:

      * ``id = f"pub-{loop_id}-it{iteration}"``
      * ``project_id = project_id``
      * ``title``: ``goal.strip()``; when longer than ``MAX_TITLE``, its
        first 77 characters followed by ``"..."``
      * ``status = PublicationStatus.DRAFT``
      * ``abstract = f"Research loop {loop_id}, iteration {iteration}: the
        reviewers picked a design for the goal {goal.strip()[:200]!r}.
        Automated draft; every claim links to its evidence; a person
        reviews it."`` (one line, single spaces between the sentences)
      * ``authors = []``, ``dataset_ids = []``, ``catalog_ids`` sorted and
        deduplicated from the argument (empty by default), ``doi = None``
      * ``experiment_ids = [f"team_run:{run_id}"]``
      * ``hypothesis_ids = [claim["id"] for claim in claims]``
      * ``created_at`` = ``updated_at`` = one
        ``datetime.now(timezone.utc).isoformat()`` value
      * ``provenance``, nodes in this order:
        1. ``ProvenanceNode(f"team_run:{run_id}", PrimitiveKind.EXPERIMENT,
           "derived_from", "team plan run")``
        2. one per claim: ``ProvenanceNode(claim["id"],
           PrimitiveKind.HYPOTHESIS, "cites", "claim")``
        3. only when ``finding.get("proposal_id")`` is truthy:
           ``ProvenanceNode(f"knowledge_proposal:{finding['proposal_id']}",
           PrimitiveKind.KNOWLEDGE, "proposed_in", "pending knowledge
           proposal")``

    - Return exactly these keys: ``id``, ``project_id``, ``title``,
      ``status`` (the enum's ``.value``, ``"draft"``), ``abstract``,
      ``authors``, ``experiment_ids``, ``dataset_ids``, ``hypothesis_ids``,
      ``catalog_ids``, ``content_uri`` (``""``), ``provenance``
      (``pub.provenance.to_dict()``), ``doi``, ``created_at``,
      ``updated_at``, plus ``claims`` (a list of ``dict(claim)`` copies,
      with each claim's ``evidence`` list copied as
      ``[dict(e) for e in claim["evidence"]]``), ``loop_id``,
      ``iteration`` and ``untrusted`` (``True``: the claims are
      agent-written).
    - The inputs are never mutated.
    """
    from r4_contracts.research import Publication, PublicationStatus

    if not _all_evidence_linked(claims):
        raise ValueError("no evidence-linked claim: a round publishes only claims with evidence")

    _validate_evidence_entries(claims)
    catalog_ids = sorted(set(catalog_ids or []))
    prov = _provenance(run_id, claims, finding, catalog_ids=catalog_ids)
    stamp = datetime.now(timezone.utc).isoformat()
    pub = Publication(
        id=f"pub-{loop_id}-it{iteration}",
        project_id=project_id,
        title=_title(goal),
        status=PublicationStatus.DRAFT,
        abstract=_abstract(loop_id, iteration, goal),
        authors=[],
        dataset_ids=[],
        catalog_ids=catalog_ids,
        doi=None,
        experiment_ids=[f"team_run:{run_id}"],
        hypothesis_ids=[claim["id"] for claim in claims],
        provenance=prov,
        created_at=stamp,
        updated_at=stamp,
    )
    return {
        "id": pub.id,
        "project_id": pub.project_id,
        "title": pub.title,
        "status": pub.status.value,
        "abstract": pub.abstract,
        "authors": pub.authors,
        "experiment_ids": pub.experiment_ids,
        "dataset_ids": pub.dataset_ids,
        "hypothesis_ids": pub.hypothesis_ids,
        "catalog_ids": pub.catalog_ids,
        "content_uri": "",
        "provenance": pub.provenance.to_dict(),
        "doi": pub.doi,
        "created_at": pub.created_at,
        "updated_at": pub.updated_at,
        "claims": _copy_claims(claims),
        "loop_id": loop_id,
        "iteration": iteration,
        "untrusted": True,
    }


def _markdown_literal(value: Any, *, statement: bool = False) -> str:
    """Render an untrusted value as one-line, link-safe Markdown text."""
    text = str(value).replace("\r\n", " ").replace("\r", " ").replace("\n", " ")
    escaped = text.translate(_MARKDOWN_ESCAPES)
    if statement:
        return escaped.replace("#", "\\#")
    return escaped


def _markdown_evidence_reference(value: Any) -> str:
    """Link known evidence schemes; render every other URI scheme as text."""
    reference = _markdown_literal(value)
    scheme_value = re.sub(r"[\x00-\x1f\x7f]", "", unescape(str(value)))
    match = _REFERENCE_SCHEME.match(scheme_value.lstrip())
    if match is not None and match.group(1).lower() not in _SAFE_EVIDENCE_SCHEMES:
        return reference
    return f"[{reference}]({reference})"


def _claim_markdown(claim: Mapping[str, Any], number: int) -> list[str]:
    """Render one claim and its evidence without adding research metadata."""
    lines = [
        f"### Claim {number}",
        "",
        _markdown_literal(claim["statement"], statement=True),
        "",
        "#### Evidence",
        "",
    ]
    for evidence in claim["evidence"]:
        reference = _markdown_evidence_reference(evidence["ref"])
        lines.append(f"- {reference} — score: {evidence['score']}")
    lines.append("")
    return lines


def render_round_publication_markdown(publication: Mapping[str, Any]) -> str:
    """Return a deterministic Markdown body for a round publication draft.

    The renderer uses only fields already present in ``publication``. In
    particular, provenance links come exclusively from its recorded nodes.
    """
    title = _markdown_literal(publication["title"])
    title = title.replace("*", "\\*").replace("_", "\\_")
    lines = [
        f"# {title}",
        "",
        "## Abstract",
        "",
        _markdown_literal(publication["abstract"], statement=True),
        "",
        "## Claims",
        "",
    ]
    for number, claim in enumerate(publication["claims"], start=1):
        lines.extend(_claim_markdown(claim, number))
    lines.extend(["## Provenance", ""])
    for node in publication["provenance"]["nodes"]:
        label = _markdown_literal(node["label"])
        primitive_id = _markdown_literal(node["primitive_id"])
        relation = _markdown_literal(node["relation"])
        lines.append(f"- [{label}]({primitive_id}) — {relation}")
    return "\n".join(lines) + "\n"


__all__ = ["MAX_TITLE", "build_round_publication", "render_round_publication_markdown"]
