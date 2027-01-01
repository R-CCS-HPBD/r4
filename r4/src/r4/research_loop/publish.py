"""Publication output generator for research loop results.

Phase 3: generates research reports, paper drafts, and JSON exports
from ResearchLoopState.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any

from .round_claims import evidence_linked, round_claims
from .round_evidence import claim_evidence
from .round_publication import build_round_publication
from .state import EvidenceRecord, HypothesisRecord, ResearchLoopState

_SOURCE_ARTIFACT_MARKDOWN_ESCAPES = str.maketrans(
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


def _render_evidence_pool(state) -> list[str]:
    """Evidence section lines (D-45: every claim carries its artifact link)."""
    lines: list[str] = []
    for evid, ev in state.evidence_pool.items():
        direction = "✅ Supports" if ev.supports else "❌ Contradicts"
        safe_evid = _escape_markdown_table_cell(evid)
        if ev.hypothesis_id is None:
            heading = "Unlinked evidence"
        else:
            safe_hypothesis_id = _escape_markdown_table_cell(ev.hypothesis_id)
            heading = f"{direction} hypothesis {safe_hypothesis_id}"
        safe_experiment_id = _escape_markdown_table_cell(ev.experiment_id)
        lines.append(f"### {safe_evid}: {heading}")
        lines.append(f"- **Strength:** {ev.strength:.2f}")
        lines.append(f"- **Experiment:** {safe_experiment_id}")
        if ev.source_artifact:
            lines.append(f"- **Source:** {_escape_source_artifact(ev.source_artifact)}")
        lines.append(f"- **Summary:** {_escape_markdown_table_cell(ev.summary)}")
        lines.extend(_render_evidence_statistics(ev))
        lines.append("")
    return lines


def _render_evidence_statistics(ev: Any) -> list[str]:
    """Render recorded statistical evidence without inferring missing values."""
    lines: list[str] = []
    if ev.p_value is not None:
        lines.append(f"- **p-value:** {ev.p_value}")
    if ev.effect_size is not None:
        lines.append(f"- **Effect size:** {ev.effect_size}")
    if ev.sample_size is not None:
        lines.append(f"- **Sample size:** {ev.sample_size}")
    if ev.statistical_test:
        lines.append(f"- **Test:** {_escape_markdown_table_cell(ev.statistical_test)}")
    return lines


def _escape_markdown_table_cell(value: str) -> str:
    """Escape pipes and newlines for inline Markdown and table cells."""
    return (
        value.replace("|", "\\|")
        .replace("\r\n", "<br>")
        .replace("\r", "<br>")
        .replace("\n", "<br>")
    )


def _escape_source_artifact(value: str) -> str:
    """Render an untrusted artifact identifier as literal inline Markdown."""
    return _escape_markdown_table_cell(value.translate(_SOURCE_ARTIFACT_MARKDOWN_ESCAPES))


def _render_evidence_table(state, evidence_items: list[str]) -> list[str]:
    """Claim → evidence table with the Source column (D-45)."""
    lines = [
        "| Evidence | Direction | Strength | Source | Summary |",
        "|----------|-----------|----------|--------|---------|",
    ]
    for evid in evidence_items:
        ev = state.evidence_pool[evid]
        direction = "Supports" if ev.supports else "Contradicts"
        source = _escape_source_artifact(ev.source_artifact or "—")
        summary = _escape_markdown_table_cell(ev.summary[:60])
        lines.append(
            f"| {_escape_markdown_table_cell(evid)} | {direction} | "
            f"{ev.strength:.2f} | {source} | {summary} |"
        )
    lines.append("")
    for evid in evidence_items:
        ev = state.evidence_pool[evid]
        statistics = _render_evidence_statistics(ev)
        if statistics:
            lines.append(f"**Evidence {_escape_markdown_table_cell(evid)} statistics:**")
            lines.extend(statistics)
            lines.append("")
    return lines


def _report_header(state) -> list[str]:
    safe_objective = _escape_markdown_table_cell(state.objective)
    safe_domain = _escape_markdown_table_cell(state.domain or "General science")
    return [
        f"# Research Report: {safe_objective}",
        "",
        f"**Loop ID:** {_escape_markdown_table_cell(state.loop_id)}",
        f"**Domain:** {safe_domain}",
        f"**Generated:** {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}",
        f"**Status:** {state.phase.value.upper()}",
        "",
        "---",
        "",
        "## Summary",
        "",
        f"Research objective: *{safe_objective}*",
        "",
        f"The research loop completed **{state.iteration_number} iterations** "
        f"with **{state.budget.experiments_run} experiments**.",
        "",
    ]


def _report_hypotheses(state) -> list[str]:
    lines = ["## Hypotheses Tested", ""]
    for hid, h in state.hypotheses.items():
        active = " **(active)**" if hid == state.current_hypothesis_id else ""
        safe_id = _escape_markdown_table_cell(hid)
        safe_statement = _escape_markdown_table_cell(h.statement)
        lines.append(f"### {safe_id}: {safe_statement}{active}")
        lines.append(f"- **Status:** {h.status.value.upper()}")
        lines.append(f"- **Confidence:** {h.confidence:.2f}")
        lines.append(f"- **Supporting evidence:** {len(h.evidence_for)} items")
        lines.append(f"- **Contradicting evidence:** {len(h.evidence_against)} items")
        if h.parent_hypothesis_id:
            safe_parent_id = _escape_markdown_table_cell(h.parent_hypothesis_id)
            lines.append(f"- **Parent hypothesis:** {safe_parent_id}")
        lines.append("")
    return lines


def _report_experiments(state) -> list[str]:
    lines = ["## Experiments", ""]
    for eid, e in state.experiments.items():
        safe_eid = _escape_markdown_table_cell(eid)
        safe_name = _escape_markdown_table_cell(e.name)
        lines.append(f"### {safe_eid}: {safe_name}")
        lines.append(f"- **Status:** {e.status.value}")
        safe_hypothesis_id = _escape_markdown_table_cell(e.hypothesis_id)
        lines.append(f"- **Hypothesis:** {safe_hypothesis_id}")
        if e.pipeline_ref:
            safe_pipeline_ref = _escape_markdown_table_cell(e.pipeline_ref)
            lines.append(f"- **Pipeline:** {safe_pipeline_ref}")
        if e.results:
            summary = e.results.get("summary", "No summary available")
            safe_summary = _escape_markdown_table_cell(str(summary))
            lines.append(f"- **Results:** {safe_summary}")
            for key, value in e.results.items():
                if key == "summary":
                    continue
                safe_key = _escape_markdown_table_cell(str(key))
                safe_value = _escape_markdown_table_cell(str(value))
                lines.append(f"- **{safe_key}:** {safe_value}")
        if e.error_message:
            safe_error = _escape_markdown_table_cell(e.error_message)
            lines.append(f"- **Error:** {safe_error}")
        lines.append("")
    return lines


def _report_conclusion(hyp) -> list[str]:
    lines = [
        "## Conclusion",
        "",
        f"**Hypothesis:** {_escape_markdown_table_cell(hyp.statement)}",
        f"**Verdict:** {hyp.status.value.upper()}",
        f"**Final confidence:** {hyp.confidence:.2f}",
        "",
    ]
    if hyp.status.value == "supported":
        lines.append(
            "The evidence supports this hypothesis. "
            "The recorded evidence summaries above provide the basis for this status."
        )
    elif hyp.status.value == "refuted":
        lines.append(
            "The evidence refutes this hypothesis. Alternative hypotheses should be explored."
        )
    else:
        lines.append(
            "The evidence is inconclusive. "
            "Additional experiments with larger sample sizes or refined methodology are needed."
        )
    lines.append("")
    return lines


def _report_budget_and_log(state) -> list[str]:
    lines = [
        "## Resource Usage",
        "",
        f"- **Iterations used:** {state.iteration_number}/{state.budget.max_iterations}",
        f"- **Experiments run:** {state.budget.experiments_run}",
        f"- **Tokens consumed (est.):** {state.budget.tokens_consumed:,}",
        f"- **Budget remaining:** {state.budget.budget_remaining_pct:.0f}%",
        "",
    ]
    if state.decisions:
        lines.append("## Iteration Log")
        lines.append("")
        for d in state.decisions[-10:]:
            safe_iteration = _escape_markdown_table_cell(
                str(d["iteration"]).replace("[", "\\[").replace("]", "\\]")
            )
            safe_decision = _escape_markdown_table_cell(
                str(d["decision"]).replace("[", "\\[").replace("]", "\\]")
            )
            safe_confidence = _escape_markdown_table_cell(
                str(d.get("confidence", "N/A")).replace("[", "\\[").replace("]", "\\]")
            )
            lines.append(
                f"- **Iter {safe_iteration}:** {safe_decision} (confidence={safe_confidence})"
            )
        lines.append("")
    return lines


def generate_report(state) -> str:
    """Generate a human-readable research report from loop state.

    Args:
        state: ResearchLoopState instance.

    Returns:
        Markdown-formatted research report.
    """
    hyp = state.current_hypothesis

    lines = _report_header(state)
    if state.hypotheses:
        lines.extend(_report_hypotheses(state))
    if state.experiments:
        lines.extend(_report_experiments(state))
    if state.evidence_pool:
        lines.append("## Evidence")
        lines.append("")
        lines.extend(_render_evidence_pool(state))
    if hyp and state.phase.value == "completed":
        lines.extend(_report_conclusion(hyp))
    lines.extend(_report_budget_and_log(state))

    lines.append("---")
    lines.append(
        "*Report generated by R4 Research Loop. State file: "
        f"{_escape_markdown_table_cell(str(state._state_path()))}*"
    )

    return "\n".join(lines)


def generate_paper_draft(state) -> str:
    """Generate a draft academic paper from loop state.

    Args:
        state: ResearchLoopState instance.

    Returns:
        Markdown-formatted paper draft with sections for Abstract,
        Introduction, Methods, Results, Discussion, and References.
    """
    hyp = state.current_hypothesis

    lines = _paper_abstract(state, hyp)
    lines.extend(_paper_intro_and_methods(state))
    has_unlinked_evidence = any(ev.hypothesis_id is None for ev in state.evidence_pool.values())
    if state.hypotheses or has_unlinked_evidence:
        lines.extend(_paper_results(state))
    lines.extend(_paper_discussion_and_tail(state, hyp))

    return "\n".join(lines)


def _paper_abstract(state, hyp) -> list[str]:
    lines = [
        f"# {_paper_title(state)}",
        "",
        "## Abstract",
        "",
        f"This study investigated: {_escape_markdown_table_cell(state.objective)}. ",
        "",
    ]
    if hyp:
        evidence_count = len(hyp.evidence_for) + len(hyp.evidence_against)
        lines.append(
            "The primary hypothesis — "
            f"*{_escape_markdown_table_cell(hyp.statement)}* — was "
            f"**{hyp.status.value.upper()}** with a confidence of "
            f"{hyp.confidence:.2f} based on {evidence_count} "
            "pieces of evidence collected across "
            f"{state.budget.experiments_run} experiments over "
            f"{state.iteration_number} iterations."
        )
        lines.append("")
    lines.append(
        f"*Keywords:* {_escape_markdown_table_cell(state.domain)}, automated research, "
        f"hypothesis-driven science, {state.phase.value}"
    )
    lines.append("")
    return lines


def _paper_intro_and_methods(state) -> list[str]:
    lines = [
        "## 1. Introduction",
        "",
        f"Research question: *{_escape_markdown_table_cell(state.objective)}*",
        "",
        "This research was conducted using an automated hypothesis-driven "
        "scientific workflow (R4 Research Loop). The loop iteratively "
        "formulated hypotheses, designed experiments, executed them via "
        "UMRS pipelines, analyzed results, and revised hypotheses based "
        "on evidence.",
        "",
        "## 2. Methods",
        "",
        "### 2.1 Research Loop Configuration",
        "",
        f"- Maximum iterations: {state.budget.max_iterations}",
        f"- Domain: {_escape_markdown_table_cell(state.domain)}",
        "- Agent roles: RL, DA, ED, PR",
        "",
    ]
    if state.experiments:
        lines.append("### 2.2 Experiments")
        lines.append("")
        for eid, e in state.experiments.items():
            lines.append(f"#### {_escape_markdown_table_cell(e.name)}")
            lines.append(f"- Status: {e.status.value}")
            lines.append(f"- Pipeline: {_escape_markdown_table_cell(e.pipeline_ref or 'local')}")
            if e.protocol:
                steps = e.protocol.get("steps", [])
                if steps:
                    lines.append(f"- Steps: {len(steps)}")
            lines.append("")
    return lines


def _paper_results(state) -> list[str]:
    lines = ["## 3. Results", ""]
    for hid, h in state.hypotheses.items():
        lines.append(
            f"### 3.{list(state.hypotheses.keys()).index(hid) + 1} "
            f"{_escape_markdown_table_cell(h.statement)}"
        )
        lines.append("")
        lines.append(f"**Status:** {h.status.value.upper()}")
        lines.append(f"**Confidence:** {h.confidence:.2f}")
        lines.append(f"**Score:** {h.net_evidence_score(state.evidence_pool):.2f}")
        lines.append("")

        evidence_items = [
            evid for evid, ev in state.evidence_pool.items() if ev.hypothesis_id == hid
        ]
        if evidence_items:
            lines.extend(_render_evidence_table(state, evidence_items))
    unlinked_items = [evid for evid, ev in state.evidence_pool.items() if ev.hypothesis_id is None]
    if unlinked_items:
        lines.append(f"### 3.{len(state.hypotheses) + 1} Unlinked Evidence")
        lines.append("")
        lines.extend(_render_evidence_table(state, unlinked_items))
    return lines


def _paper_discussion(hyp, state) -> list[str]:
    if hyp.status.value == "supported":
        text = (
            "The evidence supports the hypothesis that "
            f"{_escape_markdown_table_cell(hyp.statement[:120])}. "
            f"Confidence reached {hyp.confidence:.2f} after "
            f"{state.iteration_number} iterations."
        )
    elif hyp.status.value == "refuted":
        text = "The evidence refutes the hypothesis. Alternative explanations should be explored."
    else:
        text = (
            "Results are inconclusive. Further investigation with refined methodology is warranted."
        )
    return [text, ""]


def _paper_discussion_and_tail(state, hyp) -> list[str]:
    lines = ["## 4. Discussion", ""]
    if hyp:
        lines.extend(_paper_discussion(hyp, state))

    lines.append("### 4.1 Limitations")
    lines.append("")
    lines.append("- Automated research loop — results require human review before publication.")
    lines.append(f"- Limited to {state.budget.max_iterations} iterations.")
    if state.budget.tokens_consumed > 0:
        lines.append(f"- Token budget: {state.budget.tokens_consumed:,} consumed.")
    lines.append("")

    refuted = [h for h in state.hypotheses.values() if h.status.value == "refuted"]
    if hyp and hyp.status.value == "supported":
        conclusion_verdict = "provided supporting evidence"
    elif refuted:
        conclusion_verdict = (
            "refuted the hypothesis" if len(refuted) == 1 else "refuted the hypotheses"
        )
    else:
        conclusion_verdict = "yielded inconclusive results"
    lines.append("## 5. Conclusion")
    lines.append("")
    lines.append(
        "This automated research investigation of "
        f"*{_escape_markdown_table_cell(state.objective)}* "
        f"{conclusion_verdict} "
        f"after {state.iteration_number} iterations and "
        f"{state.budget.experiments_run} experiments."
    )
    lines.append("")
    lines.append(
        "Future work should: (1) validate results with independent experiments, "
        "(2) explore alternative hypotheses from the branch space, and "
        "(3) refine experimental methodology based on limitations identified."
    )
    lines.append("")

    lines.append("## References")
    lines.append("")
    lines.extend(_paper_references(state, state.hypotheses.values(), include_unlinked=True))
    lines.append("*Generated by R4 Research Loop. This is an automated draft.*")
    lines.append(f"*State: {_escape_markdown_table_cell(str(state._state_path()))}*")
    lines.append("")
    return lines


def _paper_references(
    state: ResearchLoopState,
    hypotheses: Iterable[HypothesisRecord],
    include_unlinked: bool = False,
) -> list[str]:
    """Render cited evidence in Results order, optionally including unlinked pool rows."""
    emitted: set[str] = set()
    lines = _paper_owned_references(state, hypotheses, emitted)
    if include_unlinked:
        lines.extend(_paper_unlinked_references(state, emitted))
    if lines:
        lines.append("")
    return lines


def _paper_owned_references(
    state: ResearchLoopState,
    hypotheses: Iterable[HypothesisRecord],
    emitted: set[str],
) -> list[str]:
    lines: list[str] = []
    for hyp in hypotheses:
        for evidence_id in _paper_reference_ids(state, hyp):
            evidence = state.evidence_pool.get(evidence_id)
            if evidence is None or evidence.hypothesis_id != hyp.id:
                continue
            if evidence_id in emitted:
                continue
            emitted.add(evidence_id)
            lines.append(_paper_reference_entry(evidence_id, evidence))
    return lines


def _paper_unlinked_references(state: ResearchLoopState, emitted: set[str]) -> list[str]:
    lines: list[str] = []
    for evidence_id, evidence in state.evidence_pool.items():
        if evidence.hypothesis_id is not None or evidence_id in emitted:
            continue
        emitted.add(evidence_id)
        lines.append(_paper_reference_entry(evidence_id, evidence))
    return lines


def _paper_reference_entry(evidence_id: str, evidence: EvidenceRecord) -> str:
    safe_id = _escape_markdown_table_cell(evidence_id)
    safe_experiment_id = _escape_markdown_table_cell(evidence.experiment_id)
    entry = f"- {safe_id}. Experiment {safe_experiment_id}."
    if evidence.source_artifact:
        safe_artifact = _escape_source_artifact(evidence.source_artifact)
        entry += f" Source artifact: {safe_artifact}."
    return entry


def _paper_reference_ids(state: ResearchLoopState, hyp: HypothesisRecord) -> list[str]:
    """Include pool-backed citations omitted from the hypothesis's ID lists."""
    supporting = list(hyp.evidence_for)
    contradicting = list(hyp.evidence_against)
    listed = set(supporting) | set(contradicting)
    for evidence_id, evidence in state.evidence_pool.items():
        if evidence_id in listed:
            continue
        if evidence.hypothesis_id != hyp.id:
            continue
        if evidence.supports:
            supporting.append(evidence_id)
        else:
            contradicting.append(evidence_id)
    return list(dict.fromkeys((*supporting, *contradicting)))


