"""Project knowledge and catalog reads, and the proposal decision, on the bridge.

Next-shell parity wave, 2026-12-24 (audit rows K1, K4, K5, C3): the classic
console read these through a Python subprocess per call
(``packages/r4-tui-v3/src/adapters/r4-cli.ts`` ``KNOWLEDGE_SCRIPT``); the next
shell asks the bridge. Each verb is a thin call of the client the session
already holds; nothing is stored here.

- ``knowledge.artifacts``: the project's knowledge artifacts
  (``client.knowledge.list_artifacts``).
- ``knowledge.graphs``: the registered knowledge graphs
  (``client.knowledge.graphs``).
- ``knowledge.graph_proposals``: an agent's proposals to extend one graph
  (``client.knowledge.graph_proposals``; ``pending`` unless asked).
- ``knowledge.graph_decide``: the person's approval or rejection of one
  proposal (``client.knowledge.graph_decide``). The console asks first; the
  client sends it as a person's act (ADR-084 D-3), never as the agent's.
- ``catalog_read``: a byte-bounded preview of one catalog asset
  (``client.data_catalog.read``).

Second slice, 2026-12-25 (audit rows K2, K7, C4, C5):

- ``knowledge.verify``: a question answered from the project's knowledge on
  the server, with evidence and confidence (``client.knowledge.verify``). It
  asks; it records no verification report.
- ``knowledge.readiness``: the server's readiness assessment
  (``client.knowledge.readiness``).
- ``catalog_stats``: how many catalog assets, by state and modality
  (``client.data_catalog.stats``).
- ``catalog_consistency``: the server's plane reconciler. It scans the whole
  project, so the console asks only when the person does
  (``client.knowledge.reconcile_project``).
- ``scientific_catalogs``: the registered catalogs, the rows of
  ``r4 catalog list`` (``client.list_scientific_catalogs``).
"""

from __future__ import annotations

from typing import Any, Optional

ARTIFACT_PAGE_SIZE = 50
ARTIFACT_PAGE_SIZE_MAX = 100
GRAPH_LIMIT = 200
PROPOSAL_LIMIT = 100
PREVIEW_BYTES = 2048
PREVIEW_BYTES_MAX = 65536
CONSISTENCY_SAMPLE = 100
CONSISTENCY_SAMPLE_MAX = 500
QUESTION_MAX = 2000


