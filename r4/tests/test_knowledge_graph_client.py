"""KnowledgeClient multi-graph surface tests (0069 registry/proposals)."""

from __future__ import annotations

from typing import Any

import pytest

from r4.knowledge import KnowledgeClient


class _FakeInnerClient:
    """Records calls; returns canned payloads."""

    _api_prefix = "/gw"

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.next: Any = {}

    def _record(self, method: str, url: str, **kwargs: Any) -> Any:
        self.calls.append({"method": method, "url": url, **kwargs})
        return self.next

    def get(self, url: str, **kwargs: Any) -> Any:
        return self._record("GET", url, **kwargs)

    def post(self, url: str, json: Any = None, **kwargs: Any) -> Any:
        return self._record("POST", url, json=json, **kwargs)

    def patch(self, url: str, json: Any = None, **kwargs: Any) -> Any:
        return self._record("PATCH", url, json=json, **kwargs)


def _knowledge() -> tuple[KnowledgeClient, _FakeInnerClient]:
    inner = _FakeInnerClient()
    return KnowledgeClient(inner), inner


class TestGraphRegistryMethods:
    def test_graph_list_params(self):
        knowledge, inner = _knowledge()
        inner.next = {"graphs": [{"graph_id": "g-1"}], "total": 1}
        graphs = knowledge.graphs(project_id="proj-a", query="fwi")
        assert graphs == [{"graph_id": "g-1"}]
        call = inner.calls[0]
        assert call["url"] == "/gw/knowledge/graphs"
        assert call["params"]["project_id"] == "proj-a"
        assert call["params"]["q"] == "fwi"
        assert call["params"]["status"] == "active"

    def test_graph_schema_is_a_single_read_returning_the_server_payload(self):
        knowledge, inner = _knowledge()
        payload = {
            "graph_id": "g-a",
            "ontology": {"ontology_id": "onto-a", "version": "1"},
            "schema": {"classes": [{"name": "Experiment"}], "relations": []},
        }
        inner.next = payload

        assert knowledge.graph_schema("g-a") is payload
        assert inner.calls == [{"method": "GET", "url": "/gw/knowledge/graphs/g-a/schema"}]

    @pytest.mark.parametrize(
        ("method_name", "args", "collection"),
        [
            ("graphs", (), "graphs"),
            ("graph_proposals", ("g-1",), "proposals"),
        ],
    )
    @pytest.mark.parametrize("shape", ["payload", "collection", "entry"])
    def test_collection_rejects_malformed_shapes(self, method_name, args, collection, shape):
        knowledge, inner = _knowledge()
        payloads = {
            "payload": "not an object",
            "collection": {collection: "not a list"},
            "entry": {collection: [{"id": "valid"}, "not an object"]},
        }
        inner.next = payloads[shape]

        with pytest.raises(ValueError, match=rf"malformed {collection}"):
            getattr(knowledge, method_name)(*args)

    @pytest.mark.parametrize(
        ("method_name", "args", "collection"),
        [
            ("graphs", (), "graphs"),
            ("graph_proposals", ("g-1",), "proposals"),
        ],
    )
    @pytest.mark.parametrize(
        "rows",
        [
            pytest.param([], id="empty"),
            pytest.param([{"id": "row-1"}, {"name": "row-2"}], id="populated"),
        ],
    )
    def test_collection_returns_valid_rows_unchanged(self, method_name, args, collection, rows):
        knowledge, inner = _knowledge()
        inner.next = {collection: rows}

        assert getattr(knowledge, method_name)(*args) == rows

    def test_graph_create_body(self):
        knowledge, inner = _knowledge()
        inner.next = {"graph_id": "g-new"}
        knowledge.graph_create(
            "experiment-history",
            description="Experiments",
            project_id="proj-a",
            kind="experiment",
        )
        call = inner.calls[0]
        assert call["method"] == "POST"
        assert call["url"] == "/gw/knowledge/graphs"
        assert call["json"]["name"] == "experiment-history"
        assert call["json"]["kind"] == "experiment"

    def test_graph_archive_is_patch_status(self):
        knowledge, inner = _knowledge()
        inner.next = {"graph_id": "g-1", "status": "archived"}
        result = knowledge.graph_archive("g-1")
        assert result["status"] == "archived"
        call = inner.calls[0]
        assert call["method"] == "PATCH"
        assert call["url"] == "/gw/knowledge/graphs/g-1"
        assert call["json"] == {"status": "archived"}


