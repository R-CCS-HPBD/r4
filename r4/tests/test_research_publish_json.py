"""Machine-readable output for local research-loop publication export (D-45)."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest

from r4 import cli
from r4.research_loop.publish import generate_paper_draft
from r4.research_loop.state import ResearchLoopState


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


def test_publish_result_json_reports_export_paths(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "exports" / "paper.md"
    publication_path = tmp_path / "exports" / "publication.json"

    result = _run_cli(
        monkeypatch,
        [
            "research",
            "publish",
            state.loop_id,
            "--draft",
            str(draft_path),
            "--json",
            str(publication_path),
            "--result-json",
        ],
    )

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "loop_id": state.loop_id,
        "draft_path": str(draft_path),
        "publication_path": str(publication_path),
    }
    assert "✓" not in captured.out
    assert draft_path.is_file()
    assert publication_path.is_file()
    assert draft_path.read_text(encoding="utf-8") == generate_paper_draft(state)
    saved: dict[str, Any] = json.loads(publication_path.read_text(encoding="utf-8"))
    assert saved["id"] == f"pub-{state.loop_id}"


def test_publish_store_result_json_reports_artifact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "exports" / "paper.md"
    publication_path = tmp_path / "exports" / "publication.json"
    artifact_id = "art-stored-export"
    client = Mock()
    client.upload_file_bytes.return_value = {"uri": "s3://bucket/publications/pub-local-export.md"}
    client.artifacts.register.return_value = {"artifact_id": artifact_id}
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
            str(publication_path),
            "--store",
            "--owner-id",
            "owner-7",
            "--result-json",
        ],
    )

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == {
        "loop_id": state.loop_id,
        "draft_path": str(draft_path),
        "publication_path": str(publication_path),
        "artifact_id": artifact_id,
        "content_uri": "s3://bucket/publications/pub-local-export.md",
    }
    saved: dict[str, Any] = json.loads(publication_path.read_text(encoding="utf-8"))
    assert saved["artifact_id"] == artifact_id


def test_publish_store_result_json_reports_content_uri(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("R4_CONFIG_HOME", str(tmp_path / "config"))
    state = _save_populated_loop()
    draft_path = tmp_path / "exports" / "paper.md"
    publication_path = tmp_path / "exports" / "publication.json"
    artifact_id = "art-stored-export"
    content_uri = "s3://bucket/publications/pub-local-export.md"
    client = Mock()
    client.upload_file_bytes.return_value = {"uri": content_uri}
    client.artifacts.register.return_value = {"artifact_id": artifact_id}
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
            str(publication_path),
            "--store",
            "--owner-id",
            "owner-7",
            "--result-json",
        ],
    )

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["artifact_id"] == artifact_id
    assert payload["content_uri"] == content_uri
    saved: dict[str, Any] = json.loads(publication_path.read_text(encoding="utf-8"))
    assert saved["artifact_id"] == artifact_id
    assert saved["content_uri"] == payload["content_uri"] == content_uri