def _text(params: dict[str, Any], key: str) -> Optional[str]:
    """A non-empty string parameter, else None."""
    value = params.get(key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def _required(params: dict[str, Any], key: str) -> str:
    value = _text(params, key)
    if value is None:
        raise ValueError(f"{key} is required")
    return value


def _bounded(params: dict[str, Any], key: str, default: int, top: int) -> int:
    """An integer parameter within ``1..top``; anything else is the default."""
    value = params.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value if 1 <= value <= top else default


def _project_id(client: Any, params: dict[str, Any]) -> Optional[str]:
    """The project named by the caller, else the client's own."""
    explicit = _text(params, "project_id")
    if explicit is not None:
        return explicit
    project_id = getattr(getattr(client, "config", None), "project_id", None)
    return project_id if isinstance(project_id, str) and project_id.strip() else None


def knowledge_artifacts(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """``{artifacts, total, page, page_size}`` of the project, newest first."""
    reply: dict[str, Any] = client.knowledge.list_artifacts(
        _project_id(client, params),
        graph_id=_text(params, "graph_id"),
        kind=_text(params, "kind"),
        status=_text(params, "status"),
        page=_bounded(params, "page", 1, 10_000),
        page_size=_bounded(params, "page_size", ARTIFACT_PAGE_SIZE, ARTIFACT_PAGE_SIZE_MAX),
    )
    return reply


def knowledge_graphs(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """``{graphs}``: the active graphs the caller may read."""
    graphs = client.knowledge.graphs(
        project_id=_project_id(client, params),
        status=_text(params, "status") or "active",
        query=_text(params, "q"),
        limit=_bounded(params, "limit", GRAPH_LIMIT, GRAPH_LIMIT),
    )
    return {"graphs": graphs}


def knowledge_graph_proposals(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """``{graph_id, proposals}``: the pending proposals unless a status is named."""
    graph_id = _required(params, "graph_id")
    proposals = client.knowledge.graph_proposals(
        graph_id,
        status=_text(params, "status") or "pending",
        limit=_bounded(params, "limit", PROPOSAL_LIMIT, PROPOSAL_LIMIT),
    )
    return {"graph_id": graph_id, "proposals": proposals}


def knowledge_graph_decide(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """Record the person's decision. ``approved`` must be a boolean: a
    missing or mistyped value is refused, never read as an approval."""
    proposal_id = _required(params, "proposal_id")
    approved = params.get("approved")
    if not isinstance(approved, bool):
        raise ValueError("approved must be true or false")
    reply: dict[str, Any] = client.knowledge.graph_decide(proposal_id, approved=approved)
    return reply


def catalog_read(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """The first bytes of one asset (``PREVIEW_BYTES`` unless asked, capped)."""
    reply: dict[str, Any] = client.data_catalog.read(
        _required(params, "s3_key"),
        offset=0,
        length=_bounded(params, "length", PREVIEW_BYTES, PREVIEW_BYTES_MAX),
    )
    return reply


def _required_project(client: Any, params: dict[str, Any]) -> str:
    project_id = _project_id(client, params)
    if project_id is None:
        raise ValueError("project_id is required (no active project)")
    return project_id


def knowledge_verify(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """``{answered, answer, confidence, evidence, missing_info}``. A question
    over ``QUESTION_MAX`` characters is refused, never cut."""
    question = _required(params, "question")
    if len(question) > QUESTION_MAX:
        raise ValueError(f"question is longer than {QUESTION_MAX} characters")
    reply: dict[str, Any] = client.knowledge.verify(_required_project(client, params), question)
    return reply


def knowledge_readiness(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """The level, the checks, the blockers and the approval of one project."""
    reply: dict[str, Any] = client.knowledge.readiness(_required_project(client, params))
    return reply


def catalog_stats(client: Any, _params: dict[str, Any]) -> dict[str, Any]:
    """``{object_count, states, modalities}`` of the configured project."""
    reply: dict[str, Any] = client.data_catalog.stats()
    return reply


def catalog_consistency(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """The reconciler's counts, and the first ``sample`` assets by state."""
    reply: dict[str, Any] = client.knowledge.reconcile_project(
        _required_project(client, params),
        sample=_bounded(params, "sample", CONSISTENCY_SAMPLE, CONSISTENCY_SAMPLE_MAX),
    )
    return reply


def scientific_catalogs(client: Any, params: dict[str, Any]) -> dict[str, Any]:
    """``{catalogs}``: the active registered catalogs of the project."""
    reply: dict[str, Any] = client.list_scientific_catalogs(project_id=_project_id(client, params))
    return reply


class KnowledgeBridgeMixin:
    """The verbs above on the companion bridge (the session's client)."""

    def _knowledge_client(self) -> Any:
        return self.session.client  # type: ignore[attr-defined]

    def knowledge_artifacts(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_artifacts(self._knowledge_client(), params)

    def knowledge_graphs(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_graphs(self._knowledge_client(), params)

    def knowledge_graph_proposals(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_graph_proposals(self._knowledge_client(), params)

    def knowledge_graph_decide(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_graph_decide(self._knowledge_client(), params)

    def catalog_read(self, params: dict[str, Any]) -> dict[str, Any]:
        return catalog_read(self._knowledge_client(), params)

    def knowledge_verify(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_verify(self._knowledge_client(), params)

    def knowledge_readiness(self, params: dict[str, Any]) -> dict[str, Any]:
        return knowledge_readiness(self._knowledge_client(), params)

    def catalog_stats(self, params: dict[str, Any]) -> dict[str, Any]:
        return catalog_stats(self._knowledge_client(), params)

    def catalog_consistency(self, params: dict[str, Any]) -> dict[str, Any]:
        return catalog_consistency(self._knowledge_client(), params)

    def scientific_catalogs(self, params: dict[str, Any]) -> dict[str, Any]:
        return scientific_catalogs(self._knowledge_client(), params)


__all__ = [
    "KnowledgeBridgeMixin",
    "catalog_consistency",
    "catalog_read",
    "catalog_stats",
    "knowledge_artifacts",
    "knowledge_graph_decide",
    "knowledge_graph_proposals",
    "knowledge_graphs",
    "knowledge_readiness",
    "knowledge_verify",
    "scientific_catalogs",
]