def _paper_title(state) -> str:
    """Generate a paper title from the objective."""
    objective = state.objective.strip()
    if len(objective) > 80:
        objective = objective[:77] + "..."
    return _escape_markdown_table_cell(objective)


def _copy_publication_claims(
    record: dict[str, Any], claims: Sequence[Mapping[str, Any]] | None
) -> dict[str, Any]:
    """Copy typed claims and their evidence without sharing mutable dictionaries."""
    if claims is None:
        return record
    copied: list[dict[str, Any]] = []
    for claim in claims:
        if not isinstance(claim, Mapping):
            raise ValueError("publication claims must be JSON objects")
        evidence = claim.get("evidence")
        if not isinstance(evidence, Sequence) or isinstance(evidence, (str, bytes)) or not evidence:
            raise ValueError("publication claims must carry evidence")
        item = dict(claim)
        item["evidence"] = [dict(entry) for entry in evidence]
        copied.append(deepcopy(item))
    record["claims"] = copied
    return record


def build_publication(
    state,
    authors: list[str] | None = None,
    catalog_ids: list[str] | None = None,
    content_uri: str = "",
    claims: Sequence[Mapping[str, Any]] | None = None,
) -> dict:
    """Construct the D-45 Publication record for a loop draft (provenance attached).

    The record links back to what produced it: every experiment and every
    hypothesis from the loop state becomes a provenance node
    (``derived_from`` / ``cites``), so a draft's claims resolve to job ids
    and experiments (never to prose only). ``r4_contracts.research.Publication``
    is finally constructed — never an invented DOI or author list.

    ``catalog_ids`` (D-45 join): the scientific catalogs whose versions
    pinned this draft — resolved via the inverse pin index
    (``r4 catalog pinned-by``). Each becomes a CATALOG provenance node;
    an empty list stays empty, none fabricated.

    Optional typed ``claims`` follow the additive dictionary convention of
    ``build_round_publication``. Every supplied claim must carry evidence;
    claim and evidence dictionaries are copied so the input is never mutated.
    """
    from r4_contracts.research import (
        PrimitiveKind,
        ProvenanceGraph,
        ProvenanceNode,
        Publication,
        PublicationStatus,
    )

    prov = ProvenanceGraph()
    for eid in sorted(state.experiments.keys()):
        prov.add(
            ProvenanceNode(
                primitive_id=eid,
                primitive_kind=PrimitiveKind.EXPERIMENT,
                relation="derived_from",
                label="loop experiment",
            )
        )
    for hid in sorted(state.hypotheses.keys()):
        prov.add(
            ProvenanceNode(
                primitive_id=hid,
                primitive_kind=PrimitiveKind.HYPOTHESIS,
                relation="cites",
                label="claim",
            )
        )
    for cid in sorted(set(catalog_ids or [])):
        prov.add(
            ProvenanceNode(
                primitive_id=cid,
                primitive_kind=PrimitiveKind.CATALOG,
                relation="cataloged_in",
                label="scientific catalog",
            )
        )

    abstract = (
        f"This study investigated: {state.objective}. "
        f"Automated draft after {state.iteration_number} iterations "
        f"and {state.budget.experiments_run} experiments."
    )
    hypothesis = state.current_hypothesis
    if hypothesis is not None:
        abstract += (
            f" The primary hypothesis — {hypothesis.statement} — was "
            f"{hypothesis.status.value.upper()}."
        )

    pub = Publication(
        id=f"pub-{state.loop_id}",
        project_id=str(getattr(state, "project_id", "") or state.loop_id),
        title=_paper_title(state),
        status=PublicationStatus.DRAFT,
        abstract=abstract,
        authors=list(authors or []),
        experiment_ids=sorted(state.experiments.keys()),
        hypothesis_ids=sorted(state.hypotheses.keys()),
        catalog_ids=sorted(set(catalog_ids or [])),
        provenance=prov,
        created_at=datetime.now(timezone.utc).isoformat(),
        updated_at=datetime.now(timezone.utc).isoformat(),
    )
    record = {
        "id": pub.id,
        "project_id": pub.project_id,
        "loop_id": state.loop_id,
        "iteration": state.iteration_number,
        "untrusted": True,
        "title": pub.title,
        "status": pub.status.value,
        "abstract": pub.abstract,
        "authors": pub.authors,
        "experiment_ids": pub.experiment_ids,
        "dataset_ids": pub.dataset_ids,
        "hypothesis_ids": pub.hypothesis_ids,
        "catalog_ids": pub.catalog_ids,
        "content_uri": content_uri,
        "provenance": pub.provenance.to_dict(),
        "doi": pub.doi,
        "created_at": pub.created_at,
        "updated_at": pub.updated_at,
    }
    return _copy_publication_claims(record, claims)


