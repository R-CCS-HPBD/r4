"""D-45 pins: generated output carries the claim → evidence → artifact map."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import pytest

from r4.research_loop.publish import generate_paper_draft, generate_report
from r4.research_loop.state import (
    EvidenceRecord,
    HypothesisStatus,
    LoopPhase,
    ResearchLoopState,
)


def _state(with_source: bool = True, sample_size: int | None = None) -> ResearchLoopState:
    state = ResearchLoopState(
        loop_id="d45", objective="Confirm the defect class", domain="materials"
    )
    state.add_hypothesis("Vacancy clusters drive the new defect class")
    hyp = next(iter(state.hypotheses.values()))
    ev = EvidenceRecord(
        id="ev-1",
        experiment_id="exp-1",
        hypothesis_id=hyp.id,
        supports=True,
        strength=0.8,
        summary="seg-recall rose 12 p.p.",
        source_artifact="a2l-art-77" if with_source else None,
        sample_size=sample_size,
    )
    state.evidence_pool[ev.id] = ev
    return state


def test_report_does_not_claim_statistical_significance_without_statistics() -> None:
    state = _state()
    hypothesis = next(iter(state.hypotheses.values()))
    hypothesis.status = HypothesisStatus.SUPPORTED
    state.phase = LoopPhase.COMPLETED

    report = generate_report(state)

    assert "statistically significant" not in report.lower()
    assert "statistical significance" not in report.lower()
    assert "**Verdict:** SUPPORTED" in report
    assert "The evidence supports this hypothesis." in report
    assert "seg-recall rose 12 p.p." in report


def test_report_escapes_loop_id() -> None:
    state = ResearchLoopState(
        loop_id="d45\n# Injected | heading",
        objective="Confirm the defect class",
        domain="materials",
    )

    report = generate_report(state)

    assert "**Loop ID:** d45<br># Injected \\| heading\n" in report
    assert "\n# Injected | heading\n" not in report

    ordinary = ResearchLoopState(loop_id="d45")
    assert "**Loop ID:** d45\n" in generate_report(ordinary)


def test_report_escapes_iteration_log_fields() -> None:
    state = _state()
    state.decisions = [
        {
            "iteration": 1,
            "decision": "continue [injected](https://example.invalid)\n## injected heading",
            "confidence": 0.75,
        }
    ]

    report = generate_report(state)
    lines = report.splitlines()

    assert (
        "- **Iter 1:** continue \\[injected\\](https://example.invalid)"
        "<br>## injected heading (confidence=0.75)"
    ) in lines
    assert "[injected](https://example.invalid)" not in report
    assert "\n## injected heading" not in report

    ordinary = _state()
    ordinary.decisions = [{"iteration": 1, "decision": "continue", "confidence": 0.75}]
    assert "- **Iter 1:** continue (confidence=0.75)" in generate_report(ordinary)


def test_report_carries_source_artifact() -> None:
    text = generate_report(_state())
    assert "a2l-art-77" in text
    assert "**Source:**" in text


def test_generate_report_handles_unlinked_evidence() -> None:
    state = _state()
    unlinked = EvidenceRecord(
        id="ev-unlinked",
        experiment_id="exp-unlinked",
        hypothesis_id=None,
        supports=True,
        strength=0.6,
        summary="Observation without a hypothesis link",
        source_artifact="a2l-art-unlinked",
    )
    state.evidence_pool[unlinked.id] = unlinked

    report = generate_report(state)

    assert "### ev-unlinked: Unlinked evidence" in report
    assert "- **Experiment:** exp-unlinked" in report
    assert "Observation without a hypothesis link" in report
    hypothesis_id = next(iter(state.hypotheses))
    assert f"### ev-1: ✅ Supports hypothesis {hypothesis_id}" in report
    assert "- **Experiment:** exp-1" in report
    unlinked_section = report.split("### ev-unlinked:", 1)[1].split("\n## ", 1)[0]
    assert "Supports hypothesis" not in unlinked_section
    assert "Contradicts hypothesis" not in unlinked_section


def test_report_escapes_multiline_metadata_and_hypothesis_statement() -> None:
    state = ResearchLoopState(
        loop_id="d45-multiline",
        objective="Objective\n## injected objective",
        domain="materials\r\n## injected domain",
    )
    state.add_hypothesis("Statement\n## injected hypothesis")

    lines = generate_report(state).splitlines()

    assert "# Research Report: Objective<br>## injected objective" in lines
    assert "Research objective: *Objective<br>## injected objective*" in lines
    assert "**Domain:** materials<br>## injected domain" in lines
    assert "### H-001: Statement<br>## injected hypothesis **(active)**" in lines

    state.phase = LoopPhase.COMPLETED
    completed_lines = generate_report(state).splitlines()
    assert "**Hypothesis:** Statement<br>## injected hypothesis" in completed_lines
    assert not any(line.startswith("## injected") for line in lines + completed_lines)


def test_report_escapes_experiment_metadata_and_artifact_id() -> None:
    state = ResearchLoopState(
        loop_id="d45-report-metadata", objective="objective", domain="materials"
    )
    hypothesis_id = state.add_hypothesis("Hypothesis | title\n## injected hypothesis")
    experiment_id = state.add_experiment(
        hypothesis_id, name="Experiment | name\r\n## injected experiment"
    )
    experiment = state.experiments[experiment_id]
    experiment.pipeline_ref = "pipeline|ref\n## injected pipeline"
    evidence = EvidenceRecord(
        id="ev-metadata",
        experiment_id=experiment_id,
        hypothesis_id=hypothesis_id,
        supports=True,
        strength=0.8,
        summary="summary",
        source_artifact="artifact|id\r\n## injected artifact",
    )
    state.evidence_pool[evidence.id] = evidence

    lines = generate_report(state).splitlines()

    assert "### H-001: Hypothesis \\| title<br>## injected hypothesis **(active)**" in lines
    assert "### E-001: Experiment \\| name<br>## injected experiment" in lines
    assert "- **Pipeline:** pipeline\\|ref<br>## injected pipeline" in lines
    assert "- **Source:** artifact\\|id<br>## injected artifact" in lines
    assert not any(line.startswith("## injected") for line in lines)


def test_report_escapes_evidence_pool_inline_fields() -> None:
    state = _state()
    state.evidence_pool.clear()
    ev = EvidenceRecord(
        id="ev|1\n## Injected evidence heading",
        experiment_id="exp|1\r\n## Injected experiment heading",
        hypothesis_id="hyp|1\n## Injected hypothesis heading",
        supports=True,
        strength=0.8,
        summary="first line | second line\r\n## Injected summary heading",
        source_artifact="art|77\n| forged | source |",
        statistical_test="t-test | pooled\r| forged | test |",
    )
    state.evidence_pool[ev.id] = ev
    original_values = (
        ev.id,
        ev.hypothesis_id,
        ev.experiment_id,
        ev.source_artifact,
        ev.summary,
        ev.statistical_test,
    )

    text = generate_report(state)

    expected_fragments = (
        "### ev\\|1<br>## Injected evidence heading: ✅ Supports hypothesis "
        "hyp\\|1<br>## Injected hypothesis heading",
        "- **Experiment:** exp\\|1<br>## Injected experiment heading",
        "- **Source:** art\\|77<br>\\| forged \\| source \\|",
        "- **Summary:** first line \\| second line<br>## Injected summary heading",
        "- **Test:** t-test \\| pooled<br>\\| forged \\| test \\|",
    )
    for fragment in expected_fragments:
        assert fragment in text
    injected_blocks = {
        "## Injected evidence heading: ✅ Supports hypothesis hyp|1",
        "## Injected hypothesis heading",
        "## Injected experiment heading",
        "## Injected summary heading",
    }
    assert not injected_blocks.intersection(text.splitlines())
    assert not any(line.startswith("| forged") for line in text.splitlines())
    assert (
        ev.id,
        ev.hypothesis_id,
        ev.experiment_id,
        ev.source_artifact,
        ev.summary,
        ev.statistical_test,
    ) == original_values


def test_report_escapes_hypothesis_identifiers() -> None:
    state = _state()
    hypothesis_id = "H|1\n## Injected hypothesis heading\n| forged | hypothesis | row |"
    parent_id = "H|0\n### Injected parent heading\n| forged | parent | row |"
    hypothesis = next(iter(state.hypotheses.values()))
    state.hypotheses.pop(hypothesis.id)
    hypothesis.id = hypothesis_id
    hypothesis.parent_hypothesis_id = parent_id
    state.hypotheses[hypothesis_id] = hypothesis
    state.current_hypothesis_id = hypothesis_id
    state.evidence_pool["ev-1"].hypothesis_id = hypothesis_id
    state = ResearchLoopState.from_dict(state.to_dict())

    report = generate_report(state)
    lines = report.splitlines()

    assert (
        "### H\\|1<br>## Injected hypothesis heading<br>"
        "\\| forged \\| hypothesis \\| row \\|: "
        "Vacancy clusters drive the new defect class **(active)**"
    ) in lines
    assert (
        "- **Parent hypothesis:** H\\|0<br>### Injected parent heading<br>"
        "\\| forged \\| parent \\| row \\|"
    ) in lines
    assert not any(line.startswith(("## Injected", "### Injected", "| forged")) for line in lines)

    ordinary = _state()
    ordinary_hypothesis = next(iter(ordinary.hypotheses.values()))
    ordinary_hypothesis.parent_hypothesis_id = "H-000"
    ordinary_report = generate_report(ordinary)
    assert "### H-001: Vacancy clusters drive the new defect class **(active)**" in ordinary_report
    assert "- **Parent hypothesis:** H-000" in ordinary_report


def test_paper_draft_reports_evidence_sample_size() -> None:
    state = _state(sample_size=24)

    for generate in (generate_report, generate_paper_draft):
        assert "- **Sample size:** 24" in generate(state)

    state_without_sample_size = _state()
    for generate in (generate_report, generate_paper_draft):
        assert "- **Sample size:**" not in generate(state_without_sample_size)


def test_paper_draft_table_has_source_column() -> None:
    text = generate_paper_draft(_state())
    assert "| Evidence | Direction | Strength | Source | Summary |" in text
    assert "a2l-art-77" in text


def test_paper_abstract_counts_only_primary_hypothesis_evidence() -> None:
    state = ResearchLoopState(loop_id="d45-primary-evidence", objective="Compare two hypotheses")
    primary_id = state.add_hypothesis("The primary hypothesis")
    secondary_id = state.add_hypothesis("The secondary hypothesis")
    primary_experiment_id = state.add_experiment(primary_id)
    secondary_experiment_id = state.add_experiment(secondary_id)
    state.add_evidence(primary_experiment_id, primary_id, supports=False, strength=0.7)
    state.add_evidence(secondary_experiment_id, secondary_id, supports=True, strength=0.6)

    abstract = generate_paper_draft(state).split("## 1. Introduction", 1)[0]

    assert "based on 1 pieces of evidence" in abstract
    assert "based on 2 pieces of evidence" not in abstract


def test_paper_draft_includes_unlinked_evidence() -> None:
    state = _state()
    unlinked = EvidenceRecord(
        id="ev-unlinked",
        experiment_id="exp-unlinked",
        hypothesis_id=None,
        supports=True,
        strength=0.6,
        summary="Observation without a hypothesis link",
        source_artifact="a2l-art-unlinked",
    )
    state.evidence_pool[unlinked.id] = unlinked

    text = generate_paper_draft(state)

    results = text.split("## 3. Results\n\n", 1)[1].split("## 4. Discussion", 1)[0]
    references = text.split("## References\n\n", 1)[1]
    assert "### 3.2 Unlinked Evidence" in results
    assert results.count("ev-unlinked") == 1
    assert references.count("- ev-unlinked.") == 1
    assert text.count("| ev-1 | Supports | 0.80 | a2l-art-77 | seg-recall rose 12 p.p. |") == 1


def test_paper_draft_escapes_evidence_table_values() -> None:
    state = _state()
    state.evidence_pool.clear()
    hyp = next(iter(state.hypotheses.values()))
    ev = EvidenceRecord(
        id="ev|1",
        experiment_id="exp-1",
        hypothesis_id=hyp.id,
        supports=True,
        strength=0.8,
        summary="first line\r\nsecond line\rthird line\nfourth line",
        source_artifact="art|77",
    )
    state.evidence_pool[ev.id] = ev

    text = generate_paper_draft(state)
    evidence_rows = [line for line in text.splitlines() if line.startswith("| ev")]

    assert evidence_rows == [
        "| ev\\|1 | Supports | 0.80 | art\\|77 | "
        "first line<br>second line<br>third line<br>fourth line |"
    ]


def test_paper_draft_escapes_multiline_narrative_values() -> None:
    state = _state()
    state.objective = "Compare | arms\n## Injected objective heading"
    hyp = next(iter(state.hypotheses.values()))
    hyp.statement = "Vacancy | clusters\r\n### Injected hypothesis heading"
    hyp.status = HypothesisStatus.SUPPORTED
    experiment_id = state.add_experiment(
        hyp.id, name="Baseline | arm\r#### Injected experiment heading"
    )
    state.experiments[experiment_id].pipeline_ref = "local | pipeline\n## Injected pipeline heading"
    state.evidence_pool["ev-1"].summary = "Improved | recall\n| forged | evidence | row |"

    text = generate_paper_draft(state)

    expected_fragments = (
        "# Compare \\| arms<br>## Injected objective heading",
        "This study investigated: Compare \\| arms<br>## Injected objective heading. ",
        "Research question: *Compare \\| arms<br>## Injected objective heading*",
        "The primary hypothesis — *Vacancy \\| clusters<br>### Injected hypothesis heading* — was ",
        "### 3.1 Vacancy \\| clusters<br>### Injected hypothesis heading",
        "#### Baseline \\| arm<br>#### Injected experiment heading",
        "- Pipeline: local \\| pipeline<br>## Injected pipeline heading",
        "The evidence supports the hypothesis that "
        "Vacancy \\| clusters<br>### Injected hypothesis heading. ",
        "This automated research investigation of "
        "*Compare \\| arms<br>## Injected objective heading* provided supporting evidence ",
    )
    for fragment in expected_fragments:
        assert fragment in text
    injected_blocks = {
        "## Injected objective heading",
        "### Injected hypothesis heading",
        "#### Injected experiment heading",
        "## Injected pipeline heading",
    }
    assert not injected_blocks.intersection(text.splitlines())
    assert not any(line.startswith("| forged") for line in text.splitlines())


def test_paper_draft_escapes_domain_and_state_path() -> None:
    state = _state()
    state.domain = "materials | chemistry\r\n## Injected domain heading"
    state._state_path = lambda: Path(
        "loops/state | metadata.json\n| forged | state | row |\r## Injected state heading"
    )

    text = generate_paper_draft(state)
    lines = text.splitlines()

    assert (
        "*Keywords:* materials \\| chemistry<br>## Injected domain heading, "
        "automated research, hypothesis-driven science, formulating"
    ) in lines
    assert (
        "*State: loops/state \\| metadata.json<br>\\| forged \\| state \\| row \\|"
        "<br>## Injected state heading*"
    ) in lines
    injected_lines = {
        "## Injected domain heading",
        "| forged | state | row |",
        "## Injected state heading",
    }
    assert not injected_lines.intersection(lines)


def test_report_escapes_state_path_metadata() -> None:
    state = _state()
    state._state_path = lambda: Path("loops/state | metadata.json\n## Injected state heading")

    lines = generate_report(state).splitlines()

    assert (
        "*Report generated by R4 Research Loop. State file: "
        "loops/state \\| metadata.json<br>## Injected state heading*"
    ) in lines
    assert not any(line.startswith("## Injected state heading") for line in lines)


def test_report_escapes_multiline_experiment_result_and_error() -> None:
    state = _state()
    hypothesis_id = next(iter(state.hypotheses))
    hostile_id = state.add_experiment(hypothesis_id, name="Hostile outcome")
    ordinary_id = state.add_experiment(hypothesis_id, name="Ordinary outcome")
    hostile = state.experiments[hostile_id]
    ordinary = state.experiments[ordinary_id]
    hostile.results = {
        "metric | key\n## Injected result key heading": "value | one\n| forged | result |",
    }
    hostile.error_message = "failure | reason\n## Injected error heading\n| forged | error |"
    ordinary.results = {"summary": 0.125}

    text = generate_report(state)

    assert (
        "- **metric \\| key<br>## Injected result key heading:** "
        "value \\| one<br>\\| forged \\| result \\|"
    ) in text
    assert (
        "- **Error:** failure \\| reason<br>## Injected error heading<br>\\| forged \\| error \\|"
    ) in text
    assert "- **Results:** 0.125" in text
    assert text.count("- **Error:**") == 1
    injected_lines = {
        "## Injected result key heading",
        "## Injected error heading",
        "| forged | result |",
        "| forged | error |",
    }
    assert not injected_lines.intersection(text.splitlines())


def test_report_escapes_experiment_hypothesis_id() -> None:
    state = _state()
    hostile_id = "H-001 | metadata\n## Injected experiment heading\n| forged | table | row |"
    experiment_id = state.add_experiment(hostile_id, name="Persisted hostile id")
    restored = ResearchLoopState.from_dict(state.to_dict())
    assert restored.experiments[experiment_id].hypothesis_id == hostile_id

    lines = generate_report(restored).splitlines()

    expected = (
        "- **Hypothesis:** H-001 \\| metadata<br>"
        "## Injected experiment heading<br>"
        "\\| forged \\| table \\| row \\|"
    )
    assert expected in lines
    injected_lines = {"## Injected experiment heading", "| forged | table | row |"}
    assert not injected_lines.intersection(lines)

    ordinary = _state()
    ordinary.add_experiment("H-001", name="Ordinary id")
    assert "- **Hypothesis:** H-001" in generate_report(ordinary).splitlines()


def test_absent_source_renders_honest_placeholder() -> None:
    text = generate_paper_draft(_state(with_source=False))
    assert "| ev-1 | Supports | 0.80 | — |" in text


def test_drafts_use_configured_state_path(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    state = _state()
    expected = tmp_path / "research_loops" / state.loop_id / "state.json"

    report = generate_report(state)
    paper = generate_paper_draft(state)
    assert f"State file: {expected}*" in report
    assert f"*State: {expected}*" in paper
    assert "~/.config/r4/research_loops" not in report
    assert "~/.config/r4/research_loops" not in paper


def test_drafts_use_default_state_path(tmp_path, monkeypatch) -> None:
    monkeypatch.delenv("R4_CONFIG_HOME", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    state = _state()
    expected = tmp_path / ".config" / "r4" / "research_loops" / state.loop_id / "state.json"

    assert f"State file: {expected}*" in generate_report(state)
    assert f"*State: {expected}*" in generate_paper_draft(state)


# ── D-45 tail: Publication construction ───────────────────────────────


def test_build_publication_constructs_record_with_provenance():
    from r4.research_loop.publish import build_publication

    state = _state()
    pub = build_publication(state)
    assert pub["id"] == "pub-d45"
    assert pub["status"] == "draft"
    assert pub["provenance"]["nodes"], "provenance must carry the loop lineage"
    kinds = {n["primitive_kind"] for n in pub["provenance"]["nodes"]}
    assert "hypothesis" in kinds
    assert pub["hypothesis_ids"] == [next(iter(state.hypotheses))]
    # fixture adds no ExperimentRecord; empty is honest, never fabricated
    assert pub["experiment_ids"] == []
    assert pub["doi"] is None  # never invented


def test_build_publication_copies_typed_claims_and_evidence():
    from r4.research_loop.publish import build_publication

    claims = [
        {
            "id": "claim-1",
            "statement": "A measured result",
            "evidence": [{"job_id": "job-1", "artifact_id": "art-1"}],
        }
    ]
    original = deepcopy(claims)

    pub = build_publication(_state(), claims=claims)

    assert pub["claims"] == original
    assert pub["claims"] is not claims
    assert pub["claims"][0] is not claims[0]
    assert pub["claims"][0]["evidence"] is not claims[0]["evidence"]
    assert pub["claims"][0]["evidence"][0] is not claims[0]["evidence"][0]
    pub["claims"][0]["statement"] = "changed"
    pub["claims"][0]["evidence"][0]["job_id"] = "changed"
    assert claims == original
    assert "claims" not in build_publication(_state())


def test_publication_claims_do_not_share_nested_values():
    from r4.research_loop.publish import build_publication
    from r4.research_loop.round_publication import build_round_publication

    claims = [
        {
            "id": "claim-1",
            "statement": "A measured result",
            "evidence": [{"ref": "artifact-1", "locator": {"page": 1}}],
        }
    ]
    publication = build_publication(_state(), claims=claims)
    round_publication = build_round_publication(
        loop_id="loop-1",
        project_id="project-1",
        iteration=1,
        goal="Confirm the measured result",
        run_id="run-1",
        claims=claims,
        finding={"status": "not_proposed"},
    )

    claims[0]["evidence"][0]["locator"]["page"] = 2

    assert (
        publication["claims"][0]["evidence"][0]["locator"]["page"],
        round_publication["claims"][0]["evidence"][0]["locator"]["page"],
    ) == (1, 1)


@pytest.mark.parametrize("claims", [[{"id": "claim-1", "evidence": []}], [{"id": "claim-1"}]])
def test_build_publication_refuses_claims_without_evidence(claims):
    from r4.research_loop.publish import build_publication

    with pytest.raises(ValueError, match="must carry evidence"):
        build_publication(_state(), claims=claims)


def test_build_publication_empty_state_is_honest():
    from r4.research_loop.publish import build_publication
    from r4.research_loop.state import ResearchLoopState

    empty = ResearchLoopState(loop_id="empty", objective="q", domain="")
    pub = build_publication(empty)
    assert pub["experiment_ids"] == []
    assert pub["provenance"]["nodes"] == []
    assert pub["status"] == "draft"


def test_publication_shape_matches_contract_fields():
    from r4.research_loop.publish import build_publication

    pub = build_publication(_state(), authors=["alice"])
    for key in (
        "id",
        "project_id",
        "title",
        "status",
        "abstract",
        "authors",
        "experiment_ids",
        "dataset_ids",
        "hypothesis_ids",
        "catalog_ids",
        "provenance",
        "doi",
        "created_at",
        "updated_at",
    ):
        assert key in pub, key
    assert pub["authors"] == ["alice"]


# ── D-45 join: catalog ids into the provenance graph ──────────────────


def test_build_publication_stamps_catalog_ids_into_provenance():
    """Pinned catalogs become CATALOG nodes; empty stays empty."""
    from r4.research_loop.publish import build_publication

    pub = build_publication(_state(), catalog_ids=["scat-b", "scat-a"])
    assert pub["catalog_ids"] == ["scat-a", "scat-b"]  # sorted, deduped
    nodes = [n for n in pub["provenance"]["nodes"] if n["primitive_kind"] == "catalog"]
    assert [n["primitive_id"] for n in nodes] == ["scat-a", "scat-b"]
    assert all(n["relation"] == "cataloged_in" for n in nodes)

    pub2 = build_publication(_state(), catalog_ids=["scat-a", "scat-a"])
    assert pub2["catalog_ids"] == ["scat-a"]


def test_build_publication_without_catalogs_is_honest():
    from r4.research_loop.publish import build_publication

    pub = build_publication(_state())
    assert pub["catalog_ids"] == []
    assert not [n for n in pub["provenance"]["nodes"] if n["primitive_kind"] == "catalog"]


# ── D-45 tail: S3-backed draft storage ────────────────────────────────


class _FakeStorageClient:
    """Upload + artifact-register fakes for the draft-storage pins."""

    def __init__(self, *, uri="s3://bucket/publications/pub-d45.md", fail=False, registration=None):
        self._uri = uri
        self.fail = fail
        self.registration = registration
        self.uploads = []
        self.registrations = []

    def upload_file_bytes(self, filename, content, *, content_type, purpose, key=None):
        if self.fail:
            return {"key": "publications/x", "bucket": "bucket"}  # no uri
        self.uploads.append((filename, content, content_type, purpose))
        return {"key": "publications/x", "bucket": "bucket", "uri": self._uri}

    class _Artifacts:
        def __init__(self, outer):
            self.outer = outer

        def register(self, artifact_type, name, owner_id, uri, **kw):
            self.outer.registrations.append((artifact_type, name, owner_id, uri, kw))
            if self.outer.registration is not None:
                return self.outer.registration
            return {"id": "art-77", "uri": uri}

    @property
    def artifacts(self):
        return self._Artifacts(self)


def test_store_publication_body_uploads_and_registers():
    from r4.research_loop.publish import build_publication, store_publication_body

    pub = build_publication(_state())
    client = _FakeStorageClient()
    stored = store_publication_body(client, pub, "# Draft\nbody", owner_id="alice")
    assert stored["content_uri"] == "s3://bucket/publications/pub-d45.md"
    assert stored["artifact_id"] == "art-77"
    assert client.uploads[0][0] == "publication-pub-d45.md"
    assert client.uploads[0][2] == "text/markdown"
    assert client.registrations[0][0] == "result"
    assert client.registrations[0][4]["metadata"]["publication_id"] == "pub-d45"
    assert pub["content_uri"] == ""  # input record never mutated in place


def test_store_publication_body_detaches_nested_input_values():
    from r4.research_loop.publish import build_publication, store_publication_body

    claims = [
        {
            "id": "claim-1",
            "statement": "original statement",
            "evidence": [{"ref": "artifact-1", "locator": {"page": 1}}],
        }
    ]
    pub = build_publication(_state(), claims=claims)
    original = deepcopy(pub)
    stored = store_publication_body(_FakeStorageClient(), pub, "# Draft\nbody", owner_id="alice")

    assert stored["content_uri"] == "s3://bucket/publications/pub-d45.md"
    assert stored["artifact_id"] == "art-77"
    assert pub["content_uri"] == ""
    assert "artifact_id" not in pub

    stored["claims"][0]["statement"] = "stored statement"
    stored["claims"][0]["evidence"][0]["locator"]["page"] = 2
    stored["provenance"]["nodes"][0]["label"] = "stored provenance"
    assert pub == original

    pub["claims"][0]["statement"] = "input statement"
    pub["claims"][0]["evidence"][0]["locator"]["page"] = 3
    pub["provenance"]["nodes"][0]["label"] = "input provenance"
    assert stored["claims"][0]["statement"] == "stored statement"
    assert stored["claims"][0]["evidence"][0]["locator"]["page"] == 2
    assert stored["provenance"]["nodes"][0]["label"] == "stored provenance"


def test_store_publication_body_refuses_uriless_receipt():
    from r4.research_loop.publish import build_publication, store_publication_body

    pub = build_publication(_state())
    client = _FakeStorageClient(fail=True)
    import pytest

    with pytest.raises(ValueError, match="refusing to fabricate"):
        store_publication_body(client, pub, "body", owner_id="alice")


def test_store_publication_body_refuses_artifact_without_id():
    from r4.research_loop.publish import build_publication, store_publication_body

    pub = build_publication(_state())
    client = _FakeStorageClient(registration={})

    with pytest.raises(ValueError, match="missing artifact id"):
        store_publication_body(client, pub, "body", owner_id="alice")


def test_build_publication_carries_content_uri_param():
    from r4.research_loop.publish import build_publication

    pub = build_publication(_state(), content_uri="s3://bucket/publications/x.md")
    assert pub["content_uri"] == "s3://bucket/publications/x.md"
    assert build_publication(_state())["content_uri"] == ""