def test_graph_neighbors_reads_server_route():
    knowledge, inner = _knowledge()
    payload = {
        "graph_id": "g-1",
        "node_id": "n-1",
        "neighbors": [],
        "offset": 0,
        "limit": 50,
    }
    inner.next = payload

    result = knowledge.graph_neighbors("g-1", "n-1")

    assert result is payload
    assert inner.calls == [
        {
            "method": "GET",
            "url": "/gw/knowledge/graphs/g-1/neighbors",
            "params": {"node_id": "n-1"},
        }
    ]


def test_graph_neighbors_forwards_collapse():
    knowledge, inner = _knowledge()

    knowledge.graph_neighbors("g-1", "n-1", collapse="edge")

    assert inner.calls[0]["params"] == {"node_id": "n-1", "collapse": "edge"}


def test_graph_node_reads_server_route():
    knowledge, inner = _knowledge()
    payload = {"graph_id": "g-1", "node": {"id": "n/1"}, "edges": {}}
    inner.next = payload

    assert knowledge.graph_node("g-1", "n/1", rels=["a", "b"]) is payload
    assert inner.calls == [
        {
            "method": "GET",
            "url": "/gw/knowledge/graphs/g-1/nodes/n%2F1",
            "params": {"rels": "a,b"},
        }
    ]


def test_graph_node_omits_empty_relation_filter():
    knowledge, inner = _knowledge()

    knowledge.graph_node("g-1", "n-1")

    assert inner.calls == [{"method": "GET", "url": "/gw/knowledge/graphs/g-1/nodes/n-1"}]


def test_graph_neighbors_forwards_only_supplied_filters():
    knowledge, inner = _knowledge()
    inner.next = {"neighbors": [], "offset": 0, "limit": 25}

    knowledge.graph_neighbors(
        "g-1",
        "n-1",
        rel="depends",
        direction="outgoing",
        node_type="concept",
        offset=0,
        limit=25,
    )

    assert inner.calls[0]["params"] == {
        "node_id": "n-1",
        "rel": "depends",
        "direction": "outgoing",
        "node_type": "concept",
        "offset": 0,
        "limit": 25,
    }


def test_graph_find_posts_only_supplied_filters_and_returns_payload():
    knowledge, inner = _knowledge()
    payload = {"graph_id": "g-1", "rows": [], "total": 0}
    inner.next = payload
    where = [{"attribute": "r4:frameRate", "name": "eq", "value": 30}]

    assert (
        knowledge.graph_find("g-1", q="needle", node_type="concept", where=where, limit=5)
        is payload
    )
    assert inner.calls == [
        {
            "method": "POST",
            "url": "/gw/knowledge/graphs/g-1/find",
            "json": {"q": "needle", "node_type": "concept", "where": where, "limit": 5},
        }
    ]


def test_graph_find_omits_optional_body_fields():
    knowledge, inner = _knowledge()
    inner.next = {"rows": []}

    knowledge.graph_find("g-1", q="needle")

    assert inner.calls[0]["json"] == {"q": "needle"}


def test_graph_find_forwards_cursor_columns_and_related_filters():
    knowledge, inner = _knowledge()
    payload = {"rows": [{"id": "n-1"}], "next_cursor": "next-page"}
    inner.next = payload
    where = [{"attribute": "r4:score", "name": "gte", "value": 0.5}]
    related = {"node": "n-2", "rel": "supports", "direction": "incoming"}

    result = knowledge.graph_find(
        "g-1",
        class_name="r4:Dataset",
        q="needle",
        node_type="concept",
        where=where,
        related=related,
        cols=["id", "label", "r4:score"],
        sort="-r4:score",
        include_invalidated=True,
        limit=5,
        cursor="opaque-cursor",
    )

    assert result is payload
    assert inner.calls == [
        {
            "method": "POST",
            "url": "/gw/knowledge/graphs/g-1/find",
            "json": {
                "class_name": "r4:Dataset",
                "q": "needle",
                "node_type": "concept",
                "where": where,
                "related": related,
                "cols": ["id", "label", "r4:score"],
                "sort": "-r4:score",
                "include_invalidated": True,
                "limit": 5,
                "cursor": "opaque-cursor",
            },
        }
    ]


def test_graph_path_reads_server_route_and_forwards_all_filters():
    knowledge, inner = _knowledge()
    payload = {"found": True, "depth": 1, "paths": [{"nodes": [], "edges": []}]}
    inner.next = payload

    assert (
        knowledge.graph_path(
            "g-1",
            "a",
            "b",
            rels="supports,depends_on",
            direction="incoming",
            max_depth=3,
        )
        is payload
    )
    assert inner.calls == [
        {
            "method": "GET",
            "url": "/gw/knowledge/graphs/g-1/path",
            "params": {
                "a": "a",
                "b": "b",
                "rels": "supports,depends_on",
                "direction": "incoming",
                "max_depth": 3,
            },
        }
    ]