def store_publication_body(client, pub: dict, body_md: str, *, owner_id: str) -> dict:
    """Store the draft body as a project-scoped S3 object (D-45 tail).

    Upload goes through POST /gw/files/upload; the stored object is
    registered as a registry artifact (type ``result``, metadata carrying
    the publication id) so the draft's claims resolve through a citable
    artifact, and ``content_uri`` lands on the record. Never fabricates:
    a receipt without a uri raises; registration failure or a missing
    artifact id raises; the input record is never mutated in place.
    """
    receipt = client.upload_file_bytes(
        f"publication-{pub['id']}.md",
        body_md.encode("utf-8"),
        content_type="text/markdown",
        purpose="publications",
    )
    uri = receipt.get("uri", "")
    if not uri:
        raise ValueError(
            f"upload receipt carries no uri for {pub['id']!r} — refusing to fabricate content_uri"
        )
    artifact = client.artifacts.register(
        "result",
        f"publication draft {pub['id']}",
        owner_id,
        uri,
        project_id=pub.get("project_id") or None,
        metadata={
            "publication_id": pub["id"],
            "kind": "draft",
            **({"loop_id": pub["loop_id"]} if "loop_id" in pub else {}),
        },
    )
    artifact_id = artifact.get("id") or artifact.get("artifact_id")
    if not artifact_id:
        raise ValueError(
            f"artifact registration for publication {pub['id']} is missing artifact id"
        )
    stored = deepcopy(pub)
    stored["content_uri"] = uri
    stored["artifact_id"] = artifact_id
    return stored


