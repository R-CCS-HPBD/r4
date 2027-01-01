"""The bridge's project-knowledge verbs (next-shell parity, 2026-12-24).

Each fails on the code before ``knowledge_bridge.py``: the bridge answered
``unknown method`` for all five, so the next shell had no project knowledge
list, no graph list, no proposal inbox and no catalog preview.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from r4._cli.project_knowledge import _verify_result_json
from r4.companion.ui.bridge_server import (
    BRIDGE_RPC_NAMES,
    CompanionBridgeServer,
    _bridge_rpc_bindings,
)
from r4.companion.ui.knowledge_bridge import catalog_consistency, knowledge_readiness
from r4.companion.ui.rpc_concurrency import READ_RPCS

VERBS = (
    "knowledge.artifacts",
    "knowledge.graphs",
    "knowledge.graph_proposals",
    "knowledge.graph_decide",
    "catalog_read",
    # Second slice, 2026-12-25.
    "knowledge.verify",
    "knowledge.readiness",
    "catalog_stats",
    "catalog_consistency",
    "scientific_catalogs",
)


class _FakeKnowledge:
    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def list_artifacts(self, project_id: Any = None, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("list_artifacts", (project_id,), kwargs))
        return {"artifacts": [{"artifact_id": "fx-a1"}], "total": 1, "page": 1, "page_size": 50}

    def graphs(self, **kwargs: Any) -> list[dict[str, Any]]:
        self.calls.append(("graphs", (), kwargs))
        return [{"graph_id": "fx-g1", "name": "fx spine"}]

    def graph_proposals(self, graph_id: str, **kwargs: Any) -> list[dict[str, Any]]:
        self.calls.append(("graph_proposals", (graph_id,), kwargs))
        return [{"proposal_id": "fx-p1", "graph_id": graph_id, "status": "pending"}]

    def graph_decide(self, proposal_id: str, *, approved: bool) -> dict[str, Any]:
        self.calls.append(("graph_decide", (proposal_id,), {"approved": approved}))
        return {"proposal_id": proposal_id, "status": "approved" if approved else "rejected"}

    def verify(self, project_id: str, question: str) -> dict[str, Any]:
        self.calls.append(("verify", (project_id, question), {}))
        return {"answered": True, "answer": "fx", "confidence": 0.5, "evidence": []}

    def readiness(self, project_id: str) -> dict[str, Any]:
        self.calls.append(("readiness", (project_id,), {}))
        return {"project_id": project_id, "readiness_level": "not_ready"}

    def reconcile_project(self, project_id: str, *, sample: int) -> dict[str, Any]:
        self.calls.append(("reconcile_project", (project_id,), {"sample": sample}))
        return {"project_id": project_id, "counts": {"COMPLETE": 1}}


class _FakeCatalog:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def read(self, s3_key: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append((s3_key, kwargs))
        return {"s3_key": s3_key, "text": "fx text", "total_size": 7, "length": 7}

    def stats(self) -> dict[str, Any]:
        self.calls.append(("stats", {}))
        return {"object_count": 3, "states": {"ready": 3}, "modalities": {"text": 3}}


def _bridge() -> tuple[dict[str, Any], _FakeKnowledge, _FakeCatalog]:
    knowledge = _FakeKnowledge()
    catalog = _FakeCatalog()
    client = SimpleNamespace(
        config=SimpleNamespace(project_id="fx-project"),
        knowledge=knowledge,
        data_catalog=catalog,
        list_scientific_catalogs=lambda *, project_id=None: {"catalogs": [{"project": project_id}]},
    )
    bridge = CompanionBridgeServer(client=client, store=SimpleNamespace())
    # The verbs read the session's client; no session is opened here.
    bridge._session = SimpleNamespace(client=client)  # type: ignore[assignment]
    return _bridge_rpc_bindings(bridge), knowledge, catalog


def test_the_verbs_are_served_and_classified() -> None:
    bindings, _knowledge, _catalog = _bridge()
    for verb in VERBS:
        assert verb in bindings
        assert verb in BRIDGE_RPC_NAMES
    # Reads never queue behind a turn; the decision is a write.
    assert {v for v in VERBS if v in READ_RPCS} == set(VERBS) - {"knowledge.graph_decide"}


def test_artifacts_lists_the_configured_project_with_bounded_paging() -> None:
    bindings, knowledge, _catalog = _bridge()
    reply = bindings["knowledge.artifacts"]({"page_size": 5000, "kind": " paper "})
    assert reply["artifacts"] == [{"artifact_id": "fx-a1"}]
    name, args, kwargs = knowledge.calls[-1]
    assert (name, args) == ("list_artifacts", ("fx-project",))
    assert kwargs == {"graph_id": None, "kind": "paper", "status": None, "page": 1, "page_size": 50}
    bindings["knowledge.artifacts"]({"project_id": "fx-other", "page": 2, "page_size": 10})
    assert knowledge.calls[-1][1] == ("fx-other",)
    assert knowledge.calls[-1][2]["page"] == 2
    assert knowledge.calls[-1][2]["page_size"] == 10


def test_graphs_are_the_active_graphs_of_the_project() -> None:
    bindings, knowledge, _catalog = _bridge()
    assert bindings["knowledge.graphs"]({}) == {
        "graphs": [{"graph_id": "fx-g1", "name": "fx spine"}]
    }
    assert knowledge.calls[-1][2] == {
        "project_id": "fx-project",
        "status": "active",
        "query": None,
        "limit": 200,
    }


def test_proposals_are_the_pending_ones_of_one_graph() -> None:
    bindings, knowledge, _catalog = _bridge()
    reply = bindings["knowledge.graph_proposals"]({"graph_id": "fx-g1"})
    assert reply["graph_id"] == "fx-g1"
    assert reply["proposals"][0]["proposal_id"] == "fx-p1"
    assert knowledge.calls[-1] == (
        "graph_proposals",
        ("fx-g1",),
        {"status": "pending", "limit": 100},
    )
    with pytest.raises(ValueError, match="graph_id is required"):
        bindings["knowledge.graph_proposals"]({})


@pytest.mark.parametrize("approved", [True, False])
def test_decide_records_the_decision_given(approved: bool) -> None:
    bindings, knowledge, _catalog = _bridge()
    reply = bindings["knowledge.graph_decide"]({"proposal_id": "fx-p1", "approved": approved})
    assert reply["status"] == ("approved" if approved else "rejected")
    assert knowledge.calls[-1] == ("graph_decide", ("fx-p1",), {"approved": approved})


@pytest.mark.parametrize(
    "params",
    [
        {"proposal_id": "fx-p1"},
        {"proposal_id": "fx-p1", "approved": "yes"},
        {"proposal_id": "fx-p1", "approved": 1},
    ],
)
def test_decide_refuses_a_missing_or_mistyped_answer(params: dict[str, Any]) -> None:
    """A decision is never guessed: no default approves a proposal."""
    bindings, knowledge, _catalog = _bridge()
    with pytest.raises(ValueError, match="approved must be true or false"):
        bindings["knowledge.graph_decide"](params)
    assert knowledge.calls == []


def test_decide_needs_a_proposal() -> None:
    bindings, knowledge, _catalog = _bridge()
    with pytest.raises(ValueError, match="proposal_id is required"):
        bindings["knowledge.graph_decide"]({"approved": True})
    assert knowledge.calls == []


def test_catalog_read_is_a_bounded_preview() -> None:
    bindings, _knowledge, catalog = _bridge()
    assert bindings["catalog_read"]({"s3_key": "fx-project/reads/a.txt"})["text"] == "fx text"
    assert catalog.calls[-1] == ("fx-project/reads/a.txt", {"offset": 0, "length": 2048})
    bindings["catalog_read"]({"s3_key": "fx-project/reads/a.txt", "length": 10_000_000})
    assert catalog.calls[-1][1]["length"] == 2048
    with pytest.raises(ValueError, match="s3_key is required"):
        bindings["catalog_read"]({})


# ── second slice (2026-12-25): a question, the readiness, the catalog's state ──


def test_verify_asks_the_project_and_refuses_what_it_would_have_to_cut() -> None:
    bindings, knowledge, _catalog = _bridge()
    assert bindings["knowledge.verify"]({"question": " what is measured? "})["answer"] == "fx"
    assert knowledge.calls[-1] == ("verify", ("fx-project", "what is measured?"), {})
    with pytest.raises(ValueError, match="question is required"):
        bindings["knowledge.verify"]({"question": "  "})
    with pytest.raises(ValueError, match="longer than 2000"):
        bindings["knowledge.verify"]({"question": "x" * 2001})
    assert len(knowledge.calls) == 1


def test_readiness_is_of_the_named_project_else_the_configured_one() -> None:
    bindings, knowledge, _catalog = _bridge()
    bindings["knowledge.readiness"]({})
    bindings["knowledge.readiness"]({"project_id": "fx-other"})
    assert [args for name, args, _ in knowledge.calls] == [("fx-project",), ("fx-other",)]


def test_consistency_is_sampled_within_bounds() -> None:
    bindings, knowledge, _catalog = _bridge()
    bindings["catalog_consistency"]({"sample": 100_000})
    assert knowledge.calls[-1] == ("reconcile_project", ("fx-project",), {"sample": 100})
    bindings["catalog_consistency"]({"sample": 5})
    assert knowledge.calls[-1][2] == {"sample": 5}


def test_a_project_is_required_where_the_server_needs_one() -> None:
    client = SimpleNamespace(config=SimpleNamespace(project_id=""), knowledge=_FakeKnowledge())
    for verb in (knowledge_readiness, catalog_consistency):
        with pytest.raises(ValueError, match="no active project"):
            verb(client, {})
    assert client.knowledge.calls == []


def test_stats_and_registered_catalogs_are_the_clients_own_reads() -> None:
    bindings, _knowledge, _catalog = _bridge()
    assert bindings["catalog_stats"]({})["object_count"] == 3
    assert bindings["scientific_catalogs"]({}) == {"catalogs": [{"project": "fx-project"}]}


def test_the_cli_answer_says_when_it_could_not_answer() -> None:
    """``project verify --json`` said ``answered: true`` whatever came back."""
    answer = SimpleNamespace(
        answer="not enough", confidence=0.0, answered=False, missing_info=["fx data"], evidence=[]
    )
    payload = _verify_result_json("q", answer)
    assert payload["answered"] is False
    assert payload["missing_info"] == ["fx data"]