def test_graph_path_omits_unsupplied_relation_filter():
    knowledge, inner = _knowledge()
    inner.next = {"paths": []}

    knowledge.graph_path("g-1", "a", "b")

    assert inner.calls[0]["params"] == {
        "a": "a",
        "b": "b",
        "direction": "both",
        "max_depth": 4,
    }


@pytest.mark.parametrize("payload", [[], "not an object", 7])
def test_graph_path_rejects_a_non_object_payload(payload):
    knowledge, inner = _knowledge()
    inner.next = payload

    with pytest.raises(ValueError, match="malformed graph path response"):
        knowledge.graph_path("g-1", "a", "b")


class TestGraphMethods:
    @pytest.mark.parametrize("payload", [[], "not an object", 7])
    def test_graph_content_rejects_a_non_object_payload(self, payload):
        knowledge, inner = _knowledge()
        inner.next = payload

        with pytest.raises(ValueError, match="malformed graph content"):
            knowledge.graph_content("g-1")

    def test_graph_content_returns_valid_payload_unchanged(self):
        knowledge, inner = _knowledge()
        payload = {"nodes": [{"id": "n-1"}], "edges": []}
        inner.next = payload

        assert knowledge.graph_content("g-1") is payload
        call = inner.calls[0]
        assert call["url"] == "/gw/knowledge/graphs/g-1/content"
        assert call["params"] == {"node_limit": 200, "edge_limit": 400}


@pytest.mark.parametrize(
    ("method_name", "args", "description"),
    [
        ("graph_content", ("g-1",), "graph content"),
        ("graph_path", ("g-1", "a", "b"), "graph path"),
        ("graph_find", ("g-1",), "graph find"),
        ("graph_lineage", ("g-1", "n-1"), "graph lineage"),
        ("graph_runs", ("g-1", "run-1"), "graph runs"),
    ],
)
@pytest.mark.parametrize("payload", [[], "not-an-object", 7])
def test_bounded_graph_reads_reject_non_object_payloads(method_name, args, description, payload):
    knowledge, inner = _knowledge()
    inner.next = payload

    with pytest.raises(
        ValueError,
        match=rf"malformed {description} response: payload must be an object",
    ):
        getattr(knowledge, method_name)(*args)


@pytest.mark.parametrize(
    ("method_name", "args", "description"),
    [
        ("graph_node", ("g-1", "n-1"), "graph node"),
        ("graph_neighbors", ("g-1", "n-1"), "graph neighbors"),
    ],
)
@pytest.mark.parametrize("payload", [[], "not-an-object", 7])
def test_graph_node_and_neighbors_reject_non_object_payloads(
    method_name, args, description, payload
):
    knowledge, inner = _knowledge()
    inner.next = payload

    with pytest.raises(
        ValueError,
        match=rf"malformed {description} response: payload must be an object",
    ):
        getattr(knowledge, method_name)(*args)


def test_graph_claims_reads_claims():
    knowledge, inner = _knowledge()
    inner.next = {"claims": [{"claim_id": "c-1", "statement": "A finding"}]}

    claims = knowledge.graph_claims("g-1", status="current", kind="finding", valid=False, limit=7)

    assert claims == [{"claim_id": "c-1", "statement": "A finding"}]
    assert inner.calls == [
        {
            "method": "GET",
            "url": "/gw/knowledge/graphs/g-1/claims",
            "params": {
                "status": "current",
                "kind": "finding",
                "valid": "false",
                "limit": 7,
            },
        }
    ]

    knowledge.graph_claims("g-1")
    assert inner.calls[1]["params"] == {}


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        pytest.param(
            ["not", "an", "object"],
            "malformed claims response: payload must be an object",
            id="non-object-payload",
        ),
        pytest.param(
            {"claims": "not-a-list"},
            "malformed claims response: claims must be a list of objects",
            id="non-list-claims",
        ),
        pytest.param(
            {"claims": [{"claim_id": "c-1"}, "not-an-object"]},
            "malformed claims response: claims[1] must be an object",
            id="scalar-second-row",
        ),
    ],
)
def test_graph_claims_rejects_malformed_claim_rows(payload: Any, message: str):
    knowledge, inner = _knowledge()
    inner.next = payload

    with pytest.raises(ValueError) as exc_info:
        knowledge.graph_claims("g-1")

    assert str(exc_info.value) == message