def store_publication_record(client: Any, pub: dict[str, Any], *, owner_id: str) -> dict[str, str]:
    """Upload and register the typed Publication JSON beside its draft.

    The record is serialized only after the Markdown receipt has been added to
    ``pub``, so its ``content_uri`` and ``artifact_id`` identify that draft.
    Registration keeps the same publication id while distinguishing this
    independently retrievable JSON artifact from the Markdown draft.  Return
    the record artifact's registered id and storage URI from that response.
    """
    record_json = json.dumps(pub, indent=2, default=str) + "\n"
    receipt = client.upload_file_bytes(
        f"publication-{pub['id']}.json",
        record_json.encode("utf-8"),
        content_type="application/json",
        purpose="publications",
    )
    uri = receipt.get("uri")
    if not uri:
        raise ValueError(
            f"upload receipt carries no uri for publication record {pub['id']!r} — "
            "refusing to fabricate content_uri"
        )
    artifact = client.artifacts.register(
        "result",
        f"publication record {pub['id']}",
        owner_id,
        uri,
        project_id=pub.get("project_id") or None,
        metadata={
            "publication_id": pub["id"],
            "kind": "record",
            **({"loop_id": pub["loop_id"]} if "loop_id" in pub else {}),
            "title": pub["title"],
            "content_uri": pub["content_uri"],
            "claims": len(pub.get("claims", [])),
            "evidence": sum(len(claim.get("evidence", [])) for claim in pub.get("claims", [])),
        },
    )
    artifact_id = artifact.get("id") or artifact.get("artifact_id")
    if not artifact_id:
        raise ValueError(
            f"artifact registration for publication record {pub['id']} is missing artifact id"
        )
    content_uri = artifact.get("content_uri") or artifact.get("uri")
    if not content_uri:
        raise ValueError(
            f"artifact registration for publication record {pub['id']} is missing content uri"
        )
    return {"artifact_id": artifact_id, "content_uri": content_uri}


