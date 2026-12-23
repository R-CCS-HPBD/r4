"""ADR-128 D-1: client surfaces name the UMRS knowledge service."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import Mock, call

from r4._cli import diagnostics, explain, onboard
from r4.rag import RAGClient


def _assert_knowledge_language(text: str) -> None:
    assert "UMRS knowledge service" in text
    assert "RAG service" not in text


def _check_diagnostics(monkeypatch) -> None:
    stats_client = SimpleNamespace(
        _api_prefix="/gw",
        get=Mock(return_value={"documents": 2, "embedding_model": "model", "embedding_dim": 8}),
    )
    monkeypatch.setattr("r4.client.Client", lambda config: stats_client)
    config = SimpleNamespace(project_id="project-1")

    assert diagnostics.check_rag(config)["documents"] == 2
    assert diagnostics.check_embedding(config)["ok"] is True
    for probe in (diagnostics.check_rag, diagnostics.check_embedding):
        _assert_knowledge_language(probe.__doc__ or "")
    assert stats_client.get.call_args_list == [
        call(
            "/gw/rag/stats",
            params={"project_id": "project-1"},
            timeout=diagnostics._PROBE_TIMEOUT_SEC,
        ),
        call(
            "/gw/rag/stats",
            params={"project_id": "project-1"},
            timeout=diagnostics._PROBE_TIMEOUT_SEC,
        ),
    ]


def _check_error_explanation() -> None:
    cause, _remediation = explain._EXPLANATIONS["rag.unavailable"]
    assert cause == "The UMRS knowledge service is not available."
    _assert_knowledge_language(cause)


def _check_onboarding(capsys) -> None:
    reachable = SimpleNamespace(_api_prefix="/gw", get=Mock(return_value={"documents": 3}))
    onboard._check_rag_readiness(reachable, "project-1")
    assert capsys.readouterr().out == "  ✓ UMRS knowledge service reachable (3 docs indexed)\n"
    reachable.get.assert_called_once_with("/gw/rag/stats", params={"project_id": "project-1"})

    unreachable = SimpleNamespace(_api_prefix="/gw", get=Mock(side_effect=RuntimeError("offline")))
    onboard._check_rag_readiness(unreachable, "project-1")
    assert capsys.readouterr().out == (
        "  – UMRS knowledge service not reachable (may not be deployed yet)\n"
    )
    unreachable.get.assert_called_once_with("/gw/rag/stats", params={"project_id": "project-1"})


def _check_rag_overview() -> None:
    overview = RAGClient.__doc__ or ""
    _assert_knowledge_language(overview)
    assert "RAG indexing and retrieval" in overview


def test_client_surfaces_name_umrs_knowledge_service(monkeypatch, capsys) -> None:
    """Terminology changes leave the existing offline-probe contracts intact."""
    _check_diagnostics(monkeypatch)
    _check_error_explanation()
    _check_onboarding(capsys)
    _check_rag_overview()
