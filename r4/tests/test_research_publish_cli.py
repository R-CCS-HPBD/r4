"""CLI coverage for local research-loop publication export (D-45)."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pytest

from r4 import cli
from r4._cli import research as research_cli
from r4.research_loop.publish import build_publication, generate_paper_draft, generate_report
from r4.research_loop.state import HypothesisStatus, ResearchLoopState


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
    assert client.artifacts.registrations == [
        (
            "result",
            f"publication draft {publication_id}",
            "owner-7",
            markdown_uri,
            {
                "project_id": local_record["project_id"],
                "metadata": {"publication_id": publication_id, "kind": "draft"},
            },
        ),
        (
            "result",
            f"publication record {publication_id}",
            "owner-7",
            record_uri,
            {
                "project_id": local_record["project_id"],
                "metadata": {"publication_id": publication_id, "kind": "record"},
            },
        ),
    ]


def _assert_publication_output_unchanged(path: Path, previous_content: bytes | None) -> None:
    assert path.exists() == (previous_content is not None)
    if previous_content is not None:
        assert path.read_bytes() == previous_content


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
