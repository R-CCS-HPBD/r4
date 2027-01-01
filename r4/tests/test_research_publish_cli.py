"""CLI coverage for local research-loop publication export (D-45)."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest

from r4 import cli
from r4._cli import research as research_cli
from r4.errors import APIError
from r4.research_loop.publish import (
    _paper_references,
    build_publication,
    generate_paper_draft,
    generate_report,
)
from r4.research_loop.state import EvidenceRecord, HypothesisStatus, ResearchLoopState


def _run_cli(monkeypatch: pytest.MonkeyPatch, argv: list[str]) -> int:
    monkeypatch.setattr(sys, "argv", ["r4", *argv])
    with pytest.raises(SystemExit) as exc:
        cli.main()
    return int(exc.value.code or 0)


def _save_populated_loop() -> ResearchLoopState:
    state = ResearchLoopState(
        loop_id="local-export",
        objective="Confirm the defect class",
        domain="materials",
    )
    hypothesis_id = state.add_hypothesis("Vacancy clusters drive the new defect class")
    experiment_id = state.add_experiment(hypothesis_id, name="Vacancy cluster scan")
    evidence_id = state.add_evidence(
        experiment_id=experiment_id,
        hypothesis_id=hypothesis_id,
        supports=True,
        strength=0.8,
        summary="seg-recall rose 12 p.p.",
    )
    state.evidence_pool[evidence_id].source_artifact = "a2l-art-77"
    state.save()
    return state


def test_generate_report_escapes_experiment_identifiers() -> None:
    state = ResearchLoopState(
        loop_id="escape-experiment-id",
        objective="Check experiment identifier rendering",
        domain="materials",
    )
    hypothesis_id = state.add_hypothesis("Vacancy clusters drive the new defect class")
    original_id = state.add_experiment(hypothesis_id, name="Vacancy cluster scan")
    experiment = state.experiments.pop(original_id)
    experiment.id = "E|001\n## Injected experiment heading\n| forged | row |"
    state.experiments[experiment.id] = experiment
    state = ResearchLoopState.from_dict(state.to_dict())

    report = generate_report(state)
    lines = report.splitlines()

    assert (
        "### E\\|001<br>## Injected experiment heading<br>"
        "\\| forged \\| row \\|: Vacancy cluster scan"
    ) in lines
    assert "- **Status:** pending" in lines
    assert f"- **Hypothesis:** {hypothesis_id}" in lines
    assert not any(line.startswith(("## Injected", "| forged")) for line in lines)


def test_report_escapes_iteration_log_metadata() -> None:
    state = ResearchLoopState(
        loop_id="iteration-log-escaping",
        objective="Render restored metadata literally",
        domain="materials",
    )
    state.decisions = [
        {
            "iteration": (
                "1\n## Injected iteration heading\n[iteration](https://example.invalid/iteration)"
            ),
            "decision": "continue",
            "confidence": (
                "0.75\n## Injected confidence heading\n"
                "[confidence](https://example.invalid/confidence)"
            ),
        }
    ]

    report = generate_report(state)
    lines = report.splitlines()

    assert "## Iteration Log" in lines
    assert (
        "- **Iter 1<br>## Injected iteration heading<br>"
        "\\[iteration\\](https://example.invalid/iteration):** continue "
        "(confidence=0.75<br>## Injected confidence heading<br>"
        "\\[confidence\\](https://example.invalid/confidence))"
    ) in lines
    assert not any(line.startswith("## Injected") for line in lines)
    assert "[iteration](https://example.invalid/iteration)" not in report
    assert "[confidence](https://example.invalid/confidence)" not in report

    state.decisions = [{"iteration": 2, "decision": "continue", "confidence": 0.8}]
    ordinary_report = generate_report(state)
    iteration_log = ordinary_report.split("## Iteration Log\n", 1)[1]
    assert "- **Iter 2:** continue (confidence=0.8)" in iteration_log.splitlines()


def _assert_source_artifact_is_literal(rendered: str) -> None:
    assert "a2l-art-77" in rendered
    assert "](https://attacker.invalid)" not in rendered
    assert not any(line.startswith("[forged]") for line in rendered.splitlines())


def test_paper_escapes_markdown_links_in_source_artifacts() -> None:
    state = _save_populated_loop()
    hypothesis = state.current_hypothesis
    assert hypothesis is not None
    experiment_id = state.add_experiment(hypothesis.id, "Untrusted artifact experiment")
    evidence_id = state.add_evidence(
        experiment_id=experiment_id,
        hypothesis_id=hypothesis.id,
        supports=True,
        strength=0.7,
        summary="Untrusted artifact rendering",
    )
    hostile_artifact = "artifact](https://attacker.invalid)\n[forged](https://attacker.invalid)"
    state.evidence_pool[evidence_id].source_artifact = hostile_artifact

    report = generate_report(state)
    paper = generate_paper_draft(state)

    escaped_artifact = (
        "artifact\\]\\(https://attacker.invalid\\)<br>\\[forged\\]\\(https://attacker.invalid\\)"
    )
    assert f"- **Source:** {escaped_artifact}" in report
    assert f"| {escaped_artifact} | Untrusted artifact rendering |" in paper
    assert f"Source artifact: {escaped_artifact}." in paper
    _assert_source_artifact_is_literal(report)
    _assert_source_artifact_is_literal(paper)
    assert state.evidence_pool[evidence_id].source_artifact == hostile_artifact


def test_publication_abstract_reports_refuted_hypothesis(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    hypothesis = state.current_hypothesis
    assert hypothesis is not None
    hypothesis.status = HypothesisStatus.REFUTED
    state.iteration_number = 3
    state.save()

    saved = ResearchLoopState.load(state.loop_id)
    publication = build_publication(saved)

    abstract = publication["abstract"]
    assert abstract.startswith(
        f"This study investigated: {state.objective}. "
        f"Automated draft after {state.iteration_number} iterations "
        f"and {state.budget.experiments_run} experiments."
    )
    assert hypothesis.statement in abstract
    assert "refuted" in abstract.lower()
    assert "supported" not in abstract.lower()


def _conclusion_for_status(status: HypothesisStatus) -> str:
    state = ResearchLoopState(
        loop_id="conclusion-check",
        objective="Test the proposed mechanism",
        domain="materials",
    )
    hypothesis_id = state.add_hypothesis("The proposed mechanism explains the observation")
    state.hypotheses[hypothesis_id].status = status
    draft = generate_paper_draft(state)
    return draft.split("## 5. Conclusion\n\n", 1)[1].split("\n\n## References", 1)[0]


def test_paper_conclusion_reports_refuted_hypothesis() -> None:
    conclusion = _conclusion_for_status(HypothesisStatus.REFUTED)

    assert "refuted the hypothesis" in conclusion
    assert "yielded inconclusive results" not in conclusion


def test_paper_conclusion_preserves_supported_hypothesis() -> None:
    conclusion = _conclusion_for_status(HypothesisStatus.SUPPORTED)

    assert "provided supporting evidence" in conclusion
    assert "refuted the hypothesis" not in conclusion
    assert "yielded inconclusive results" not in conclusion


def test_paper_conclusion_preserves_unresolved_fallback() -> None:
    conclusion = _conclusion_for_status(HypothesisStatus.INCONCLUSIVE)

    assert "yielded inconclusive results" in conclusion
    assert "refuted the hypothesis" not in conclusion


class _FakeArtifacts:
    def __init__(self) -> None:
        self.registrations: list[tuple[Any, ...]] = []

    def register(self, artifact_type, name, owner_id, uri, **kwargs):
        self.registrations.append((artifact_type, name, owner_id, uri, kwargs))
        return {"id": "art-local-export", "uri": uri}


class _FakeStorageClient:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.uploads: list[tuple[Any, ...]] = []
        self.artifacts = _FakeArtifacts()

    def upload_file_bytes(self, filename, content, *, content_type, purpose, key=None):
        if self.fail:
            raise OSError("simulated publication storage failure")
        self.uploads.append((filename, content, content_type, purpose))
        extension = "json" if filename.endswith(".json") else "md"
        return {"uri": f"s3://bucket/publications/pub-local-export.{extension}"}


def _assert_publication_record(actual: dict[str, Any], expected: dict[str, Any]) -> None:
    for key in ("created_at", "updated_at"):
        actual.pop(key)
        expected.pop(key)
    assert actual == expected
    assert actual["experiment_ids"] == ["E-001"]
    assert actual["hypothesis_ids"] == ["H-001"]
    assert actual["authors"] == []
    assert actual["doi"] is None
    assert {node["relation"] for node in actual["provenance"]["nodes"]} == {
        "derived_from",
        "cites",
    }


def test_paper_references_list_cited_evidence_artifacts() -> None:
    state = _save_populated_loop()
    hypothesis = state.current_hypothesis
    assert hypothesis is not None
    contradicting_experiment = state.add_experiment(hypothesis.id, "Contradicting experiment")
    contradicting_evidence = state.add_evidence(
        contradicting_experiment,
        hypothesis.id,
        False,
        0.6,
        "Contradicting result",
    )
    pool_only_experiment = state.add_experiment(hypothesis.id, "Pool-only experiment")
    pool_only_evidence = state.add_evidence(
        pool_only_experiment,
        hypothesis.id,
        True,
        0.7,
        "Supporting result not mirrored in the hypothesis list",
    )
    hypothesis.evidence_for.remove(pool_only_evidence)
    state.evidence_pool[pool_only_evidence].source_artifact = "pool-only-artifact"
    other_hypothesis = state.add_hypothesis("An unrelated hypothesis")
    other_experiment = state.add_experiment(other_hypothesis, "Unrelated experiment")
    unrelated_evidence = "EV-004"
    state.evidence_pool[unrelated_evidence] = EvidenceRecord(
        id=unrelated_evidence,
        experiment_id=other_experiment,
        hypothesis_id=None,
        supports=False,
        strength=0.4,
        source_artifact="unrelated-artifact",
    )

    references = generate_paper_draft(state).split("## References\n\n", 1)[1]
    entries = [line for line in references.splitlines() if line.startswith("- ")]

    assert entries == [
        "- EV-001. Experiment E-001. Source artifact: a2l-art-77.",
        f"- {pool_only_evidence}. Experiment {pool_only_experiment}. "
        "Source artifact: pool-only-artifact.",
        f"- {contradicting_evidence}. Experiment {contradicting_experiment}.",
        f"- {unrelated_evidence}. Experiment {other_experiment}. "
        "Source artifact: unrelated-artifact.",
    ]
    assert "unrelated-artifact" in references
    assert generate_paper_draft(state) == generate_paper_draft(state)

    empty = ResearchLoopState(loop_id="empty", objective="No cited evidence")
    empty.add_hypothesis("A hypothesis without evidence")
    empty_references = generate_paper_draft(empty).split("## References\n\n", 1)[1]
    assert empty_references == (
        "*Generated by R4 Research Loop. This is an automated draft.*\n"
        f"*State: {empty._state_path()}*\n"
    )


def test_paper_references_include_unlinked_evidence() -> None:
    state = _save_populated_loop()
    hypothesis = state.current_hypothesis
    assert hypothesis is not None
    experiment_id = state.add_experiment(hypothesis.id, "Unlinked evidence experiment")
    evidence_id = "EV-unlinked"
    state.evidence_pool[evidence_id] = EvidenceRecord(
        id=evidence_id,
        experiment_id=experiment_id,
        hypothesis_id=None,
        supports=True,
        strength=0.6,
        summary="Observation without a hypothesis link",
        source_artifact="unlinked-artifact",
    )

    draft = generate_paper_draft(state)
    results = draft.split("## 3. Results\n\n", 1)[1].split("## 4. Discussion", 1)[0]
    references = draft.split("## References\n\n", 1)[1]

    assert results.count(evidence_id) == 1
    assert references.count(f"- {evidence_id}.") == 1
    assert f"Experiment {experiment_id}." in references
    assert "Source artifact: unlinked-artifact." in references
    assert references.index("- EV-001.") < references.index(f"- {evidence_id}.")
    assert generate_paper_draft(state) == draft


def test_paper_references_cover_all_rendered_hypotheses() -> None:
    state = ResearchLoopState(
        loop_id="all-rendered-references",
        objective="Cite evidence for every rendered hypothesis",
    )
    current_hypothesis = state.add_hypothesis("The current hypothesis")
    other_hypothesis = state.add_hypothesis("Another rendered hypothesis")
    assert state.current_hypothesis_id == current_hypothesis

    current_experiment = state.add_experiment(current_hypothesis, "Current experiment")
    current_evidence = state.add_evidence(
        current_experiment, current_hypothesis, supports=True, strength=0.8
    )
    state.evidence_pool[current_evidence].source_artifact = "current-artifact"
    other_experiment = state.add_experiment(other_hypothesis, "Other experiment")
    other_evidence = state.add_evidence(
        other_experiment, other_hypothesis, supports=False, strength=0.7
    )
    state.evidence_pool[other_evidence].source_artifact = "other-artifact"

    # A foreign listing must not consume the ID before its owner is rendered.
    state.hypotheses[current_hypothesis].evidence_for.append(other_evidence)

    draft = generate_paper_draft(state)
    results = draft.split("## 3. Results\n\n", 1)[1].split("## 4. Discussion", 1)[0]
    references = draft.split("## References\n\n", 1)[1]
    current_entry = (
        f"- {current_evidence}. Experiment {current_experiment}. Source artifact: current-artifact."
    )
    other_entry = (
        f"- {other_evidence}. Experiment {other_experiment}. Source artifact: other-artifact."
    )
    entries = [line for line in references.splitlines() if line.startswith("- ")]

    assert current_evidence in results
    assert other_evidence in results
    assert entries == [current_entry, other_entry]
    assert generate_paper_draft(state) == draft


def test_paper_references_ignore_foreign_dangling_and_duplicate_ids() -> None:
    state = ResearchLoopState(
        loop_id="malformed-references",
        objective="Ignore malformed hypothesis citation lists",
    )
    current_hypothesis = state.add_hypothesis("The current hypothesis")
    other_hypothesis = state.add_hypothesis("The evidence owner")
    assert (state.current_hypothesis_id, list(state.hypotheses)) == (
        current_hypothesis,
        [current_hypothesis, other_hypothesis],
    )

    current_experiment = state.add_experiment(current_hypothesis, "Current experiment")
    current_evidence = state.add_evidence(
        current_experiment, current_hypothesis, supports=True, strength=0.8
    )
    other_experiment = state.add_experiment(other_hypothesis, "Other experiment")
    other_evidence = state.add_evidence(
        other_experiment, other_hypothesis, supports=False, strength=0.7
    )
    missing_evidence = "EV-999"

    # Visit the current hypothesis first, before the foreign ID's owner.
    state.hypotheses[current_hypothesis].evidence_for.extend([other_evidence, missing_evidence])
    state.hypotheses[other_hypothesis].evidence_against.append(other_evidence)

    draft = generate_paper_draft(state)
    results = draft.split("## 3. Results\n\n", 1)[1].split("## 4. Discussion", 1)[0]
    references = draft.split("## References\n\n", 1)[1]
    entries = [line for line in references.splitlines() if line.startswith("- ")]
    current_entry = f"- {current_evidence}. Experiment {current_experiment}."
    other_entry = f"- {other_evidence}. Experiment {other_experiment}."

    assert (
        _paper_references(state, [state.hypotheses[current_hypothesis]]),
        _paper_references(state, [state.hypotheses[other_hypothesis]]),
    ) == ([current_entry, ""], [other_entry, ""])
    assert (
        current_evidence in results,
        other_evidence in results,
        results.index(current_evidence) < results.index(other_evidence),
    ) == (True, True, True)
    assert entries == [current_entry, other_entry]
    assert (
        references.count(f"- {other_evidence}."),
        f"- {other_evidence}. Experiment {current_experiment}." not in references,
        missing_evidence not in references,
        generate_paper_draft(state) == draft,
    ) == (1, True, True, True)


def test_publish_saved_loop_uses_existing_renderer_and_publication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "exports" / "paper.md"
    json_path = tmp_path / "exports" / "publication.json"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
        ],
    )

    assert result == 0
    assert draft_path.read_text(encoding="utf-8") == generate_paper_draft(state)
    draft = draft_path.read_text(encoding="utf-8")
    assert (
        "*Keywords:* materials, automated research, hypothesis-driven science, "
        f"{state.phase.value}" in draft
    )
    assert "{state.phase.value}" not in draft
    assert "a2l-art-77" in draft
    assert "EV-001" in draft

    actual = json.loads(json_path.read_text(encoding="utf-8"))
    expected = build_publication(state)
    _assert_publication_record(actual, expected)
    assert "✓" in capsys.readouterr().out


def test_publish_exports_evidence_linked_typed_claims(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    state.save()
    monkeypatch.chdir(tmp_path)
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    claims_path = tmp_path / "claims.json"
    claims = [
        {
            "id": "claim-local-1",
            "statement": "Vacancy clusters drive the new defect class",
            "refuting_outcome": "The vacancy scan shows no defect-class change",
            "evidence": [
                {
                    "kind": "job_artifact",
                    "job_id": "job-17",
                    "artifact_id": "art-17",
                    "ref": "artifact:art-17",
                }
            ],
            "untrusted": True,
        }
    ]
    claims_path.write_text(json.dumps(claims), encoding="utf-8")

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--claims",
            str(claims_path),
        ],
    )

    assert result == 0
    publication = json.loads(json_path.read_text(encoding="utf-8"))
    assert publication["claims"] == claims
    assert publication["claims"][0]["evidence"][0]["job_id"] == "job-17"
    assert publication["claims"][0]["evidence"][0]["artifact_id"] == "art-17"


def test_publish_forwards_catalog_ids_to_publication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--catalog-id",
            "scat-b",
            "--catalog-id",
            "scat-a",
        ],
    )

    assert result == 0
    actual = json.loads(json_path.read_text(encoding="utf-8"))
    assert actual["catalog_ids"] == ["scat-a", "scat-b"]
    catalog_nodes = [
        node for node in actual["provenance"]["nodes"] if node["relation"] == "cataloged_in"
    ]
    assert [(node["primitive_kind"], node["primitive_id"]) for node in catalog_nodes] == [
        ("catalog", "scat-a"),
        ("catalog", "scat-b"),
    ]


def test_publish_forwards_authors_to_publication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--author",
            "First Author",
            "--author",
            "Second Author",
        ],
    )

    assert result == 0
    actual = json.loads(json_path.read_text(encoding="utf-8"))
    assert actual["authors"] == ["First Author", "Second Author"]


def test_publish_unknown_loop_fails_without_outputs_or_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            "missing-loop",
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "missing-loop" in captured.err
    assert "not found" in captured.err
    assert "✓" not in captured.out + captured.err
    assert not draft_path.exists()
    assert not json_path.exists()


def test_publish_store_exports_returned_content_uri(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = _save_populated_loop()
    monkeypatch.chdir(tmp_path)
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    client = _FakeStorageClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--store",
            "--owner-id",
            "owner-7",
        ],
    )

    assert result == 0
    publication = json.loads(json_path.read_text(encoding="utf-8"))
    assert publication["content_uri"] == "s3://bucket/publications/pub-local-export.md"
    assert publication["artifact_id"] == "art-local-export"
    assert client.uploads[0][0] == "publication-pub-local-export.md"
    assert client.uploads[0][1].decode("utf-8") == draft_path.read_text(encoding="utf-8")
    assert client.uploads[0][2:] == ("text/markdown", "publications")
    assert client.artifacts.registrations[0][2] == "owner-7"


def _assert_publication_record_registration(
    client: _FakeStorageClient,
    local_record: dict[str, Any],
    publication_id: str,
    markdown_uri: str,
    record_uri: str,
) -> None:
    assert client.artifacts.registrations == [
        (
            "result",
            f"publication draft {publication_id}",
            "owner-7",
            markdown_uri,
            {
                "project_id": local_record["project_id"],
                "metadata": {
                    "publication_id": publication_id,
                    "kind": "draft",
                    "loop_id": local_record["loop_id"],
                },
            },
        ),
        (
            "result",
            f"publication record {publication_id}",
            "owner-7",
            record_uri,
            {
                "project_id": local_record["project_id"],
                "metadata": {
                    "publication_id": publication_id,
                    "kind": "record",
                    "loop_id": local_record["loop_id"],
                    "title": local_record["title"],
                    "content_uri": markdown_uri,
                    "claims": len(local_record.get("claims", [])),
                    "evidence": sum(
                        len(claim["evidence"]) for claim in local_record.get("claims", [])
                    ),
                },
            },
        ),
    ]


def test_publish_store_uploads_typed_publication_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "exports" / "paper.md"
    json_path = tmp_path / "exports" / "publication.json"
    client = _FakeStorageClient()
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--store",
            "--owner-id",
            "owner-7",
        ],
    )

    local_record = json.loads(json_path.read_text(encoding="utf-8"))
    publication_id = f"pub-{state.loop_id}"
    markdown_uri = "s3://bucket/publications/pub-local-export.md"
    record_uri = "s3://bucket/publications/pub-local-export.json"
    typed_fields = {
        "id",
        "project_id",
        "loop_id",
        "title",
        "status",
        "abstract",
        "authors",
        "experiment_ids",
        "dataset_ids",
        "hypothesis_ids",
        "catalog_ids",
        "content_uri",
        "provenance",
        "doi",
        "created_at",
        "updated_at",
    }
    uploaded_record = json.loads(client.uploads[1][1].decode("utf-8"))
    assert (result, len(client.uploads), local_record["artifact_id"]) == (
        0,
        2,
        "art-local-export",
    )
    assert client.uploads == [
        (
            f"publication-{publication_id}.md",
            draft_path.read_bytes(),
            "text/markdown",
            "publications",
        ),
        (
            f"publication-{publication_id}.json",
            client.uploads[1][1],
            "application/json",
            "publications",
        ),
    ]
    assert uploaded_record == local_record
    assert typed_fields <= uploaded_record.keys()
    assert uploaded_record["id"] == publication_id
    assert uploaded_record["content_uri"] == markdown_uri
    assert uploaded_record["status"] == "draft"
    _assert_publication_record_registration(
        client, local_record, publication_id, markdown_uri, record_uri
    )


def _assert_publication_output_unchanged(path: Path, previous_content: bytes | None) -> None:
    assert path.exists() == (previous_content is not None)
    if previous_content is not None:
        assert path.read_bytes() == previous_content


def test_publish_store_preflights_output_paths_before_upload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    output_path = tmp_path / "publication"
    storage_calls: list[str] = []

    def fail_store_body(*args: Any, **kwargs: Any) -> dict[str, Any]:
        storage_calls.append("body")
        raise AssertionError("body upload must not run for conflicting output paths")

    def fail_store_record(*args: Any, **kwargs: Any) -> None:
        storage_calls.append("record")
        raise AssertionError("record upload must not run for conflicting output paths")

    monkeypatch.setattr("r4.research_loop.publish.store_publication_body", fail_store_body)
    monkeypatch.setattr("r4.research_loop.publish.store_publication_record", fail_store_record)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(output_path),
            "--json",
            str(output_path),
            "--store",
            "--owner-id",
            "owner-7",
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "draft and JSON output paths must be different" in captured.err
    assert storage_calls == []
    assert not output_path.exists()


@pytest.mark.parametrize("outputs_exist", [False, True], ids=["absent", "pre-existing"])
def test_publish_store_failure_leaves_no_partial_exports(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    outputs_exist: bool,
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    monkeypatch.chdir(tmp_path)
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    previous_draft = b"existing draft\n" if outputs_exist else None
    previous_json = b"existing publication\n" if outputs_exist else None
    if previous_draft is not None and previous_json is not None:
        draft_path.write_bytes(previous_draft)
        json_path.write_bytes(previous_json)
    client = _FakeStorageClient(fail=True)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--store",
            "--owner-id",
            "owner-7",
        ],
    )

    captured = capsys.readouterr()
    assert result == 1
    assert "simulated publication storage failure" in captured.err
    assert "✓" not in captured.out + captured.err
    _assert_publication_output_unchanged(draft_path, previous_draft)
    _assert_publication_output_unchanged(json_path, previous_json)


def test_publish_store_failure_preserves_existing_outputs(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    state = _save_populated_loop()
    monkeypatch.chdir(tmp_path)
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    draft_path.write_text("existing draft\n", encoding="utf-8")
    json_path.write_text("existing publication\n", encoding="utf-8")
    client = _FakeStorageClient(fail=True)
    monkeypatch.setattr("r4.client.Client", lambda: client)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--store",
            "--owner-id",
            "owner-7",
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert "✓" not in captured.out + captured.err
    assert draft_path.read_text(encoding="utf-8") == "existing draft\n"
    assert json_path.read_text(encoding="utf-8") == "existing publication\n"
    assert not list(tmp_path.glob(".*.tmp"))


def test_publish_unwritable_output_has_no_success_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "not-a-file"
    json_path.mkdir()

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert "✓" not in captured.out + captured.err
    assert not draft_path.exists()


def test_publish_directory_draft_does_not_modify_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "not-a-file"
    draft_path.mkdir()
    json_path = tmp_path / "publication.json"
    json_path.write_text("existing publication\n", encoding="utf-8")

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert "✓" not in captured.out + captured.err
    assert json_path.read_text(encoding="utf-8") == "existing publication\n"


def test_publish_rejects_identical_output_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    output_path = tmp_path / "publication.out"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(output_path),
            "--json",
            str(output_path),
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert "✓" not in captured.out + captured.err
    assert not output_path.exists()


def _dry_run_argv(
    state: ResearchLoopState, draft_path: Path, json_path: Path, *extra: str
) -> list[str]:
    return [
        "research",
        "publish",
        state.loop_id,
        "--draft",
        str(draft_path),
        "--json",
        str(json_path),
        "--dry-run",
        *extra,
    ]


def _assert_dry_run_human(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    state: ResearchLoopState,
    draft_path: Path,
    json_path: Path,
) -> None:
    result = _run_cli(monkeypatch, _dry_run_argv(state, draft_path, json_path))
    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert captured.out.splitlines() == [
        f"Dry run: planned research publication export for loop '{state.loop_id}'",
        f"Would write draft to: {draft_path}",
        f"Would write publication JSON to: {json_path}",
    ]
    assert not draft_path.exists()
    assert not json_path.exists()
    assert not draft_path.parent.exists()


def _assert_dry_run_builders(
    state: ResearchLoopState, draft_builder: Mock, publication_builder: Mock
) -> None:
    draft_builder.assert_called_once_with(state)
    publication_builder.assert_called_once_with(state, authors=None, catalog_ids=[], claims=None)


def _assert_dry_run_json(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    state: ResearchLoopState,
    draft_path: Path,
    json_path: Path,
) -> None:
    result = _run_cli(monkeypatch, _dry_run_argv(state, draft_path, json_path, "--result-json"))
    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "loop_id": state.loop_id,
        "draft_path": str(draft_path),
        "publication_path": str(json_path),
        "dry_run": True,
    }
    assert not draft_path.exists()
    assert not json_path.exists()


def _assert_dry_run_invalid_path(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    state: ResearchLoopState,
) -> None:
    invalid_json_path = tmp_path / "invalid-publication"
    invalid_json_path.mkdir()
    invalid_draft_path = tmp_path / "invalid.md"
    result = _run_cli(monkeypatch, _dry_run_argv(state, invalid_draft_path, invalid_json_path))
    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert not invalid_draft_path.exists()


def _assert_dry_run_rejects_store(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    state: ResearchLoopState,
    draft_path: Path,
    json_path: Path,
    client_factory: Mock,
    storage_client: Mock,
) -> None:
    result = _run_cli(
        monkeypatch,
        _dry_run_argv(state, draft_path, json_path, "--store", "--owner-id", "owner-7"),
    )
    captured = capsys.readouterr()
    assert result == 2
    assert captured.err == "Error: --store cannot be used with --dry-run\n"
    client_factory.assert_not_called()
    storage_client.upload_file_bytes.assert_not_called()
    storage_client.artifacts.register.assert_not_called()


def test_publish_dry_run_validates_without_writing_or_storing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    monkeypatch.chdir(tmp_path)
    draft_path = tmp_path / "exports" / "paper.md"
    json_path = tmp_path / "exports" / "publication.json"
    storage_client = Mock()
    client_factory = Mock(return_value=storage_client)
    monkeypatch.setattr("r4.client.Client", client_factory)
    draft_builder = Mock(wraps=generate_paper_draft)
    publication_builder = Mock(wraps=build_publication)
    monkeypatch.setattr("r4.research_loop.publish.generate_paper_draft", draft_builder)
    monkeypatch.setattr("r4.research_loop.publish.build_publication", publication_builder)

    _assert_dry_run_human(monkeypatch, capsys, state, draft_path, json_path)
    _assert_dry_run_builders(state, draft_builder, publication_builder)
    _assert_dry_run_json(monkeypatch, capsys, state, draft_path, json_path)
    _assert_dry_run_invalid_path(tmp_path, monkeypatch, capsys, state)
    _assert_dry_run_rejects_store(
        monkeypatch, capsys, state, draft_path, json_path, client_factory, storage_client
    )
    client_factory.assert_not_called()


def test_publish_second_write_failure_is_atomic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    draft_path.write_text("existing draft\n", encoding="utf-8")
    json_path.write_text("existing publication\n", encoding="utf-8")
    real_replace = research_cli.os.replace
    replacements = 0

    def fail_second_replace(src: str, dst: str) -> None:
        nonlocal replacements
        replacements += 1
        if replacements == 2:
            raise OSError("simulated JSON replace failure")
        real_replace(src, dst)

    monkeypatch.setattr(research_cli.os, "replace", fail_second_replace)

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
        ],
    )

    captured = capsys.readouterr()
    assert result != 0
    assert "could not write publication outputs" in captured.err
    assert "✓" not in captured.out + captured.err
    assert draft_path.read_text(encoding="utf-8") == "existing draft\n"
    assert json_path.read_text(encoding="utf-8") == "existing publication\n"
    assert not list(tmp_path.glob(".*.tmp"))


def _publish_json_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    loop_id: str,
    draft_path: Path,
    json_path: Path,
    *extra: str,
) -> dict[str, Any]:
    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(json_path),
            "--result-json",
            *extra,
        ],
    )
    captured = capsys.readouterr()
    assert result != 0
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["status"] == "error"
    assert payload["loop_id"] == loop_id
    assert "draft_path" not in payload
    assert "publication_path" not in payload
    return payload


def test_publish_result_json_reports_load_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"

    payload = _publish_json_failure(monkeypatch, capsys, "missing-loop", draft_path, json_path)

    assert payload == {
        "status": "error",
        "loop_id": "missing-loop",
        "error": "research loop 'missing-loop' not found in the local config home.",
    }
    assert not draft_path.exists()
    assert not json_path.exists()


def test_publish_result_json_reports_unreadable_loop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    state_path = Path(tmp_path) / "config" / "research_loops" / state.loop_id / "state.json"
    state_path.write_text(
        json.dumps({"loop_id": state.loop_id, "hypotheses": []}), encoding="utf-8"
    )
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"

    payload = _publish_json_failure(monkeypatch, capsys, state.loop_id, draft_path, json_path)

    assert payload["error"].startswith(f"could not load research loop '{state.loop_id}':")
    assert not draft_path.exists()
    assert not json_path.exists()


def test_publish_result_json_reports_construction_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    claims_path = tmp_path / "claims.json"
    claims_path.write_text(json.dumps([{"claim": "unsupported"}]), encoding="utf-8")
    payload = _publish_json_failure(
        monkeypatch,
        capsys,
        state.loop_id,
        draft_path,
        json_path,
        "--claims",
        str(claims_path),
    )

    assert payload["error"] == (
        "could not write publication outputs: publication claims must carry evidence"
    )
    assert not draft_path.exists()
    assert not json_path.exists()


@pytest.mark.parametrize(
    "failure",
    [OSError("simulated storage failure"), APIError("simulated storage failure", 500)],
)
def test_publish_result_json_reports_storage_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    failure: Exception,
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    client = Mock()
    client.upload_file_bytes.side_effect = failure
    monkeypatch.setattr("r4.client.Client", lambda: client)

    payload = _publish_json_failure(
        monkeypatch,
        capsys,
        state.loop_id,
        draft_path,
        json_path,
        "--store",
        "--owner-id",
        "owner-7",
    )

    assert payload["error"] == "could not write publication outputs: simulated storage failure"
    assert not draft_path.exists()
    assert not json_path.exists()


def test_publish_result_json_reports_output_failure_without_partial_exports(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "paper.md"
    json_path = tmp_path / "publication.json"
    draft_path.write_text("existing draft\n", encoding="utf-8")
    json_path.write_text("existing publication\n", encoding="utf-8")
    real_replace = research_cli.os.replace
    replacements = 0

    def fail_second_replace(src: str, dst: str) -> None:
        nonlocal replacements
        replacements += 1
        if replacements == 2:
            raise OSError("simulated JSON replace failure")
        real_replace(src, dst)

    monkeypatch.setattr(research_cli.os, "replace", fail_second_replace)
    payload = _publish_json_failure(monkeypatch, capsys, state.loop_id, draft_path, json_path)

    assert payload["error"] == (
        "could not write publication outputs: simulated JSON replace failure"
    )
    assert draft_path.read_text(encoding="utf-8") == "existing draft\n"
    assert json_path.read_text(encoding="utf-8") == "existing publication\n"
    assert not list(tmp_path.glob(".*.tmp"))