# ── D-32: a published loop round's Publication (plan-run loops) ─────────────
#
# The plan-run loop (``r4.runtime.plan_executor``) publishes a round the
# reviewers picked only when the pick rests on evidence: the claim, its
# evidence and the Publication are built by the three pure modules below;
# this module is their one entry (D-45: one place builds Publications).

#: The loop's reason when a pick links to no evidence: the round does not
#: publish, nothing is proposed, and the loop goes on.
NO_EVIDENCE_REASON = (
    "no_evidence: the reviewers' pick links to no scored judgement of a recorded run; "
    "nothing published"
)


def publishable_claims(
    *,
    loop_id: str,
    iteration: int,
    doc: dict[str, Any],
    review: dict[str, Any],
    winner: dict[str, Any],
) -> list[dict[str, Any]]:
    """The round's evidence-linked claims; ``[]`` means it does not publish."""
    evidence = claim_evidence(doc, review)
    claims = round_claims(loop_id=loop_id, iteration=iteration, winner=winner, evidence=evidence)
    return claims if evidence_linked(claims) else []


__all__ = [
    "NO_EVIDENCE_REASON",
    "build_publication",
    "build_round_publication",
    "generate_paper_draft",
    "generate_report",
    "publishable_claims",
    "store_publication_body",
    "store_publication_record",
]