def test_graph_claims_forwards_subject_filter():
    knowledge, inner = _knowledge()
    inner.next = {"claims": []}

    knowledge.graph_claims("g-1", subject="node-7")

    assert inner.calls[0]["url"] == "/gw/knowledge/graphs/g-1/claims"
    assert inner.calls[0]["params"] == {"subject": "node-7"}

    knowledge.graph_claims("g-1")
    assert inner.calls[1]["params"] == {}


class TestProposalMethods:
    def test_propose_carries_session(self):
        knowledge, inner = _knowledge()
        knowledge.session_id = "s-1"
        inner.next = {"proposal_id": "gp-1", "status": "pending"}
        knowledge.graph_propose(
            "g-1",
            reason="missing X",
            source_artifacts=["a.json"],
            proposed_operations=[{"op": "ingest"}],
        )
        call = inner.calls[0]
        assert call["url"] == "/gw/knowledge/graphs/g-1/proposals"
        assert call["json"]["session_id"] == "s-1"
        assert call["json"]["missing_information"] == []

    def test_decide_body(self):
        knowledge, inner = _knowledge()
        inner.next = {"proposal_id": "gp-1", "status": "approved"}
        knowledge.graph_decide("gp-1", approved=True)
        call = inner.calls[0]
        assert call["url"] == "/gw/knowledge/proposals/gp-1/decision"
        assert call["json"] == {"approved": True}


class TestQueryConstraintsAndHeaders:
    def test_query_graph_constraints_become_csv_params(self):
        knowledge, inner = _knowledge()
        inner.next = {"query": {}}
        knowledge.query(
            "FWI?",
            project_id="proj-a",
            graphs=["project-a", "experiment-history"],
            exclude_graphs=["institutional"],
        )
        params = inner.calls[0]["params"]
        assert params["graphs"] == "project-a,experiment-history"
        assert params["exclude_graphs"] == "institutional"
        assert params["scope"] == "all"

    def test_query_without_constraints_sends_no_graph_params(self):
        knowledge, inner = _knowledge()
        inner.next = {"query": {}}
        knowledge.query("FWI?", project_id="proj-a")
        assert "graphs" not in inner.calls[0]["params"]

    def test_agent_actor_headers_on_ingest_sources_with_proposal(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"job_id": "j-1"}
        knowledge.ingest_sources(
            "proj-a",
            [{"kind": "local_file", "uri": "/data/x.json"}],
            proposal_id="gp-1",
        )
        call = inner.calls[0]
        assert call["url"] == "/gw/knowledge/ingest/ingest"
        assert call["json"]["proposal_id"] == "gp-1"
        assert call["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_agent_actor_headers_on_graph_create(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"graph_id": "g-new"}
        knowledge.graph_create("rogue")
        assert inner.calls[0]["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_agent_actor_headers_on_graph_update(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"graph_id": "g-1", "status": "archived"}
        knowledge.graph_archive("g-1")
        assert inner.calls[0]["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_a_decision_is_the_persons_even_after_an_agent_ingest(self):
        """The server refuses agent decisions (ADR-084 D-3); the actor stays
        sticky after an agent ingest, so a person's later decision was a 403."""
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"proposal_id": "gp-1", "status": "approved"}
        knowledge.graph_decide("gp-1", approved=True)
        assert inner.calls[0]["headers"] == {"x-r4-session-id": "s-9"}

    def test_agent_actor_headers_on_propose(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"proposal_id": "gp-1", "status": "pending"}
        knowledge.graph_propose("g-1", reason="missing X")
        assert inner.calls[0]["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_agent_actor_headers_on_restore(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"restored": {}}
        knowledge.restore("/srv/bundles/x", project_id="proj-a")
        assert inner.calls[0]["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_recorded_caller_headers(self):
        knowledge, inner = _knowledge()
        knowledge.actor = "agent"
        knowledge.session_id = "s-9"
        inner.next = {"result": "ok"}
        # correct() was the probe here; it is retired (no server route,
        # 2026-10-20), graph_propose carries the same actor headers.
        knowledge.graph_propose("g-1", reason="extend")
        assert inner.calls[0]["headers"] == {"x-r4-actor": "agent", "x-r4-session-id": "s-9"}

    def test_human_actor_sends_no_headers_or_proposal(self):
        knowledge, inner = _knowledge()
        inner.next = {"job_id": "j-1"}
        knowledge.ingest_sources("proj-a", [{"kind": "local_file", "uri": "/x"}])
        call = inner.calls[0]
        assert "proposal_id" not in call["json"]
        assert call["headers"] is None
