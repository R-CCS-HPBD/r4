"""Companion multi-graph tools: discovery, selection, proposal, decision."""

from __future__ import annotations

import json
from collections.abc import Mapping
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, call

import pytest

import r4.companion.knowledge_graph_tools as knowledge_graph_tools
from r4.companion.knowledge_graph_tools import (
    KG_FIND_COLUMNS,
    _kgl_search_result,
    build_knowledge_graph_tools,
)
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.taint import TaintRegistry
from r4.companion.tool_availability import is_platform_tool
from r4.companion.tools import get_builtin_tools
from r4.errors import APIError


class _FakeKnowledge:
    def __init__(self, graphs: list[dict[str, Any]], query_results: list[dict[str, Any]]):
        self._graphs = graphs
        self._results = query_results
        self.calls: list[dict[str, Any]] = []
        self.actor: str | None = None
        self.session_id: str | None = None

    def graphs(self, **kwargs):
        self.calls.append({"graphs": kwargs})
        return self._graphs

    def query(self, query, **kwargs):
        self.calls.append({"query": query, **kwargs})
        return {"query": {"results": self._results, "total_results": len(self._results)}}

    def graph_propose(self, graph_id, **kwargs):
        self.calls.append({"graph_propose": graph_id, **kwargs})
        return {"proposal_id": "gp-1", "target_graph_id": graph_id, "status": "pending"}

    def graph_decide(self, proposal_id, *, approved):
        self.calls.append({"graph_decide": proposal_id, "approved": approved})
        return {"proposal_id": proposal_id, "status": "approved" if approved else "declined"}


class _NodeKnowledge:
    """Graph-content reader with a mutation surface that must stay untouched."""

    def __init__(self, content: dict[str, Any], node_answer: Any = None):
        self.content = content
        self.node_answer = node_answer
        self.neighbors_answer: Any = None
        self.calls: list[dict[str, Any]] = []
        self.mutation_calls: list[str] = []

    def graph_content(self, graph_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"graph_content": graph_id, **kwargs})
        return self.content

    def graph_neighbors(self, graph_id: str, node_id: str, **kwargs: Any) -> Any:
        self.calls.append({"graph_neighbors": graph_id, "node_id": node_id, **kwargs})
        if self.neighbors_answer is not None:
            if isinstance(self.neighbors_answer, Exception):
                raise self.neighbors_answer
            return self.neighbors_answer
        nodes = {_node_id(node): node for node in self.content.get("nodes", [])}
        edges = [
            edge
            for edge in self.content.get("edges", [])
            if node_id
            in (
                edge.get("source"),
                edge.get("target"),
                edge.get("source_id"),
                edge.get("target_id"),
            )
        ]
        return {
            "neighbors": [
                {"edge": edge, "neighbor": nodes.get(_neighbor_id(edge, node_id))} for edge in edges
            ]
        }

    def graph_path(self, graph_id: str, source: str, target: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"graph_path": graph_id, "source": source, "target": target, **kwargs})
        return self.content

    def graph_node(self, graph_id: str, node_id: str, *, rels: list[str] | None = None) -> Any:
        self.calls.append({"graph_node": graph_id, "node_id": node_id, "rels": rels})
        if isinstance(self.node_answer, Exception):
            raise self.node_answer
        if self.node_answer is None:
            return _content_node(self.content, node_id)
        if rels and isinstance(self.node_answer, dict):
            answer = dict(self.node_answer)
            answer["edges"] = {
                relation: group
                for relation, group in self.node_answer.get("edges", {}).items()
                if relation in rels
            }
            return answer
        return self.node_answer

    def __getattr__(self, name: str) -> Any:
        if name.startswith(
            ("graph_propose", "graph_decide", "ingest", "create", "update", "delete")
        ):

            def mutation(*args: Any, **kwargs: Any) -> None:
                self.mutation_calls.append(name)

            return mutation
        raise AttributeError(name)


def _node_tools(content: dict[str, Any]) -> tuple[dict[str, dict[str, Any]], _NodeKnowledge]:
    knowledge = _NodeKnowledge(content)
    client = SimpleNamespace(knowledge=knowledge)
    return {tool["name"]: tool for tool in build_knowledge_graph_tools(client)}, knowledge


def _node_id(node: Mapping[str, Any]) -> str:
    return str(node.get("id") or node.get("node_id") or "")


def _content_node(content: dict[str, Any], node_id: str) -> dict[str, Any]:
    node = next(
        (
            item
            for item in content.get("nodes", [])
            if isinstance(item, Mapping) and _node_id(item) == node_id
        ),
        None,
    )
    if node is None:
        raise APIError("node not found", status_code=404)
    return {"node": node}


def _neighbor_id(edge: Mapping[str, Any], node_id: str) -> str:
    source = edge.get("source") or edge.get("source_id")
    target = edge.get("target") or edge.get("target_id")
    return str(target if source == node_id else source)


def _kg_node_tools(answer: Any) -> tuple[dict[str, dict[str, Any]], _NodeKnowledge]:
    knowledge = _NodeKnowledge({}, answer)
    client = SimpleNamespace(knowledge=knowledge)
    return {tool["name"]: tool for tool in build_knowledge_graph_tools(client)}, knowledge


class _FindKnowledge(_NodeKnowledge):
    """Server-find fake; inherited graph_content records any forbidden fallback."""

    def __init__(self, answer: Any):
        super().__init__({})
        self.answer = answer

    def graph_find(self, graph_id: str, **kwargs: Any) -> Any:
        self.calls.append({"graph_find": graph_id, **kwargs})
        return self.answer


def _find_tools(answer: Any) -> tuple[dict[str, dict[str, Any]], _FindKnowledge]:
    knowledge = _FindKnowledge(answer)
    client = SimpleNamespace(knowledge=knowledge)
    return {tool["name"]: tool for tool in build_knowledge_graph_tools(client)}, knowledge


def _graph_content() -> dict[str, Any]:
    return {
        "nodes": [
            {
                "id": "n-target",
                "content": {
                    "class": "claim",
                    "tier": "E",
                    "label": "Target",
                    "confidence": 0.9,
                    "evidence": ["one", "two", "three", "four"],
                },
            },
            {"id": "n-other", "type": "entity", "label": "Other"},
            {"id": "n-unrelated", "type": "entity", "label": "Unrelated"},
        ],
        "edges": [
            {
                "id": "e-out",
                "source_id": "n-target",
                "target_id": "n-other",
                "relation_type": "supports",
            },
            {
                "id": "e-in",
                "source_id": "n-other",
                "target_id": "n-target",
                "relation_type": "derived_from",
            },
            {
                "id": "e-other",
                "source_id": "n-other",
                "target_id": "n-unrelated",
                "relation_type": "supports",
            },
        ],
    }


def _graph_node_answer() -> dict[str, Any]:
    return {
        "graph_id": "g-a",
        "node": {
            "id": "n-target",
            "label": "Target",
            "class": "claim",
            "node_type": "claim",
            "tier": "E",
            "attrs": {"confidence": 0.9},
            "attrs_more": 0,
            "missing": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        },
        "edges": {
            "supports": {
                "outgoing": [
                    {
                        "id": "n-other",
                        "label": "Other",
                        "class": "entity",
                        "tier": "E",
                        "edge_id": "e-out",
                        "edge_tier": "E",
                    }
                ],
                "outgoing_total": 1,
            },
            "derived_from": {
                "incoming": [
                    {
                        "id": "n-other",
                        "label": "Other",
                        "class": "entity",
                        "tier": "E",
                        "edge_id": "e-in",
                        "edge_tier": "E",
                    }
                ],
                "incoming_total": 1,
            },
        },
        "evidence": ["one", "two", "three", "four"],
        "evidence_total": 4,
        "truncated": False,
        "cap_bytes": 2500,
    }


def _schema_client(payload: Any) -> MagicMock:
    client = MagicMock()
    client.knowledge.graph_schema.return_value = payload
    return client


class TestKgSchema:
    def test_registration_rendering_permissions_and_concurrency(self):
        client = _schema_client(
            {
                "graph_id": "g-a",
                "ontology": {
                    "ontology_id": "lab",
                    "version": "1",
                },
                "schema": {
                    "classes": [{"name": "Sample"}, {"name": "Experiment"}],
                    "relations": [{"name": "measured_by"}],
                },
            }
        )

        output = _tools(client)["kg_schema"]["execute"](graph_id="g-a")

        assert output.splitlines() == [
            "#kg_schema ontology=lab@1",
            "class\tExperiment",
            "class\tSample",
            "relation\tmeasured_by",
        ]
        client.knowledge.graph_schema.assert_called_once_with("g-a")
        builtins = {item["name"]: item for item in get_builtin_tools(client=client)}
        tool = builtins["kg_schema"]
        assert tool["parameters"]["required"] == ["graph_id"]
        assert set(tool["parameters"]["properties"]) == {"graph_id"}
        assert tool["concurrency_safe"] is True
        assert is_platform_tool(tool)
        manager = PermissionManager(mode=PermissionMode.AUTO_SAFE)
        assert manager.check("kg_schema", {"graph_id": "g-a"}) is True

    def test_schema_kgl_is_byte_capped_with_the_existing_marker(self):
        classes = [f"Class-{index:03}-{'é' * 30}" for index in range(100)]
        client = _schema_client(
            {
                "ontology": {"ontology_id": "lab", "version": "1"},
                "schema": {
                    "classes": [{"name": name} for name in classes],
                    "relations": [{"name": "measured_by"}],
                },
            }
        )

        output = _tools(client)["kg_schema"]["execute"](graph_id="g-a")

        assert len(output.encode("utf-8")) <= 2_500
        assert output.splitlines()[0] == "#kg_schema ontology=lab@1"
        assert output.splitlines()[-1] == "#kg_schema [truncated]"
        assert "Class-099" not in output
        client.knowledge.graph_schema.assert_called_once_with("g-a")

    @pytest.mark.parametrize(
        "payload",
        [
            None,
            [],
            {},
            {"ontology": None},
            {"ontology": []},
            {"ontology": {"ontology_id": "lab"}, "schema": None},
            {"ontology": {"ontology_id": "lab"}, "schema": {"classes": 1, "relations": []}},
            {"ontology": {"ontology_id": "lab"}, "schema": {"classes": [], "relations": [1]}},
            {
                "ontology": {"ontology_id": "lab"},
                "schema": {"classes": [{"name": 1}], "relations": []},
            },
        ],
    )
    def test_malformed_response_is_a_bounded_structured_error(self, payload):
        client = _schema_client(payload)

        raw = _tools(client)["kg_schema"]["execute"](graph_id="g-a")

        error = json.loads(raw)
        assert error["type"] == "knowledge_error"
        assert error["code"] == "kg_schema_invalid_response"
        assert len(raw.encode("utf-8")) <= 2_500
        client.knowledge.graph_schema.assert_called_once_with("g-a")

    def test_failed_response_is_a_bounded_structured_error(self):
        client = _schema_client({})
        client.knowledge.graph_schema.side_effect = RuntimeError("x" * 10_000)

        raw = _tools(client)["kg_schema"]["execute"](graph_id="g-a")

        error = json.loads(raw)
        assert error["type"] == "knowledge_error"
        assert error["code"] == "kg_schema_failed"
        assert len(raw.encode("utf-8")) <= 2_500
        client.knowledge.graph_schema.assert_called_once_with("g-a")

    def test_invalid_graph_id_never_calls_the_client(self):
        client = _schema_client({})

        raw = _tools(client)["kg_schema"]["execute"](graph_id="")

        assert json.loads(raw)["code"] == "kg_schema_input_invalid"
        client.knowledge.graph_schema.assert_not_called()


class TestKgNode:
    def test_registration(self):
        tools, knowledge = _kg_node_tools(_graph_node_answer())
        tool = tools["kg_node"]
        assert tool["parameters"]["required"] == ["graph_id", "node_id"]
        assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
        assert tool["parameters"]["properties"]["format"]["default"] == "kgl"
        assert knowledge.calls == []

    def test_exact_node_read(self):
        tools, knowledge = _kg_node_tools(_graph_node_answer())
        tool = tools["kg_node"]
        raw = tool["execute"](graph_id="g-a", node_id="n-target", format="json")
        result = json.loads(raw)
        assert result["node"] == {
            "id": "n-target",
            "node_id": "n-target",
            "class": "claim",
            "tier": "E",
            "label": "Target",
            "attributes": {"confidence": 0.9},
        }
        assert len(knowledge.calls) == 1
        assert knowledge.calls[0] == {
            "graph_node": "g-a",
            "node_id": "n-target",
            "rels": None,
        }
        assert not any("graph_content" in call for call in knowledge.calls)
        assert knowledge.mutation_calls == []
        assert len(raw.encode("utf-8")) <= 2500

    def test_only_incident_edges_are_grouped_and_filtered(self):
        tools, knowledge = _kg_node_tools(_graph_node_answer())
        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert set(result["relations"]) == {"supports", "derived_from"}
        assert result["relations"]["supports"]["outgoing"] == [
            {
                "id": "e-out",
                "edge_id": "e-out",
                "node_id": "n-other",
                "class": "entity",
                "label": "Other",
            }
        ]
        assert result["relations"]["derived_from"]["incoming"][0]["node_id"] == "n-other"
        assert "e-other" not in json.dumps(result["relations"])
        assert "outgoing_total" not in result["relations"]["supports"]

        filtered = json.loads(
            tools["kg_node"]["execute"](
                graph_id="g-a", node_id="n-target", rels="supports", format="json"
            )
        )
        assert set(filtered["relations"]) == {"supports"}
        assert knowledge.calls[-1] == {
            "graph_node": "g-a",
            "node_id": "n-target",
            "rels": ["supports"],
        }
        assert len(knowledge.calls) == 2

    def test_kg_node_kgl_relation_line(self):
        tools, _ = _kg_node_tools(_graph_node_answer())
        kgl = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target")
        assert '  > supports outgoing n-other entity "Other"' in kgl

    def test_kg_node_self_loop_is_not_duplicated(self):
        answer = _graph_node_answer()
        answer["edges"] = {
            "self_loop": {
                "outgoing": [
                    {
                        "id": "n-target",
                        "label": "Target",
                        "class": "claim",
                        "tier": "E",
                        "edge_id": "e-self",
                        "edge_tier": "E",
                    }
                ],
                "outgoing_total": 1,
            }
        }
        tools, knowledge = _kg_node_tools(answer)

        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert result["relations"]["self_loop"] == {
            "outgoing": [
                {
                    "id": "e-self",
                    "edge_id": "e-self",
                    "node_id": "n-target",
                    "class": "claim",
                    "label": "Target",
                }
            ],
            "incoming": [],
        }

        kgl = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target")
        assert kgl.count("self_loop outgoing") == 1
        assert "self_loop incoming" not in kgl
        assert len(knowledge.calls) == 2

    def test_evidence_is_capped_and_kgl_is_utf8_bounded(self):
        answer = _graph_node_answer()
        answer["node"]["label"] = "é" * 2000
        answer["evidence"] = ["α" * 1000, "β" * 1000, "γ" * 1000, "δ"]
        tools, _ = _kg_node_tools(answer)
        raw = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        result = json.loads(raw)
        assert len(result["evidence"]) == 3
        assert len(raw.encode("utf-8")) <= 2500

        kgl = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target")
        assert kgl.startswith("#kg_node graph=g-a id=n-target")
        assert len(kgl.encode("utf-8")) <= 2500
        kgl.encode("utf-8").decode("utf-8")

    def test_missing_node_is_a_bounded_structured_error(self):
        tools, knowledge = _kg_node_tools(APIError("Node not found in this graph", status_code=404))
        raw = tools["kg_node"]["execute"](graph_id="g-a", node_id="absent")
        missing = json.loads(raw)
        assert missing["type"] == "knowledge_error"
        assert missing["code"] == "kg_node_not_found"
        assert missing["details"]["node_id"] == "absent"
        assert len(knowledge.calls) == 1
        assert len(raw.encode("utf-8")) <= 2500

    def test_read_failure_preserves_the_server_message(self):
        tools, knowledge = _kg_node_tools(APIError("service unavailable", status_code=503))
        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert result["code"] == "kg_node_read_failed"
        assert result["message"] == "service unavailable"
        assert len(knowledge.calls) == 1

    def test_more_than_eight_relations_is_rejected_before_reading(self):
        tools, knowledge = _kg_node_tools(_graph_node_answer())
        result = json.loads(
            tools["kg_node"]["execute"](
                graph_id="g-a",
                node_id="n-target",
                rels=[f"r-{index}" for index in range(9)],
                format="json",
            )
        )
        assert result["code"] == "kg_node_relations_invalid"
        assert knowledge.calls == []

    def test_bad_format_is_structured_and_does_not_read(self):
        tools, knowledge = _kg_node_tools(_graph_node_answer())
        for format_value in ("xml", []):
            raw = tools["kg_node"]["execute"](
                graph_id="g-a", node_id="n-target", format=format_value
            )
            invalid = json.loads(raw)
            assert invalid["code"] == "kg_node_format_invalid"
            assert len(raw.encode("utf-8")) <= 2500
        assert knowledge.calls == []
        assert knowledge.mutation_calls == []

    def test_json_cap_remains_parseable_for_oversized_identity(self):
        answer = _graph_node_answer()
        answer["node"]["id"] = "n-target"
        answer["node"]["label"] = "x" * 10000
        tools, _ = _kg_node_tools(answer)
        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert result["node_id"] == "n-target"
        assert len(json.dumps(result, ensure_ascii=False).encode("utf-8")) <= 2500

    def test_json_cap_handles_oversized_ids(self):
        answer = _graph_node_answer()
        answer["node"]["id"] = "é" * 2000
        tools, _ = _kg_node_tools(answer)
        raw = tools["kg_node"]["execute"](graph_id="β" * 2000, node_id="é" * 2000, format="json")
        result = json.loads(raw)
        assert result["type"] == "kg_node"
        assert len(raw.encode("utf-8")) <= 2500


def test_no_whole_graph_node_read_fallback():
    assert not hasattr(knowledge_graph_tools, "_kg_node_read")
    assert not hasattr(knowledge_graph_tools, "_kg_path_read")

    tools, knowledge = _kg_node_tools(_graph_node_answer())
    knowledge.graph_node = MagicMock(return_value=_graph_node_answer())
    knowledge.graph_path = MagicMock(return_value=_path_content())
    knowledge.graph_content = MagicMock(side_effect=AssertionError("whole-graph fallback"))

    assert {"kg_node", "kg_path", "kg_content"} <= tools.keys()
    node = json.loads(
        tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
    )
    path = json.loads(
        tools["kg_path"]["execute"](graph_id="g-a", source="a", target="e", format="json")
    )

    assert node["type"] == "kg_node"
    assert path["type"] == "kg_path"
    knowledge.graph_node.assert_called_once_with("g-a", "n-target", rels=None)
    knowledge.graph_path.assert_called_once_with(
        "g-a", "a", "e", rels=None, direction="outgoing", max_depth=4
    )
    knowledge.graph_content.assert_not_called()


def _kg_content_tools(response: Any) -> tuple[dict[str, dict[str, Any]], MagicMock]:
    knowledge = MagicMock()
    if isinstance(response, Exception):
        knowledge.graph_content.side_effect = response
    else:
        knowledge.graph_content.return_value = response
    client = SimpleNamespace(knowledge=knowledge)
    return {tool["name"]: tool for tool in build_knowledge_graph_tools(client)}, knowledge


def test_kg_content_reads_bounded_graph_content():
    response = {
        "graph_id": "g-a",
        "nodes": [{"id": "n-1", "label": "One"}],
        "edges": [{"id": "e-1", "source": "n-1", "target": "n-2"}],
        "truncated": True,
    }
    tools, knowledge = _kg_content_tools(response)

    tool = tools["kg_content"]
    result = json.loads(tool["execute"](graph_id=" g-a ", node_limit=25, edge_limit=50))

    assert result == response
    knowledge.graph_content.assert_called_once_with("g-a", node_limit=25, edge_limit=50)
    assert tool["parameters"]["required"] == ["graph_id"]
    assert tool["parameters"]["properties"]["node_limit"] == {
        "type": "integer",
        "minimum": 1,
        "maximum": 1000,
        "default": 200,
        "description": "Maximum number of nodes to read",
    }
    assert tool["parameters"]["properties"]["edge_limit"]["maximum"] == 2000
    assert tool["requires_platform"] is True
    assert tool["concurrency_safe"] is True
    assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_content", {}) is True
    assert {
        "knowledge_query",
        "kg_schema",
        "kg_find",
        "kg_node",
        "kg_neighbors",
        "kg_evidence",
        "kg_claims",
        "kg_path",
        "kg_lineage",
        "kg_runs",
        "kg_proposals",
        "knowledge_graph_list",
        "knowledge_graph_propose",
        "knowledge_graph_decide",
    } <= set(tools)


def test_kg_content_uses_bounded_defaults_and_supplies_identity():
    tools, knowledge = _kg_content_tools({"nodes": [], "edges": []})

    result = json.loads(tools["kg_content"]["execute"](graph_id="g-a"))

    assert result == {"graph_id": "g-a", "nodes": [], "edges": []}
    knowledge.graph_content.assert_called_once_with("g-a", node_limit=200, edge_limit=400)


@pytest.mark.parametrize(
    "arguments",
    [
        {},
        {"graph_id": ""},
        {"graph_id": None},
        {"graph_id": "g-a", "node_limit": "25"},
        {"graph_id": "g-a", "node_limit": True},
        {"graph_id": "g-a", "node_limit": 0},
        {"graph_id": "g-a", "node_limit": 1001},
        {"graph_id": "g-a", "edge_limit": 1.5},
        {"graph_id": "g-a", "edge_limit": False},
        {"graph_id": "g-a", "edge_limit": 0},
        {"graph_id": "g-a", "edge_limit": 2001},
    ],
)
def test_kg_content_rejects_invalid_input_without_reading(arguments):
    tools, knowledge = _kg_content_tools({"nodes": [], "edges": []})

    result = json.loads(tools["kg_content"]["execute"](**arguments))

    assert result["type"] == "knowledge_error"
    assert result["code"] == "kg_content_input_invalid"
    knowledge.graph_content.assert_not_called()


@pytest.mark.parametrize(
    "response",
    [
        None,
        [],
        "not an object",
        ValueError("malformed graph content response: payload must be an object"),
    ],
)
def test_kg_content_malformed_response_is_a_structured_error(response):
    tools, knowledge = _kg_content_tools(response)

    result = json.loads(tools["kg_content"]["execute"](graph_id="g-a"))

    assert result["type"] == "knowledge_error"
    assert result["code"] == "kg_content_invalid_response"
    knowledge.graph_content.assert_called_once_with("g-a", node_limit=200, edge_limit=400)


def test_kg_content_read_failure_is_a_structured_error():
    tools, _ = _kg_content_tools(APIError("read failed", status_code=500))

    result = json.loads(tools["kg_content"]["execute"](graph_id="g-a"))

    assert result == {
        "type": "knowledge_error",
        "code": "kg_content_read_failed",
        "message": "read failed",
        "details": {"graph_id": "g-a"},
    }


def _kg_neighbors_content() -> dict[str, Any]:
    return {
        "nodes": [
            {"id": "n-target", "label": "Target"},
            {"id": "n-b", "label": "B"},
            {"id": "n-a", "label": "A"},
            {"id": "n-unrelated", "label": "Unrelated"},
        ],
        "edges": [
            {"source": "n-target", "target": "n-b", "relation": "supports"},
            {"source": "n-target", "target": "n-b", "relation": "supports"},
            {"source": "n-a", "target": "n-target", "relation": "depends_on"},
            {"source": "n-target", "target": "n-a", "relation": "supports"},
            {"source": "n-target", "target": "n-target", "relation": "self_loop"},
            {"source": "n-unrelated", "target": "n-a", "relation": "supports"},
        ],
    }


def test_kg_neighbors_returns_bounded_one_hop_rows():
    tools, _ = _node_tools(_kg_neighbors_content())
    tool = tools["kg_neighbors"]

    raw = tool["execute"](graph_id="g-a", node_id="n-target", format="json")
    result = json.loads(raw)
    assert result["type"] == "kg_neighbors"
    assert result["total"] == 3
    assert result["next_cursor"] is None
    assert result["neighbors"] == [
        {"node_id": "n-a", "relation": "depends_on", "direction": "incoming"},
        {"node_id": "n-b", "relation": "supports", "direction": "outgoing"},
        {"node_id": "n-target", "relation": "self_loop", "direction": "outgoing"},
    ]
    assert len(raw.encode("utf-8")) <= 2_500


def test_kg_neighbors_uses_bounded_server_route_without_where():
    client = MagicMock()
    client.knowledge.graph_neighbors.return_value = {
        "graph_id": "g-a",
        "node_id": "n-target",
        "neighbors": [
            {
                "edge": {
                    "edge_id": "e-2",
                    "source_id": "n-target",
                    "target_id": "n-b",
                    "relation_type": "supports",
                },
                "neighbor": {"id": "n-b", "label": "B", "node_type": "concept"},
            },
            {
                "edge": {
                    "edge_id": "e-1",
                    "source_id": "n-a",
                    "target_id": "n-target",
                    "relation_type": "depends_on",
                },
                "neighbor": {"id": "n-a", "label": "A", "node_type": "concept"},
            },
        ],
        "total": 99,
        "more": True,
        "next_cursor": "edge-cursor-must-not-leak",
    }
    tool = _tools(client)["kg_neighbors"]

    result = json.loads(
        tool["execute"](
            graph_id="g-a",
            node_id="n-target",
            rel="   ",
            node_type="concept",
            format="json",
        )
    )

    client.knowledge.graph_neighbors.assert_called_once_with(
        "g-a",
        "n-target",
        rel=None,
        direction="both",
        node_type="concept",
        collapse="edge",
        offset=0,
        limit=100,
    )
    client.knowledge.graph_content.assert_not_called()
    client.knowledge.graph_node.assert_not_called()
    assert result["total"] == 2
    assert result["next_cursor"] is None
    assert result["neighbors"] == [
        {"node_id": "n-a", "relation": "depends_on", "direction": "incoming"},
        {"node_id": "n-b", "relation": "supports", "direction": "outgoing"},
    ]


def test_kg_neighbors_continues_bounded_server_pages_without_where():
    def entry(index: int) -> dict[str, Any]:
        neighbor_id = f"n-{index:03d}"
        return {
            "edge": {
                "edge_id": f"e-{index:03d}",
                "source_id": "root",
                "target_id": neighbor_id,
                "relation_type": "supports",
            },
            "neighbor": {"id": neighbor_id, "label": neighbor_id, "node_type": "concept"},
        }

    client = MagicMock()
    client.knowledge.graph_neighbors.side_effect = [
        {"neighbors": [entry(index) for index in range(100)], "more": True},
        {"neighbors": [entry(100)], "more": False},
    ]

    result = json.loads(
        _tools(client)["kg_neighbors"]["execute"](
            graph_id="g-a", node_id="root", where=[], format="json"
        )
    )

    assert result["total"] == 101
    assert result["next_cursor"] == "20"
    assert client.knowledge.graph_neighbors.call_args_list == [
        call(
            "g-a",
            "root",
            rel=None,
            direction="both",
            node_type=None,
            collapse="edge",
            offset=0,
            limit=100,
        ),
        call(
            "g-a",
            "root",
            rel=None,
            direction="both",
            node_type=None,
            collapse="edge",
            offset=100,
            limit=100,
        ),
    ]
    client.knowledge.graph_content.assert_not_called()
    client.knowledge.graph_node.assert_not_called()


def test_kg_neighbors_stops_at_the_legacy_edge_cap():
    client = MagicMock()

    def full_page(*args: Any, **kwargs: Any) -> dict[str, Any]:
        page = kwargs["offset"] // 100
        return {
            "neighbors": [
                {
                    "edge": {
                        "edge_id": f"e-{page}-{index}",
                        "source_id": "root",
                        "target_id": f"n-{page}-{index}",
                        "relation": "supports",
                    },
                    "neighbor": {"id": f"n-{page}-{index}", "label": "Neighbor"},
                }
                for index in range(100)
            ]
        }

    client.knowledge.graph_neighbors.side_effect = full_page

    result = json.loads(
        _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root", format="json")
    )

    assert result["total"] == 2000
    assert client.knowledge.graph_neighbors.call_count == 20
    assert [item.kwargs["offset"] for item in client.knowledge.graph_neighbors.call_args_list] == [
        index * 100 for index in range(20)
    ]
    assert all(
        item.kwargs["limit"] == 100 for item in client.knowledge.graph_neighbors.call_args_list
    )
    client.knowledge.graph_content.assert_not_called()
    client.knowledge.graph_node.assert_not_called()


def test_kg_neighbors_parallel_edges_keep_legacy_choice_with_server_edge_order():
    content = _kg_neighbors_content()
    for index, edge in enumerate(content["edges"]):
        edge["edge_id"] = f"e-{index}"
    tools, _ = _node_tools(content)

    result = json.loads(
        tools["kg_neighbors"]["execute"](graph_id="g-a", node_id="n-target", format="json")
    )

    assert result["neighbors"] == [
        {"node_id": "n-a", "relation": "depends_on", "direction": "incoming"},
        {"node_id": "n-b", "relation": "supports", "direction": "outgoing"},
        {"node_id": "n-target", "relation": "self_loop", "direction": "outgoing"},
    ]


def test_kg_neighbors_empty_server_page_distinguishes_isolated_and_absent_nodes():
    client = MagicMock()
    client.knowledge.graph_neighbors.return_value = {"neighbors": []}
    client.knowledge.graph_node.return_value = {"node": {"id": "isolated"}}
    tool = _tools(client)["kg_neighbors"]

    isolated = json.loads(tool["execute"](graph_id="g-a", node_id="isolated", format="json"))
    assert isolated["total"] == 0
    assert isolated["neighbors"] == []
    client.knowledge.graph_node.assert_called_once_with("g-a", "isolated")
    client.knowledge.graph_content.assert_not_called()

    client.knowledge.graph_node.side_effect = APIError("missing", status_code=404)
    absent = json.loads(tool["execute"](graph_id="g-a", node_id="absent", format="json"))
    assert absent["code"] == "kg_neighbors_not_found"
    client.knowledge.graph_content.assert_not_called()


@pytest.mark.parametrize(
    "answer",
    [
        [],
        {},
        {"neighbors": {}},
        {"neighbors": [None]},
        {"neighbors": [{"edge": {}, "neighbor": {}}]},
        {"neighbors": [{"edge": {}, "neighbor": {"id": "n-a"}}]},
        {
            "neighbors": [
                {
                    "edge": {"source_id": "root", "target_id": "n-b"},
                    "neighbor": {"id": "n-a"},
                }
            ]
        },
        {
            "neighbors": [
                {
                    "edge": {"source_id": "other", "target_id": "n-a"},
                    "neighbor": {"id": "n-a"},
                }
            ]
        },
        {
            "neighbors": [
                {
                    "edge": {"source_id": "root", "target_id": "n-a"},
                    "neighbor": {"id": "root"},
                }
            ]
        },
    ],
)
def test_kg_neighbors_malformed_server_page_is_a_bounded_typed_error(answer):
    client = MagicMock()
    client.knowledge.graph_neighbors.return_value = answer

    raw = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")

    assert json.loads(raw)["code"] == "kg_neighbors_invalid_response"
    assert len(raw.encode("utf-8")) <= 2_500
    client.knowledge.graph_content.assert_not_called()
    client.knowledge.graph_node.assert_not_called()


def test_kg_neighbors_string_server_response_is_a_bounded_typed_error():
    client = MagicMock()
    client.knowledge.graph_neighbors.return_value = "not-json" * 2_000

    raw = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")

    assert json.loads(raw)["code"] == "kg_neighbors_invalid_response"
    assert len(raw.encode("utf-8")) <= 2_500
    client.knowledge.graph_content.assert_not_called()
    client.knowledge.graph_node.assert_not_called()


def test_kg_neighbors_registration():
    tools, knowledge = _node_tools(_kg_neighbors_content())
    tool = tools["kg_neighbors"]
    assert tool["parameters"]["required"] == ["graph_id", "node_id"]
    assert set(tool["parameters"]["properties"]) == {
        "graph_id",
        "node_id",
        "rel",
        "node_type",
        "where",
        "cursor",
        "format",
    }
    assert tool["requires_platform"] is True
    assert tool["concurrency_safe"] is True
    builtins = {
        item["name"]: item
        for item in get_builtin_tools(client=SimpleNamespace(knowledge=knowledge))
    }
    assert builtins["kg_neighbors"]["concurrency_safe"] is True
    assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_neighbors", {}) is True


def test_kg_neighbors_kgl_is_deterministic():
    tools, knowledge = _node_tools(_kg_neighbors_content())
    tool = tools["kg_neighbors"]
    kgl = tool["execute"](graph_id="g-a", node_id="n-target")
    assert kgl == tool["execute"](graph_id="g-a", node_id="n-target")
    assert kgl.splitlines() == [
        "#kg_neighbors graph=g-a id=n-target → 3 of 3",
        "h\tid\trelation\tdirection",
        "n\tn-a\tdepends_on\tincoming",
        "n\tn-b\tsupports\toutgoing",
        "n\tn-target\tself_loop\toutgoing",
    ]
    assert len(kgl.encode("utf-8")) <= 2_500
    assert knowledge.calls == [
        {
            "graph_neighbors": "g-a",
            "node_id": "n-target",
            "rel": None,
            "direction": "both",
            "node_type": None,
            "collapse": "edge",
            "offset": 0,
            "limit": 100,
        },
        {
            "graph_neighbors": "g-a",
            "node_id": "n-target",
            "rel": None,
            "direction": "both",
            "node_type": None,
            "collapse": "edge",
            "offset": 0,
            "limit": 100,
        },
    ]


def _kg_neighbors_page_content() -> dict[str, Any]:
    return {
        "nodes": [{"id": "root", "label": "Root"}]
        + [{"id": f"n-{index:02d}", "label": f"Neighbor {index:02d}"} for index in range(25)],
        "edges": [
            {"source": "root", "target": f"n-{index:02d}", "relation": "supports"}
            for index in range(25)
        ],
    }


def test_kg_neighbors_cursor_pages_are_bounded_and_deterministic():
    tools, knowledge = _node_tools(_kg_neighbors_page_content())
    tool = tools["kg_neighbors"]

    first = json.loads(tool["execute"](graph_id="g-a", node_id="root", format="json"))
    assert len(first["neighbors"]) == 20
    assert first["total"] == 25
    assert first["next_cursor"] == "20"
    second = json.loads(
        tool["execute"](graph_id="g-a", node_id="root", cursor=first["next_cursor"], format="json")
    )
    assert len(second["neighbors"]) == 5
    assert second["next_cursor"] is None
    assert [row["node_id"] for row in second["neighbors"]] == [
        "n-20",
        "n-21",
        "n-22",
        "n-23",
        "n-24",
    ]
    assert len(knowledge.calls) == 2


def test_kg_neighbors_kgl_reports_cursor():
    tools, _ = _node_tools(_kg_neighbors_page_content())
    kgl = tools["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")
    assert kgl.splitlines()[-1] == "#kg_neighbors [truncated] next_cursor=20"
    assert len(kgl.encode("utf-8")) <= 2_500


def test_kg_neighbors_relation_filter_and_invalid_cursor():
    tools, knowledge = _node_tools(_kg_neighbors_page_content())
    tool = tools["kg_neighbors"]
    filtered = json.loads(
        tool["execute"](graph_id="g-a", node_id="root", rel="missing", format="json")
    )
    assert filtered["neighbors"] == []
    assert filtered["total"] == 0
    assert filtered["next_cursor"] is None
    invalid = json.loads(tool["execute"](graph_id="g-a", node_id="root", cursor="bad"))
    assert invalid["code"] == "kg_neighbors_input_invalid"
    invalid_format = json.loads(tool["execute"](graph_id="g-a", node_id="root", format="xml"))
    assert invalid_format["code"] == "kg_neighbors_format_invalid"
    assert len(knowledge.calls) == 1


def test_kg_neighbors_input_not_found_and_transport_errors_are_distinct():
    tools, knowledge = _node_tools(_kg_neighbors_content())
    tool = tools["kg_neighbors"]

    for kwargs in ({"node_id": "n-target"}, {"graph_id": "g-a"}, {"graph_id": "", "node_id": "x"}):
        error = json.loads(tool["execute"](**kwargs))
        assert error["type"] == "knowledge_error"
        assert error["code"] == "kg_neighbors_input_invalid"
    assert knowledge.calls == []

    missing = json.loads(tool["execute"](graph_id="g-a", node_id="absent"))
    assert missing["code"] == "kg_neighbors_not_found"
    knowledge.graph_neighbors = lambda *args, **kwargs: (_ for _ in ()).throw(
        RuntimeError("transport unavailable")
    )
    failed = json.loads(tool["execute"](graph_id="g-a", node_id="n-target"))
    assert failed["code"] == "kg_neighbors_read_failed"
    assert failed["message"] == "transport unavailable"


def test_kg_neighbors_oversized_values_and_errors_stay_bounded():
    content = _kg_neighbors_page_content()
    for node in content["nodes"][1:]:
        node["label"] = "é" * 1_000
    for edge in content["edges"]:
        edge["relation"] = "r" * 1_000
    tools, _ = _node_tools(content)
    tool = tools["kg_neighbors"]

    for format_value in ("kgl", "json"):
        raw = tool["execute"](graph_id="g" * 3_000, node_id="root", format=format_value)
        assert len(raw.encode("utf-8")) <= 2_500
        if format_value == "json":
            assert json.loads(raw)["type"] == "kg_neighbors"

    client = MagicMock()
    client.knowledge.graph_neighbors.side_effect = RuntimeError("é" * 5_000)
    failed = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")
    assert len(failed.encode("utf-8")) <= 2_500
    assert json.loads(failed)["code"] == "kg_neighbors_read_failed"


def test_kg_neighbors_invalid_response_is_typed():
    client = MagicMock()
    client.knowledge.graph_neighbors.return_value = []
    raw = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")
    assert json.loads(raw)["code"] == "kg_neighbors_invalid_response"


def _typed_node_matches(
    node: Mapping[str, Any], node_type: str, where: list[dict[str, Any]]
) -> bool:
    content = node.get("content", {})
    actual_type = node.get("node_type") or node.get("class") or content.get("class")
    attributes = node.get("attributes", content)
    if actual_type != node_type:
        return False
    return all(attributes.get(item["attribute"]) == item["value"] for item in where)


class _RelatedNeighborsKnowledge:
    def __init__(self, content: dict[str, Any]):
        self.content = content
        self.calls: list[dict[str, Any]] = []
        self.mutation_calls: list[dict[str, Any]] = []

    def graph_find(self, graph_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"graph_find": graph_id, **kwargs})
        related = kwargs["related"]
        node_id = related["node"]
        related_ids = {
            edge["target"] if edge["source"] == node_id else edge["source"]
            for edge in self.content["edges"]
            if node_id in {edge["source"], edge["target"]}
        }
        rows = [
            {
                "id": node["id"],
                "label": node["label"],
                "node_type": node.get("node_type", node.get("content", {}).get("class")),
                "attrs": node.get("attributes", node.get("content", {})),
            }
            for node in self.content["nodes"]
            if node["id"] in related_ids
            and _typed_node_matches(node, kwargs["node_type"], kwargs["where"])
        ]
        return {"rows": rows, "more": False, "next_cursor": None}

    def graph_neighbors(self, graph_id: str, node_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"graph_neighbors": graph_id, "node_id": node_id, **kwargs})
        by_id = {node["id"]: node for node in self.content["nodes"]}
        entries = []
        for edge in self.content["edges"]:
            if node_id not in {edge["source"], edge["target"]}:
                continue
            other_id = edge["target"] if edge["source"] == node_id else edge["source"]
            entries.append({"edge": edge, "neighbor": by_id[other_id]})
        return {"neighbors": entries, "more": False}

    def graph_content(self, graph_id: str, **kwargs: Any) -> Any:
        self.calls.append({"graph_content": graph_id, **kwargs})
        raise AssertionError("typed neighbors must not download graph content")


def _kg_neighbors_typed_content() -> dict[str, Any]:
    matching = [
        {
            "id": f"n-{index:02d}",
            "label": f"Match {index:02d}",
            "node_type": "concept",
            "attributes": {"rank": 7, "active": True},
        }
        for index in range(24)
    ]
    nonmatching = [
        {
            "id": "n-wrong-type",
            "node_type": "entity",
            "attributes": {"rank": 7, "active": True},
        },
        {
            "id": "n-string-rank",
            "node_type": "concept",
            "attributes": {"rank": "7", "active": True},
        },
        {
            "id": "n-bool-rank",
            "node_type": "concept",
            "attributes": {"rank": True, "active": True},
        },
        {
            "id": "n-wrong-active",
            "node_type": "concept",
            "attributes": {"rank": 7, "active": False},
        },
        {"id": "n-unrelated", "node_type": "concept", "attributes": {"rank": 7, "active": True}},
    ]
    return {
        "nodes": [{"id": "root", "label": "Root"}, *matching, *nonmatching],
        "edges": [
            *[
                {"source": "root", "target": node["id"], "relation": "supports"}
                for node in [*matching, *nonmatching[:-1]]
            ],
            {"source": "root", "target": "n-00", "relation": "supports"},
        ],
    }


def _kg_neighbors_typed_arguments() -> dict[str, Any]:
    return {
        "graph_id": "g-a",
        "node_id": "root",
        "node_type": "concept",
        "where": [
            {"attribute": "rank", "name": "eq", "value": 7},
            {"attribute": "active", "name": "eq", "value": True},
        ],
    }


def _assert_kg_neighbors_typed_kgl(kgl: str) -> None:
    expected_first = [f"n-{index:02d}" for index in range(20)]
    kgl_lines = kgl.splitlines()
    assert kgl_lines[0] == "#kg_neighbors graph=g-a id=root → 20 of 24"
    assert [line.split("\t")[1] for line in kgl_lines[2:-1]] == expected_first
    assert kgl_lines[-1] == "#kg_neighbors [truncated] next_cursor=20"
    nonmatching_ids = ("n-wrong-type", "n-string-rank", "n-bool-rank", "n-wrong-active")
    assert [node_id for node_id in nonmatching_ids if node_id in kgl] == []


def _assert_kg_neighbors_typed_first_page(kgl: str, payload: dict[str, Any]) -> None:
    _assert_kg_neighbors_typed_kgl(kgl)
    expected_first = [f"n-{index:02d}" for index in range(20)]
    assert payload["total"] == 24
    assert payload["next_cursor"] == "20"
    assert [row["node_id"] for row in payload["neighbors"]] == expected_first


def _assert_kg_neighbors_typed_second_page(kgl: str, payload: dict[str, Any]) -> None:
    assert payload["total"] == 24
    assert payload["next_cursor"] is None
    assert [row["node_id"] for row in payload["neighbors"]] == [
        "n-20",
        "n-21",
        "n-22",
        "n-23",
    ]
    assert kgl.splitlines()[0] == "#kg_neighbors graph=g-a id=root → 4 of 24"
    assert "next_cursor" not in kgl


def test_kg_neighbors_filters_typed_attributes():
    knowledge = _RelatedNeighborsKnowledge(_kg_neighbors_typed_content())
    client = SimpleNamespace(knowledge=knowledge)
    tools = {tool["name"]: tool for tool in build_knowledge_graph_tools(client)}
    tool = tools["kg_neighbors"]
    arguments = _kg_neighbors_typed_arguments()
    first_kgl = tool["execute"](**arguments)
    first = json.loads(tool["execute"](**arguments, format="json"))
    _assert_kg_neighbors_typed_first_page(first_kgl, first)

    second_arguments = {**arguments, "cursor": first["next_cursor"]}
    second = json.loads(tool["execute"](**second_arguments, format="json"))
    second_kgl = tool["execute"](**second_arguments)
    _assert_kg_neighbors_typed_second_page(second_kgl, second)
    assert knowledge.mutation_calls == []
    assert knowledge.calls
    assert all("graph_content" not in item for item in knowledge.calls)


def test_kg_neighbors_where_uses_bounded_related_find():
    client = MagicMock()
    where = [{"attribute": "rank", "name": "eq", "value": 7}]
    client.knowledge.graph_find.side_effect = [
        {
            "rows": [{"id": "n-b", "label": "B", "node_type": "concept", "attrs": {"rank": 7}}],
            "more": True,
            "next_cursor": "related-page-2",
        },
        {
            "rows": [
                {"id": "n-a", "label": "A", "node_type": "concept", "attrs": {"rank": 7}},
                {
                    "id": "n-wrong-type",
                    "label": "Wrong type",
                    "node_type": "concept",
                    "attrs": {"rank": 7},
                },
            ],
            "more": False,
            "next_cursor": None,
        },
    ]
    client.knowledge.graph_neighbors.return_value = {
        "neighbors": [
            {
                "edge": {"source_id": "root", "target_id": "n-b", "relation_type": "supports"},
                "neighbor": {"id": "n-b", "class": "concept", "rank": 7},
            },
            {
                "edge": {"source_id": "n-a", "target_id": "root", "relation_type": "supports"},
                "neighbor": {"id": "n-a", "class": "concept", "rank": 7},
            },
            {
                "edge": {
                    "source_id": "root",
                    "target_id": "n-unrelated",
                    "relation_type": "supports",
                },
                "neighbor": {"id": "n-unrelated", "class": "concept", "rank": 7},
            },
            {
                "edge": {
                    "source_id": "root",
                    "target_id": "n-wrong-type",
                    "relation_type": "supports",
                },
                "neighbor": {"id": "n-wrong-type", "class": "entity", "rank": 7},
            },
        ],
        "more": False,
    }

    result = json.loads(
        _tools(client)["kg_neighbors"]["execute"](
            graph_id="g-a",
            node_id="root",
            rel="supports",
            node_type="concept",
            where=where,
            format="json",
        )
    )

    assert result["neighbors"] == [
        {"node_id": "n-a", "relation": "supports", "direction": "incoming"},
        {"node_id": "n-b", "relation": "supports", "direction": "outgoing"},
    ]
    assert result["next_cursor"] is None
    related = {"node": "root", "direction": "both", "rel": "supports"}
    assert client.knowledge.graph_find.call_args_list == [
        call(
            "g-a",
            node_type="concept",
            where=where,
            related=related,
            limit=50,
            cursor=None,
        ),
        call(
            "g-a",
            node_type="concept",
            where=where,
            related=related,
            limit=50,
            cursor="related-page-2",
        ),
    ]
    client.knowledge.graph_neighbors.assert_called_once_with(
        "g-a",
        "root",
        rel="supports",
        direction="both",
        node_type="concept",
        collapse="edge",
        offset=0,
        limit=100,
    )
    client.knowledge.graph_content.assert_not_called()


@pytest.mark.parametrize(
    "answer",
    [
        None,
        {},
        {"rows": {}},
        {"rows": [None]},
        {"rows": [{}]},
        {"rows": [{"id": "n-a"}], "more": "yes"},
        {"rows": [{"id": "n-a"}], "more": True, "next_cursor": 7},
    ],
)
def test_kg_neighbors_malformed_related_find_is_a_bounded_typed_error(answer):
    client = MagicMock()
    client.knowledge.graph_find.return_value = answer

    raw = _tools(client)["kg_neighbors"]["execute"](
        graph_id="g-a",
        node_id="root",
        where=[{"attribute": "rank", "name": "eq", "value": 7}],
    )

    assert json.loads(raw)["code"] == "kg_neighbors_invalid_response"
    assert len(raw.encode("utf-8")) <= 2_500
    client.knowledge.graph_neighbors.assert_not_called()
    client.knowledge.graph_content.assert_not_called()


def _kg_find_content() -> dict[str, Any]:
    """A server-shaped find answer, deliberately in server order."""
    rows = [
        {
            "id": "n-b",
            "label": "Alpha Needle",
            "class": "r4:Concept",
            "node_type": "concept",
            "tier": "E",
            "attrs": {"rank": 2},
        },
        {
            "id": "n-a",
            "label": "needle result",
            "class": "r4:Concept",
            "node_type": "concept",
            "tier": "E",
            "attrs": {"rank": 1},
        },
        {
            "id": "n-c",
            "label": "NEEDLE other type",
            "class": "r4:Entity",
            "node_type": "entity",
            "tier": "E",
            "attrs": {"rank": 3},
        },
        {
            "id": "n-d",
            "label": "unrelated",
            "class": "r4:Concept",
            "node_type": "concept",
            "tier": "E",
            "clipped": True,
        },
    ]
    rows.extend(
        {
            "id": f"z-{index:02d}",
            "label": f"needle {index:02d}",
            "class": "r4:Concept",
            "node_type": "concept",
            "tier": "E",
            "attrs": {"index": index},
        }
        for index in range(4, 25)
    )
    return {
        "graph_id": "g-a",
        "rows": rows,
        "shown": len(rows),
        "total": len(rows),
        "total_capped": False,
        "more": False,
        "next_cursor": None,
        "cap_bytes": 3000,
    }


def _assert_kg_find_registration(tool: dict[str, Any], knowledge: _NodeKnowledge) -> None:
    builtins = {
        item["name"]: item
        for item in get_builtin_tools(client=SimpleNamespace(knowledge=knowledge))
    }
    assert builtins["kg_find"]["concurrency_safe"] is True
    assert is_platform_tool(tool)
    manager = PermissionManager(mode=PermissionMode.AUTO_SAFE)
    assert manager.check("kg_find", {"graph_id": "g-a", "label": "needle"}) is True


def _kg_evidence_client() -> MagicMock:
    client = MagicMock()
    answer = _graph_node_answer()
    answer["evidence"] = [
        {
            "source": "paper-1",
            "span": {"start": 12, "end": 34},
            "confidence": 0.91,
            "provenance": {"extractor": "ingest-v1"},
        },
        {
            "source": "dataset-2",
            "span": [4, 9],
            "confidence": 0.72,
            "provenance": {"run_id": "run-2"},
        },
    ]
    answer["evidence_total"] = 2
    client.knowledge.graph_node.return_value = answer
    return client


def _assert_kg_evidence_kgl(output: str) -> None:
    assert output.startswith("#kg_evidence graph=g-a id=n-target → 2 evidence\n")
    assert "h\tsource\tspan\tconfidence\tprovenance" in output
    assert 'paper-1\t{"start":12,"end":34}\t0.91\t{"extractor":"ingest-v1"}' in output
    assert 'dataset-2\t[4,9]\t0.72\t{"run_id":"run-2"}' in output
    assert len(output.encode("utf-8")) <= 2_000


def _assert_kg_evidence_registration(tool: dict[str, Any]) -> None:
    assert tool["requires_platform"] is True
    assert tool["concurrency_safe"] is True
    assert is_platform_tool(tool)
    assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_evidence", {}) is True


def test_kg_evidence_returns_bounded_kgl():
    client = _kg_evidence_client()
    builtins = {
        item["name"]: item for item in get_builtin_tools(client, permission_manager=MagicMock())
    }
    tool = builtins["kg_evidence"]

    output = tool["execute"](graph_id="g-a", node_id="n-target")

    _assert_kg_evidence_kgl(output)
    client.knowledge.graph_node.assert_called_once_with("g-a", "n-target")
    client.knowledge.graph_content.assert_not_called()
    _assert_kg_evidence_registration(tool)


def test_kg_evidence_uses_bounded_node_read():
    client = _kg_evidence_client()
    tool = _tools(client)["kg_evidence"]

    kgl = tool["execute"](graph_id="g-a", node_id="n-target")
    payload = json.loads(tool["execute"](graph_id="g-a", node_id="n-target", format="json"))

    _assert_kg_evidence_kgl(kgl)
    _assert_kg_evidence_json(payload)
    assert client.knowledge.graph_node.call_args_list == [
        call("g-a", "n-target"),
        call("g-a", "n-target"),
    ]
    client.knowledge.graph_content.assert_not_called()


def _assert_kg_evidence_json(payload: dict[str, Any]) -> None:
    assert payload["type"] == "kg_evidence"
    assert payload["graph_id"] == "g-a"
    assert payload["node_id"] == "n-target"
    assert payload["evidence"][0] == {
        "source": "paper-1",
        "span": {"start": 12, "end": 34},
        "confidence": 0.91,
        "provenance": {"extractor": "ingest-v1"},
    }


def test_kg_evidence_supports_bounded_json_and_structured_errors():
    client = _kg_evidence_client()
    tool = _tools(client)["kg_evidence"]

    payload = json.loads(tool["execute"](graph_id="g-a", node_id="n-target", format="json"))

    _assert_kg_evidence_json(payload)

    invalid = json.loads(tool["execute"](graph_id="", node_id="n-target"))
    bad_format = json.loads(tool["execute"](graph_id="g-a", node_id="n-target", format="xml"))
    assert invalid["code"] == "kg_evidence_input_invalid"
    assert bad_format["code"] == "kg_evidence_format_invalid"
    client.knowledge.graph_node.assert_called_once_with("g-a", "n-target")

    client.knowledge.graph_node.side_effect = APIError("node not found", status_code=404)
    missing = json.loads(tool["execute"](graph_id="g-a", node_id="absent"))
    assert missing["type"] == "knowledge_error"
    assert missing["code"] == "kg_evidence_not_found"

    client.knowledge.graph_node.side_effect = RuntimeError("read unavailable")
    failed = json.loads(tool["execute"](graph_id="g-a", node_id="n-target"))
    assert failed["type"] == "knowledge_error"
    assert failed["code"] == "kg_evidence_read_failed"
    assert failed["message"] == "read unavailable"
    client.knowledge.graph_content.assert_not_called()


def test_kg_evidence_json_cap_handles_oversized_identity():
    client = _kg_evidence_client()
    answer = client.knowledge.graph_node.return_value
    answer["node"]["id"] = "n" * 3_000
    tool = _tools(client)["kg_evidence"]

    raw = tool["execute"](graph_id="g" * 3_000, node_id="n" * 3_000, format="json")

    payload = json.loads(raw)
    assert payload["type"] == "kg_evidence"
    assert len(raw.encode("utf-8")) <= 2_000


def test_kg_find_text_rows_have_one_id():
    tools, knowledge = _find_tools(_kg_find_content())

    output = tools["kg_find"]["execute"](graph_id="g-a", label="needle", limit=2)

    lines = output.splitlines()
    columns = KG_FIND_COLUMNS.split("\t")
    assert lines[0] == "#kg_find graph=g-a q=needle → 2 of 25"
    assert lines[1].split("\t") == columns
    rows = [line.split("\t") for line in lines[2:]]
    assert all(len(row) == len(columns) for row in rows)
    assert rows == [
        ["n", "n-b", "Alpha Needle", "concept", '{"rank":2}'],
        ["n", "n-a", "needle result", "concept", '{"rank":1}'],
    ]
    assert knowledge.calls == [
        {"graph_find": "g-a", "q": "needle", "node_type": None, "where": None, "limit": 2}
    ]


class TestKgFind:
    def test_registration_rendering_permissions_and_concurrency(self):
        content = _kg_find_content()
        content["rows"] = content["rows"][:2]
        content["shown"] = 2
        content["total"] = 23
        tools, knowledge = _find_tools(content)
        tool = tools["kg_find"]
        assert (tool["parameters"]["required"], set(tool["parameters"]["properties"])) == (
            ["graph_id", "label"],
            {"graph_id", "label", "node_type", "where", "limit"},
        )
        where = [{"attribute": "rank", "name": "eq", "value": 2}]
        output = tool["execute"](
            graph_id="g-a", label="nEeDlE", node_type="concept", where=where, limit=2
        )
        assert output.splitlines() == [
            "#kg_find graph=g-a q=nEeDlE type=concept → 2 of 23",
            KG_FIND_COLUMNS,
            'n\tn-b\tAlpha Needle\tconcept\t{"rank":2}',
            'n\tn-a\tneedle result\tconcept\t{"rank":1}',
        ]
        assert len(output.encode("utf-8")) <= 3_000
        assert knowledge.calls == [
            {"graph_find": "g-a", "q": "nEeDlE", "node_type": "concept", "where": where, "limit": 2}
        ]
        assert knowledge.mutation_calls == []

        missing = json.loads(tool["execute"](graph_id="", label="needle"))
        oversized = json.loads(tool["execute"](graph_id="x" * 20_001, label="needle"))
        assert missing["code"] == oversized["code"] == "kg_find_input_invalid"
        assert len(knowledge.calls) == 1
        _assert_kg_find_registration(tool, knowledge)

    def test_clipped_rows_render_empty_attributes(self) -> None:
        content = _kg_find_content()
        content["rows"] = [content["rows"][3]]
        content["total"] = 1
        tools, knowledge = _find_tools(content)

        output = tools["kg_find"]["execute"](graph_id="g-a", label="needle")

        assert output.splitlines()[-1] == "n\tn-d\tunrelated\tconcept\t{}"
        assert not any("graph_content" in call for call in knowledge.calls)

    def test_attribute_predicates_are_forwarded_and_rows_rendered(self) -> None:
        content = _kg_find_content()
        content["rows"] = [
            {
                "id": "sample-24",
                "label": "Needle 24",
                "node_type": "sample",
                "attrs": {"rank": 24, "kind": "selected"},
            }
        ]
        content["total"] = 1
        tools, knowledge = _find_tools(content)
        tool = tools["kg_find"]
        where = [
            {"attribute": "rank", "name": "eq", "value": 24},
            {"attribute": "kind", "name": "eq", "value": "selected"},
        ]

        filtered = tool["execute"](
            graph_id="g-a", label="needle", node_type="sample", where=where, limit=1
        )
        assert filtered.splitlines() == [
            "#kg_find graph=g-a q=needle type=sample → 1 of 1",
            KG_FIND_COLUMNS,
            'n\tsample-24\tNeedle 24\tsample\t{"kind":"selected","rank":24}',
        ]
        assert knowledge.calls[-1]["where"] == where

        knowledge.answer = {"rows": [], "total": 0}
        nonmatching = tool["execute"](
            graph_id="g-a",
            label="needle",
            where=[{"attribute": "rank", "name": "eq", "value": "24"}],
        )
        assert nonmatching.splitlines()[0] == "#kg_find graph=g-a q=needle → 0 of 0"

        invalid_calls = [
            {"where": {"attribute": "rank", "name": "eq", "value": 24}},
            {"where": [{"attribute": "rank", "name": "eq"}]},
            {"where": [{"attribute": "rank", "name": "eq", "value": 24, "op": "eq"}]},
            {"where": [{"attribute": "", "name": "eq", "value": 24}]},
            {"where": [{"attribute": "rank", "name": "contains", "value": 24}]},
            {"where": [{"attribute": "rank", "name": "eq", "value": 24}] * 21},
            {"limit": 0},
            {"limit": 51},
            {"limit": True},
            {"limit": 1.5},
        ]
        before = len(knowledge.calls)
        for arguments in invalid_calls:
            result = json.loads(tool["execute"](graph_id="g-a", label="needle", **arguments))
            assert result["code"] == "kg_find_input_invalid"
            assert len(knowledge.calls) == before
        assert knowledge.mutation_calls == []

    def test_server_errors_and_invalid_answers_are_structured(self) -> None:
        tools, knowledge = _find_tools(_kg_find_content())

        def fail(*args: Any, **kwargs: Any) -> Any:
            raise RuntimeError("Graph not found")

        knowledge.graph_find = fail
        error = json.loads(tools["kg_find"]["execute"](graph_id="g-a", label="needle"))
        assert error["code"] == "kg_find_failed"
        assert error["message"] == "Graph not found"

        for answer in ([], "not an object", {"rows": {}}, {"rows": None}):
            invalid_tools, invalid_knowledge = _find_tools(answer)
            invalid = json.loads(
                invalid_tools["kg_find"]["execute"](graph_id="g-a", label="needle")
            )
            assert invalid["code"] == "kg_find_invalid_response"
            assert not any("graph_content" in call for call in invalid_knowledge.calls)

    def test_kgl_page_is_cut_at_whole_rows(self) -> None:
        content = _kg_find_content()
        content["rows"] = [
            {
                "id": f"large-{index}",
                "label": "needle " + "é" * 500,
                "node_type": "concept",
                "attrs": {"text": "x" * 500},
            }
            for index in range(10)
        ]
        content["total"] = 10
        tools, _ = _find_tools(content)

        output = tools["kg_find"]["execute"](graph_id="g-a", label="needle", limit=10)

        lines = output.splitlines()
        assert len(output.encode("utf-8")) <= 3_000
        assert len(lines) > 2
        assert len(lines) - 2 < 10
        assert lines[0].endswith(f"→ {len(lines) - 2} of 10")
        assert all(len(line.split("\t")) == 5 for line in lines[2:])


def _path_content(*, truncated: bool = False) -> dict[str, Any]:
    return _path_response(
        [
            _server_path(
                ["a", "b", "d", "e"],
                [
                    {"id": "ab", "relation": "supports", "direction": "outgoing"},
                    {"id": "bd", "relation": "supports", "direction": "outgoing"},
                    {"id": "de", "relation": "supports", "direction": "outgoing"},
                ],
            )
        ],
        truncated=truncated,
    )


def _server_path(nodes: list[Any], edges: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "nodes": [{"id": node} if isinstance(node, str) else node for node in nodes],
        "edges": edges,
    }


def _path_response(
    paths: list[dict[str, Any]],
    *,
    source: str = "a",
    target: str = "e",
    truncated: bool = False,
    code: str | None = None,
    depth_limit_reached: bool = False,
) -> dict[str, Any]:
    response = {
        "graph_id": "g-a",
        "a": source,
        "b": target,
        "found": bool(paths),
        "depth": len(paths[0]["edges"]) if paths else None,
        "paths": paths,
        "shown": len(paths),
        "omitted": 0,
        "max_depth": 4,
        "depth_limit_reached": depth_limit_reached,
        "truncated": truncated,
        "cap_bytes": 1500,
    }
    if code is not None:
        response["code"] = code
    return response


class TestGraphPathTools:
    def test_registration(self):
        tools, knowledge = _node_tools(_path_content())
        tool = tools["kg_path"]
        assert tool["parameters"]["required"] == ["graph_id", "source", "target"]
        assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
        assert tool["parameters"]["properties"]["direction"]["enum"] == [
            "outgoing",
            "incoming",
            "both",
        ]
        assert knowledge.calls == []

    def test_shortest_path(self):
        tools, knowledge = _node_tools(_path_content())
        tool = tools["kg_path"]
        result = json.loads(tool["execute"](graph_id="g-a", source="a", target="e", format="json"))
        assert {key: result[key] for key in ("type", "found", "depth", "nodes")} == {
            "type": "kg_path",
            "found": True,
            "depth": 3,
            "nodes": ["a", "b", "d", "e"],
        }
        assert [(step["relation"], step["direction"]) for step in result["path"]] == [
            ("supports", "outgoing")
        ] * 3
        assert (result["truncated"], result["complete"]) == (False, True)
        assert knowledge.mutation_calls == []

    def test_path_uses_bounded_server_path_read(self):
        tools, knowledge = _node_tools(_path_content())
        knowledge.graph_path = MagicMock(return_value=_path_content())
        knowledge.graph_content = MagicMock(side_effect=AssertionError("whole-graph read used"))

        result = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a",
                source="a",
                target="e",
                relations=["supports", "depends_on"],
                direction="both",
                max_depth=3,
                format="json",
            )
        )

        assert result["found"] is True
        knowledge.graph_path.assert_called_once_with(
            "g-a",
            "a",
            "e",
            rels="depends_on,supports",
            direction="both",
            max_depth=3,
        )
        knowledge.graph_content.assert_not_called()
        assert knowledge.mutation_calls == []

    def test_json_and_kgl_preserve_node_and_edge_fields(self):
        tools, knowledge = _node_tools(_path_content())
        tool = tools["kg_path"]
        result = json.loads(tool["execute"](graph_id="g-a", source="a", target="e", format="json"))

        assert {key: result[key] for key in ("type", "found", "depth", "nodes")} == {
            "type": "kg_path",
            "found": True,
            "depth": 3,
            "nodes": ["a", "b", "d", "e"],
        }
        assert result["path"] == result["edges"]
        assert result["edges"] == [
            {"from": "a", "to": "b", "relation": "supports", "direction": "outgoing", "id": "ab"},
            {"from": "b", "to": "d", "relation": "supports", "direction": "outgoing", "id": "bd"},
            {"from": "d", "to": "e", "relation": "supports", "direction": "outgoing", "id": "de"},
        ]
        assert knowledge.mutation_calls == []

        kgl = tool["execute"](graph_id="g-a", source="a", target="e")
        assert kgl.splitlines() == [
            "#kg_path graph=g-a source=a target=e found=true depth=3 truncated=false",
            "path\tfrom\tto\trelation\tdirection\tedge",
            "path\ta\tb\tsupports\toutgoing\tab",
            "path\tb\td\tsupports\toutgoing\tbd",
            "path\td\te\tsupports\toutgoing\tde",
        ]

    def test_shortest_path_tie_break_is_stable(self):
        # The server owns traversal and tie-breaking; the client keeps its first path.
        response = _path_response(
            [
                _server_path(
                    ["a", "b", "d"],
                    [
                        {"id": "ab", "relation": "supports", "direction": "outgoing"},
                        {"id": "bd", "relation": "supports", "direction": "outgoing"},
                    ],
                ),
                _server_path(
                    ["a", "c", "d"],
                    [
                        {"id": "ac", "relation": "depends_on", "direction": "outgoing"},
                        {"id": "cd", "relation": "depends_on", "direction": "outgoing"},
                    ],
                ),
            ],
            target="d",
        )
        tools, _ = _node_tools(response)

        result = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="d", format="json")
        )

        assert result["nodes"] == ["a", "b", "d"]
        assert result["edges"][0]["id"] == "ab"

    def test_relation_and_direction_filters_are_forwarded(self):
        response = _path_response(
            [
                _server_path(
                    ["e", "d", "b", "a"],
                    [
                        {"id": "de", "relation": "supports", "direction": "incoming"},
                        {"id": "bd", "relation": "supports", "direction": "incoming"},
                        {"id": "ab", "relation": "supports", "direction": "incoming"},
                    ],
                )
            ],
            source="e",
            target="a",
        )
        tools, knowledge = _node_tools(response)
        filtered = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a",
                source="e",
                target="a",
                relations="supports",
                direction="incoming",
                format="json",
            )
        )
        assert filtered["nodes"] == ["e", "d", "b", "a"]
        assert {step["direction"] for step in filtered["path"]} == {"incoming"}
        assert knowledge.calls[0]["rels"] == "supports"
        assert knowledge.calls[0]["direction"] == "incoming"

    def test_cycles_terminate_and_zero_depth_is_explicit(self):
        tools, _ = _node_tools(_path_response([_server_path(["a"], [])], source="a", target="a"))
        same = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="a", target="a", max_depth=0, format="json"
            )
        )
        assert {key: same[key] for key in ("found", "depth", "nodes", "path")} == {
            "found": True,
            "depth": 0,
            "nodes": ["a"],
            "path": [],
        }

        tools, _ = _node_tools(_path_response([_server_path(["b"], [])], source="b", target="b"))
        cyclic = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="b", target="b", max_depth=4, format="json"
            )
        )
        assert cyclic["found"] is True
        assert cyclic["depth"] == 0
        assert cyclic["path"] == []

        tools, _ = _node_tools(_path_response([], source="e", target="a"))
        missing = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="e", target="a", max_depth=4, format="json"
            )
        )
        assert missing["found"] is False
        assert missing["code"] == "kg_path_not_found"

    def test_missing_path_preserves_the_established_payload(self):
        tools, _ = _node_tools(_path_response([]))
        missing = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent", format="json")
        )
        assert missing["type"] == "kg_path"
        assert missing["found"] is False
        assert missing["code"] == "kg_path_not_found"
        assert missing["complete"] is True
        assert missing["nodes"] == ["a"]
        assert missing["depth"] == 0
        kgl = tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent")
        assert kgl.splitlines() == [
            "#kg_path graph=g-a source=a target=absent found=false depth=0 truncated=false",
            "# kg_path_not_found",
        ]

    def test_depth_limited_path_is_a_typed_result(self):
        tools, _ = _node_tools(_path_response([], depth_limit_reached=True))
        limited = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="a", target="e", max_depth=2, format="json"
            )
        )
        assert limited["found"] is False
        assert limited["code"] == "kg_path_depth_exceeded"
        assert limited["depth_limit_reached"] is True
        assert limited["nodes"] == ["a"]
        assert limited["depth"] == 0

    def test_truncated_graph_miss_is_not_claimed_complete(self):
        tools, _ = _node_tools(
            _path_response(
                [],
                truncated=True,
                code="kg_path_not_found_in_bounded_search",
            )
        )
        result = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent", format="json")
        )
        assert result["type"] == "kg_path"
        assert result["found"] is False
        assert result["truncated"] is True
        assert result["complete"] is False
        assert result["code"] == "kg_path_not_found_in_bounded_graph"
        assert result["nodes"] == ["a"]
        assert result["depth"] == 0

        kgl = tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent")
        assert kgl.splitlines() == [
            "#kg_path graph=g-a source=a target=absent found=false depth=0 truncated=true",
            "# kg_path_not_found_in_bounded_graph",
        ]

    def test_invalid_controls_do_not_read_the_graph(self):
        tools, knowledge = _node_tools(_path_content())
        for kwargs in (
            {"direction": "sideways"},
            {"max_depth": 0},
            {"max_depth": 17},
            {"relations": 42},
            {"format": "xml"},
        ):
            result = json.loads(
                tools["kg_path"]["execute"](graph_id="g-a", source="a", target="e", **kwargs)
            )
            assert result["type"] == "knowledge_error"
            assert result["code"].startswith("kg_path_")
        assert knowledge.calls == []

    def _capped_path_output(self, format: str) -> str:
        content = _path_response(
            [
                _server_path(
                    [f"n-{index}" for index in range(17)],
                    [
                        {"id": f"e-{index}", "relation": "é" * 1000, "direction": "outgoing"}
                        for index in range(16)
                    ],
                )
            ],
            source="n-0",
            target="n-16",
            truncated=True,
        )
        tools, _ = _node_tools(content)
        raw = tools["kg_path"]["execute"](
            graph_id="β" * 2000,
            source="n-0",
            target="n-16",
            max_depth=16,
            format=format,
        )
        assert len(raw.encode("utf-8")) <= 2500
        return raw

    def test_json_output_stays_within_the_byte_cap(self):
        result = json.loads(self._capped_path_output("json"))
        assert result["type"] == "kg_path"
        assert result["found"] is True
        assert result["depth"] == 16
        assert result["truncated"] is True
        assert result["path"] == result["edges"]

    def test_kgl_output_stays_within_the_byte_cap(self):
        raw = self._capped_path_output("kgl")
        assert raw.startswith("#kg_path")
        assert "[truncated]" in raw


class _FakeConfig:
    project_id = "project-a"


class _FakeClient:
    knowledge: _FakeKnowledge

    def __init__(self, knowledge: _FakeKnowledge):
        self.knowledge = knowledge
        self.config = _FakeConfig()


GRAPHS = [
    {
        "graph_id": "g-a",
        "name": "project-a",
        "kind": "project",
        "project_id": "project-a",
        "status": "active",
        "description": "FWI project knowledge",
    },
    {
        "graph_id": "g-b",
        "name": "experiment-history",
        "kind": "experiment",
        "project_id": None,
        "status": "active",
        "description": "Historical FWI experiments",
    },
    {
        "graph_id": "g-c",
        "name": "institutional",
        "kind": "institutional",
        "project_id": None,
        "status": "active",
        "description": "Institutional diffusion wiki",
    },
]


def _tools(client: _FakeClient) -> dict[str, dict[str, Any]]:
    return {t["name"]: t for t in build_knowledge_graph_tools(client)}


def _fake_client(results: list[dict[str, Any]] | None = None) -> _FakeClient:
    knowledge = _FakeKnowledge(GRAPHS, results or [])
    return _FakeClient(knowledge)


class TestGraphList:
    def test_lists_graphs_for_discovery(self):
        tools = _tools(_fake_client())
        out = json.loads(tools["knowledge_graph_list"]["execute"]())
        assert out["type"] == "knowledge_graphs"
        assert out["count"] == 3
        names = {g["name"] for g in out["graphs"]}
        assert {"project-a", "experiment-history", "institutional"} <= names

    def test_actor_marking_is_per_mutation_not_at_build(self):
        client = _fake_client()
        _tools(client)
        # build must NOT mark the shared client (Studio buttons are human paths)
        assert client.knowledge.actor is None


class TestKnowledgeQuery:
    def test_discovery_selects_relevant_graph(self):
        tools = _tools(_fake_client([{"title": "FWI 2026 run", "score": 0.9}]))
        out = json.loads(tools["knowledge_query"]["execute"](query="previous FWI experiments"))
        selected = {s["name"] for s in out["selection"]["selected_graphs"]}
        assert "experiment-history" in selected
        assert "institutional" not in selected
        assert out["results"][0]["score"] == 0.9

    def test_only_constraint_hard_limits(self):
        client = _fake_client()
        tools = _tools(client)
        out = json.loads(
            tools["knowledge_query"]["execute"](
                query="FWI experiments", only_graphs=["experiment-history"]
            )
        )
        graphs = [s["graph_id"] for s in out["selection"]["selected_graphs"]]
        assert graphs == ["g-b"]
        call = [c for c in client.knowledge.calls if "query" in c][-1]
        assert call["graphs"] == ["g-b"]

    def test_exclusion_wins(self):
        tools = _tools(_fake_client())
        out = json.loads(
            tools["knowledge_query"]["execute"](
                query="institutional diffusion", exclude_graphs=["institutional"]
            )
        )
        names = [s["name"] for s in out["selection"]["selected_graphs"]]
        assert "institutional" not in names

    def test_no_results_flags_insufficiency(self):
        tools = _tools(_fake_client([]))
        out = json.loads(
            tools["knowledge_query"]["execute"](
                query="FAISS experiment X", only_graphs=["project-a"]
            )
        )
        assert out["knowledge_insufficient"] is True
        assert out["requires_user_approval"] is True
        assert "knowledge_graph_propose" in out["next"]


def _lineage_client(payload: dict[str, Any]) -> SimpleNamespace:
    client = SimpleNamespace(knowledge=MagicMock())
    client.knowledge.lineage.return_value = payload
    return client


class TestKgLineage:
    def test_reads_the_bounded_graph_node_lineage_route(self):
        client = _lineage_client({"artifact_id": "n-1", "ancestors": [], "descendants": []})
        client.knowledge.graph_lineage.return_value = {
            "graph_id": "g-1",
            "node_id": "n-1",
            "tree": [
                {
                    "node": {"id": "n-1", "label": "Root", "class": "prov:Entity"},
                    "depth": 0,
                    "direction": "root",
                    "rel": None,
                    "edge_id": None,
                    "indent": "",
                },
                {
                    "node": {"id": "n-0", "label": "Parent", "class": "prov:Activity"},
                    "depth": 1,
                    "direction": "ancestor",
                    "rel": "prov:used",
                    "edge_id": "e-1",
                    "indent": "  ",
                },
            ],
            "depth": 1,
            "max_depth": 2,
            "shown": 2,
            "omitted": 3,
            "depth_limit_reached": True,
            "truncated": True,
            "cap_bytes": 2048,
        }
        tool = _tools(client)["kg_lineage"]

        kgl = tool["execute"](graph_id="g-1", artifact_id="n-1", depth=2)
        structured = json.loads(
            tool["execute"](graph_id="g-1", artifact_id="n-1", depth=2, format="json")
        )

        assert client.knowledge.graph_lineage.call_args_list == [
            call("g-1", "n-1", depth=2),
            call("g-1", "n-1", depth=2),
        ]
        client.knowledge.lineage.assert_not_called()
        client.knowledge.graph_content.assert_not_called()
        assert kgl.startswith(
            "#kg_lineage graph=g-1 node=n-1 depth=1 max_depth=2 shown=2 omitted=3 "
            "depth_limit_reached=true truncated=true cap_bytes=2048\n"
        )
        assert "root\tn-1\tg-1\tprov:Entity\t\tRoot\t" in kgl
        assert "  ancestor\tn-0\tg-1\tprov:Activity\tprov:used\tParent\t" in kgl
        assert structured == client.knowledge.graph_lineage.return_value
        assert len(kgl.encode("utf-8")) <= 2_000
        assert len(json.dumps(structured).encode("utf-8")) <= 2_000

    def test_graph_json_cap_returns_valid_bounded_metadata(self):
        client = _lineage_client({"artifact_id": "n-1", "ancestors": [], "descendants": []})
        client.knowledge.graph_lineage.return_value = {
            "graph_id": "g-1",
            "node_id": "n-1",
            "tree": [
                {
                    "node": {"id": f"n-{index}", "label": "x" * 500},
                    "depth": index,
                    "direction": "ancestor",
                }
                for index in range(10)
            ],
            "depth": 4,
            "max_depth": 4,
            "shown": 10,
            "omitted": 0,
            "depth_limit_reached": True,
            "truncated": False,
            "cap_bytes": 2048,
        }

        output = _tools(client)["kg_lineage"]["execute"](
            graph_id="g-1", artifact_id="n-1", format="json"
        )
        structured = json.loads(output)

        assert len(output.encode("utf-8")) <= 2_000
        assert structured["output_truncated"] is True
        assert structured["depth_limit_reached"] is True
        assert structured["cap_bytes"] == 2048
        assert len(structured["tree"]) < 10

    def test_kgl_contains_escaped_rows_and_graph_provenance(self):
        payload = {
            "artifact_id": "root",
            "graph_id": "g-root",
            "ancestors": [
                {
                    "artifact_id": "a-1",
                    "graph_id": "g-ancestor",
                    "artifact_type": "knowledge",
                    "title": "bad\tinject\nnext",
                    "edge_kind": "derived_from",
                    "created_at": "2026-01-01",
                }
            ],
            "descendants": [
                {
                    "artifact_id": "d-1",
                    "artifact_type": "a2l",
                    "title": "Child",
                    "edge_kind": "derived",
                }
            ],
        }
        client = _lineage_client(payload)

        output = _tools(client)["kg_lineage"]["execute"](artifact_id="root")

        lines = output.splitlines()
        assert lines[0].startswith("#kg_lineage artifact=root graph=g-root")
        assert "ancestors=1 descendants=1" in lines[0]
        assert lines[2].split("\t") == ["artifact", "root", "g-root", "knowledge", "", "", ""]
        assert lines[3].split("\t") == [
            "ancestor",
            "a-1",
            "g-ancestor",
            "knowledge",
            "derived_from",
            "bad inject next",
            "2026-01-01",
        ]
        assert lines[4].split("\t") == [
            "descendant",
            "d-1",
            "g-root",
            "a2l",
            "derived",
            "Child",
            "",
        ]
        client.knowledge.lineage.assert_called_once_with("root", project_id=None, depth=3)

    def test_json_preserves_the_whole_response_and_forwards_depth(self):
        payload = {
            "artifact_id": "root",
            "ancestors": [],
            "descendants": [],
            "untrusted_extra": {"text": "x" * 5000},
        }
        client = _lineage_client(payload)

        output = _tools(client)["kg_lineage"]["execute"](
            artifact_id="root", project_id="proj-a", depth=4, format="json"
        )

        assert json.loads(output) == payload
        assert len(output.encode("utf-8")) > 2000
        client.knowledge.lineage.assert_called_once_with("root", project_id="proj-a", depth=4)

    def test_kgl_is_byte_bounded_and_reports_truncation(self):
        payload = {
            "artifact_id": "root",
            "ancestors": [{"artifact_id": f"a-{index}", "title": "é" * 500} for index in range(40)],
            "descendants": [{"artifact_id": "d-1", "title": "omitted"}],
        }
        client = _lineage_client(payload)

        output = _tools(client)["kg_lineage"]["execute"](artifact_id="root", depth=4)

        assert len(output.encode("utf-8")) <= 2000
        assert output.splitlines()[2].startswith("artifact\troot\t")
        assert "# truncated:" in output
        assert "rows omitted" in output
        assert client.knowledge.lineage.call_count == 1

    def test_transport_failure_is_a_structured_tool_error(self):
        client = _lineage_client({})
        client.knowledge.lineage.side_effect = RuntimeError("connection lost")

        output = json.loads(_tools(client)["kg_lineage"]["execute"](artifact_id="root"))

        assert output["type"] == "knowledge_error"
        assert output["code"] == "kg_lineage_failed"
        assert "connection lost" in output["message"]
        assert client.knowledge.lineage.call_count == 1

    def test_invalid_input_never_calls_the_client(self):
        client = _lineage_client({})
        tool = _tools(client)["kg_lineage"]

        bad_format = json.loads(tool["execute"](artifact_id="root", format="xml"))
        bad_depth = json.loads(tool["execute"](artifact_id="root", depth=5))
        missing_id = json.loads(tool["execute"](artifact_id=""))

        assert bad_format["code"] == "kg_lineage_format_invalid"
        assert bad_depth["code"] == "kg_lineage_input_invalid"
        assert missing_id["code"] == "kg_lineage_input_invalid"
        client.knowledge.lineage.assert_not_called()

    def test_read_only_platform_registration_and_schema(self):
        client = _lineage_client({"artifact_id": "root", "ancestors": [], "descendants": []})
        tool = _tools(client)["kg_lineage"]
        properties = tool["parameters"]["properties"]

        assert tool["parameters"]["required"] == ["artifact_id"]
        assert properties["depth"]["default"] == 3
        assert properties["format"]["default"] == "kgl"
        assert set(properties) == {"artifact_id", "graph_id", "depth", "project_id", "format"}
        builtins = {item["name"]: item for item in get_builtin_tools(client)}
        assert builtins["kg_lineage"]["concurrency_safe"] is True
        assert is_platform_tool(tool)
        manager = PermissionManager(mode=PermissionMode.AUTO_SAFE)
        assert manager.check("kg_lineage", {"artifact_id": "root"}) is True


class TestKgSearch:
    def test_registration_has_kgl_default_and_keeps_legacy_schema(self):
        tools = _tools(_fake_client())

        search = tools["kg_search"]
        properties = search["parameters"]["properties"]
        assert properties["format"]["type"] == "string"
        assert properties["format"]["enum"] == ["kgl", "json"]
        assert properties["format"]["default"] == "kgl"
        assert set(properties) == {
            "query",
            "graphs",
            "exclude_graphs",
            "only_graphs",
            "discovery",
            "project_id",
            "format",
        }
        assert "format" not in tools["knowledge_query"]["parameters"]["properties"]

    def test_json_is_the_same_single_query_as_the_legacy_alias(self):
        legacy_client = _fake_client([_FUSED_HIT])
        search_client = _fake_client([_FUSED_HIT])
        legacy_tools = _tools(legacy_client)
        search_tools = _tools(search_client)
        kwargs = {"query": "MERMAID", "only_graphs": ["g-a"], "discovery": False}

        legacy = json.loads(legacy_tools["knowledge_query"]["execute"](**kwargs))
        search = json.loads(search_tools["kg_search"]["execute"](format="json", **kwargs))

        assert search == legacy
        assert search_client.knowledge.calls == legacy_client.knowledge.calls
        assert sum("query" in call for call in search_client.knowledge.calls) == 1

    def test_kgl_is_deterministic_and_sanitizes_tsv_cells(self):
        hit = dict(
            _FUSED_HIT,
            title="title\twith\nlines\u202e",
            content="content\twith\nlines\u200b",
        )
        client = _fake_client([hit])
        tools = _tools(client)

        default = tools["kg_search"]["execute"](query="q\nquery")
        explicit = tools["kg_search"]["execute"](query="q\nquery", format="kgl")

        assert default == explicit
        lines = default.splitlines()
        assert lines[0] == "#kg_search q=q query → 1 of 1"
        assert lines[1] == "h\tid\tgraph\tscore\ttitle\tcontent"
        assert lines[2].split("\t") == [
            "node-7",
            "node-7",
            "g-a",
            "0.42",
            "title with lines",
            "content with lines",
        ]
        assert "\u202e" not in default and "\u200b" not in default

    def test_kgl_page_is_bounded_in_utf8_bytes(self):
        hits = [
            dict(
                _FUSED_HIT,
                source_id=f"node-{n}",
                title="title-" + "x" * 130,
                content="🙂" * 200,
            )
            for n in range(10)
        ]
        out = _tools(_fake_client(hits))["kg_search"]["execute"](query="cap")

        assert len(out.encode("utf-8")) <= 2500
        lines = out.splitlines()
        assert lines[0].startswith("#kg_search q=cap → ")
        assert lines[0].endswith(" of 10")
        assert lines[1] == "h\tid\tgraph\tscore\ttitle\tcontent"
        assert 0 < len(lines) - 2 < len(hits)
        assert all(len(line.split("\t")) == 6 for line in lines[2:])

    def test_kgl_cap_includes_an_oversized_query_header(self):
        out = _tools(_fake_client([]))["kg_search"]["execute"](query="🙂" * 2000)

        assert len(out.encode("utf-8")) <= 2500
        assert out.splitlines()[1] == "h\tid\tgraph\tscore\ttitle\tcontent"

    def test_malformed_rows_do_not_hide_a_valid_row(self):
        valid = {
            "source_id": "node-7",
            "node_id": "node-7",
            "graph_id": "g-a",
            "score": 0.42,
            "title": "MERMAID catalog",
            "content": "chunk text",
        }

        out = _kgl_search_result(
            "q",
            {"results": [None, 7, "bad", [], valid], "total_results": 5},
        )

        assert out.splitlines() == [
            "#kg_search q=q → 1 of 5",
            "h\tid\tgraph\tscore\ttitle\tcontent",
            "node-7\tnode-7\tg-a\t0.42\tMERMAID catalog\tchunk text",
        ]

    def test_malformed_results_container_has_no_renderable_rows(self):
        for results in (None, {"node-7": {}}, "node-7", 7, True):
            out = _kgl_search_result("q", {"results": results, "total_results": 1})

            assert out.splitlines() == [
                "#kg_search q=q → 0 of 1",
                "h\tid\tgraph\tscore\ttitle\tcontent",
            ]

    def test_graph_constraints_reach_the_one_query(self):
        client = _fake_client([_FUSED_HIT])
        tools = _tools(client)

        out = tools["kg_search"]["execute"](
            query="MERMAID",
            graphs=["g-b"],
            exclude_graphs=["g-b"],
            only_graphs=["g-a"],
            discovery=False,
            project_id="project-a",
        )

        assert out.startswith("#kg_search")
        calls = [call for call in client.knowledge.calls if "query" in call]
        assert len(calls) == 1
        assert calls[0]["query"] == "MERMAID"
        assert calls[0]["project_id"] == "project-a"
        assert calls[0]["graphs"] == ["g-a"]

    def test_errors_remain_structured_and_invalid_format_does_not_query(self):
        client = _fake_client([_FUSED_HIT])
        tools = _tools(client)

        invalid = json.loads(tools["kg_search"]["execute"](query="x", format="xml"))
        assert invalid["type"] == "knowledge_error"
        assert invalid["code"] == "kg_search_format_invalid"
        assert not any("query" in call for call in client.knowledge.calls)

        class FailingKnowledge(_FakeKnowledge):
            def query(self, query, **kwargs):
                raise RuntimeError("query unavailable")

        failing = _FakeClient(FailingKnowledge(GRAPHS, []))
        error = json.loads(_tools(failing)["kg_search"]["execute"](query="x"))
        assert error == {
            "type": "knowledge_error",
            "code": "knowledge_query_failed",
            "message": "query unavailable",
            "details": {},
        }

    def test_results_join_the_existing_taint_fence(self):
        output = _tools(_fake_client([_FUSED_HIT]))["kg_search"]["execute"](query="q")

        registry = TaintRegistry()
        assert registry.register("kg_search", output) > 0
        segments = registry.export_segments()
        assert segments
        assert {segment.taint_class for segment in segments} == {"rag_chunk"}
        assert {segment.source_tool for segment in segments} == {"kg_search"}
        assert registry.is_tainted({"text": segments[0].text_excerpt}) == "rag_chunk"

    def test_builtin_catalog_marks_the_read_concurrency_safe(self):
        tools = {tool["name"]: tool for tool in get_builtin_tools(MagicMock())}

        assert tools["kg_search"]["concurrency_safe"] is True


def _kg_claims_client() -> MagicMock:
    client = MagicMock()
    client.knowledge.graph_claims.return_value = [
        {
            "claim_id": "c-1",
            "kind": "finding",
            "status": "current",
            "valid": True,
            "valid_from": "2026-01-01",
            "valid_to": None,
            "evidence_ids": ["e-1", "e-2"],
            "statement": "A governed finding",
        },
        *[
            {
                "claim_id": f"c-{index}",
                "kind": "hypothesis",
                "status": "candidate",
                "valid": False,
                "evidence": [f"e-{index}"],
                "reason": "awaiting verification",
                "statement": "é" * 400,
            }
            for index in range(2, 10)
        ],
    ]
    return client


def test_kg_claims_returns_bounded_kgl():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]

    raw = tool["execute"](graph_id="g-a")

    assert raw.startswith("#kg_claims graph=g-a → ")
    assert "current" in raw
    assert "finding" in raw
    assert "True" in raw
    assert "e-1" in raw
    assert "A governed finding" in raw
    assert "[truncated]" in raw
    assert len(raw.encode("utf-8")) <= 2_000
    client.knowledge.graph_claims.assert_called_once_with(
        "g-a", status=None, kind=None, valid=None, limit=21
    )


def test_kg_claims_forwards_subject_filter():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]

    raw = tool["execute"](graph_id="g-a", subject="node-7", format="json")

    payload = json.loads(raw)
    _assert_kg_claims_json_payload(payload)
    client.knowledge.graph_claims.assert_called_once_with(
        "g-a", status=None, kind=None, valid=None, limit=21, subject="node-7"
    )
    assert tool["parameters"]["properties"]["subject"]["type"] == "string"


def _assert_kg_claims_json_payload(payload: dict[str, Any]) -> None:
    assert payload["type"] == "kg_claims"
    assert payload["graph_id"] == "g-a"
    assert payload["claims"][0]["status"] == "current"
    assert payload["claims"][0]["kind"] == "finding"
    assert payload["claims"][0]["valid"] is True
    assert payload["claims"][0]["evidence"] == ["e-1", "e-2"]


def test_kg_claims_supports_bounded_json_and_filters():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]

    raw = tool["execute"](
        graph_id="g-a", status="CURRENT", kind="finding", valid=False, limit=1, format="json"
    )
    payload = json.loads(raw)

    _assert_kg_claims_json_payload(payload)
    assert len(raw.encode("utf-8")) <= 2_000
    client.knowledge.graph_claims.assert_called_once_with(
        "g-a", status="current", kind="finding", valid=False, limit=2
    )
    assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
    assert tool["concurrency_safe"] is True
    assert tool["requires_platform"] is True
    assert is_platform_tool(tool)
    assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_claims", {}) is True


def test_kg_claims_limit_bounds_the_rendered_page():
    client = _kg_claims_client()
    client.knowledge.graph_claims.return_value = [
        {"claim_id": f"c-{index}", "statement": "A finding"} for index in range(3)
    ]

    payload = json.loads(
        _tools(client)["kg_claims"]["execute"](graph_id="g-a", limit=1, format="json")
    )

    assert payload["count"] == 1
    assert payload["total"] == 3
    assert payload["truncated"] is True
    assert [claim["claim_id"] for claim in payload["claims"]] == ["c-0"]


def _assert_kg_claims_extra_row_json(out: str) -> None:
    payload = json.loads(out)
    assert payload["count"] == 2
    assert payload["total"] == 3
    assert payload["truncated"] is True
    assert [claim["claim_id"] for claim in payload["claims"]] == ["claim-0", "claim-1"]


def _assert_kg_claims_extra_row_kgl(out: str) -> None:
    assert out.splitlines()[0] == "#kg_claims graph=g-a → 2 of 3"
    assert out.splitlines()[-1] == "# [truncated]"
    assert len(out.splitlines()) == 5
    assert "claim-2" not in out


def test_kg_claims_requests_one_extra_row_to_report_truncation():
    client = _kg_claims_client()
    claims = [{"claim_id": f"claim-{index}"} for index in range(3)]

    def graph_claims(_graph_id: str, *, limit: int, **_kwargs: Any) -> list[dict[str, str]]:
        return claims[:limit]

    client.knowledge.graph_claims.side_effect = graph_claims
    tool = _tools(client)["kg_claims"]

    for output_format in ("kgl", "json"):
        out = tool["execute"](graph_id="g-a", limit=2, format=output_format)
        if output_format == "json":
            _assert_kg_claims_extra_row_json(out)
        else:
            _assert_kg_claims_extra_row_kgl(out)

    assert client.knowledge.graph_claims.call_args_list == [
        call("g-a", status=None, kind=None, valid=None, limit=3),
        call("g-a", status=None, kind=None, valid=None, limit=3),
    ]


def test_kg_claims_rejects_invalid_filters():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]

    for kwargs in (
        {"graph_id": "g-a", "status": "unknown"},
        {"graph_id": "g-a", "valid": "yes"},
        {"graph_id": "g-a", "limit": 0},
        {"graph_id": "g-a", "format": "xml"},
    ):
        error = json.loads(tool["execute"](**kwargs))
        assert error["type"] == "knowledge_error"
        assert error["code"].startswith("kg_claims_")
        assert len(json.dumps(error).encode("utf-8")) <= 2_000
    client.knowledge.graph_claims.assert_not_called()


def test_kg_claims_bounds_transport_errors():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]
    client.knowledge.graph_claims.side_effect = RuntimeError("é" * 2_000)
    error_raw = tool["execute"](graph_id="g-a")
    error = json.loads(error_raw)
    assert error["type"] == "knowledge_error"
    assert error["code"] == "kg_claims_failed"
    assert len(error_raw.encode("utf-8")) <= 2_000


def _kg_runs_client() -> MagicMock:
    client = MagicMock()
    client.knowledge.graph_runs.return_value = {
        "graph_id": "g-a",
        "class": "r4:Run",
        "rows": [
            {
                "id": "run-a",
                "label": "Run A",
                "class": "r4:Run",
                "node_type": "entity",
                "tier": "E",
                "attrs": {"r4:runKey": "key-a", "r4:workflow": "wf-a"},
            },
            {
                "id": "run-b",
                "label": "Run B",
                "class": "r4:Run",
                "node_type": "entity",
                "tier": "E",
                "attrs": {"r4:runKey": "key-a", "r4:workflow": "wf-b"},
            },
        ],
        "shown": 2,
        "total": 3,
        "total_capped": False,
        "hidden": {"invalidated": 1},
        "more": True,
        "next_cursor": "cursor-2",
        "cap_bytes": 3000,
    }
    return client


def _assert_kg_runs_page(structured: dict[str, Any], client: MagicMock) -> None:
    assert structured["rows"] == client.knowledge.graph_runs.return_value["rows"]
    assert structured["shown"] == 2
    assert structured["total"] == 3
    assert structured["more"] is True
    assert structured["next_cursor"] == "cursor-2"
    assert structured["hidden"] == {"invalidated": 1}
    assert "loops" not in structured


def _assert_kg_runs_kgl(kgl: str) -> None:
    assert kgl.splitlines()[1] == "h\tid\trun_key"
    assert kgl.splitlines()[2].split("\t") == ["run-a", "run-a", "key-a"]
    assert kgl.splitlines()[3].split("\t") == ["run-b", "run-b", "key-a"]
    assert "next_cursor=cursor-2" in kgl
    assert len(kgl.encode("utf-8")) <= 2_000


def test_kg_runs_reads_exact_run_key_from_umrs():
    client = _kg_runs_client()
    tool = _tools(client)["kg_runs"]
    structured = json.loads(
        tool["execute"](graph_id="g-a", run_key="key-a", limit=2, format="json")
    )
    client.knowledge.graph_runs.assert_called_once_with("g-a", "key-a", limit=2, cursor=None)
    _assert_kg_runs_page(structured, client)
    _assert_kg_runs_kgl(tool["execute"](graph_id="g-a", run_key="key-a", limit=2))
    client.list_loops.assert_not_called()


def test_kg_runs_forwards_next_cursor_and_keeps_empty_results_explicit():
    client = _kg_runs_client()
    tool = _tools(client)["kg_runs"]

    tool["execute"](graph_id="g-a", run_key="key-a", cursor="cursor-2")
    client.knowledge.graph_runs.assert_called_once_with("g-a", "key-a", limit=20, cursor="cursor-2")

    client.knowledge.graph_runs.reset_mock()
    client.knowledge.graph_runs.return_value = {
        "graph_id": "g-a",
        "class": "r4:Run",
        "rows": [],
        "shown": 0,
        "total": 0,
        "hidden": {"invalidated": 0},
        "more": False,
        "next_cursor": None,
    }
    empty = json.loads(tool["execute"](graph_id="g-a", run_key="absent", format="json"))
    assert empty["rows"] == []
    assert empty["shown"] == 0
    assert empty["total"] == 0
    assert empty["more"] is False
    assert empty["next_cursor"] is None
    assert "0 of 0" in tool["execute"](graph_id="g-a", run_key="absent")
    client.list_loops.assert_not_called()


def test_kg_runs_validates_inputs_before_reading():
    client = _kg_runs_client()
    tool = _tools(client)["kg_runs"]

    for kwargs in (
        {"run_key": "key-a"},
        {"graph_id": "g-a"},
        {"graph_id": "g-a", "run_key": " "},
        {"graph_id": "g-a", "run_key": "key-a", "limit": 0},
        {"graph_id": "g-a", "run_key": "key-a", "limit": 51},
        {"graph_id": "g-a", "run_key": "key-a", "cursor": 2},
        {"graph_id": "g-a", "run_key": "key-a", "format": "xml"},
    ):
        error = json.loads(tool["execute"](**kwargs))
        assert error["type"] == "knowledge_error"
        assert error["code"].startswith("kg_runs_")
        assert len(json.dumps(error).encode("utf-8")) <= 2_000
    client.knowledge.graph_runs.assert_not_called()
    client.list_loops.assert_not_called()


def test_kg_runs_bounds_transport_errors():
    client = _kg_runs_client()
    tool = _tools(client)["kg_runs"]
    client.knowledge.graph_runs.side_effect = RuntimeError("read unavailable " + "x" * 5_000)

    raw = tool["execute"](graph_id="g-a", run_key="key-a")

    error = json.loads(raw)
    assert error["type"] == "knowledge_error"
    assert error["code"] == "kg_runs_failed"
    assert len(raw.encode("utf-8")) <= 2_000


def _kg_runs_large_page(client: MagicMock) -> None:
    page = client.knowledge.graph_runs.return_value
    page["rows"] = [
        {
            "id": f"run-{index}",
            "label": "x" * 500,
            "class": "r4:Run",
            "attrs": {"r4:runKey": "key-a", "payload": "y" * 500},
        }
        for index in range(20)
    ]
    page["shown"] = 20
    page["total"] = 20


def _assert_kg_runs_capped_json(payload: dict[str, Any]) -> None:
    assert payload["rows"]
    assert payload["rows"][0]["attrs"]["r4:runKey"] == "key-a"
    assert payload["shown"] == len(payload["rows"])
    assert payload["total"] == 20
    assert payload["more"] is True
    assert payload["next_cursor"] is None
    assert payload["retry"] == "request a smaller limit"
    assert payload["output_truncated"] is True


def test_kg_runs_json_cap_preserves_page_metadata():
    client = _kg_runs_client()
    _kg_runs_large_page(client)
    tool = _tools(client)["kg_runs"]
    raw = tool["execute"](graph_id="g-a", run_key="key-a", format="json")
    assert len(raw.encode("utf-8")) <= 2_000
    _assert_kg_runs_capped_json(json.loads(raw))
    kgl = tool["execute"](graph_id="g-a", run_key="key-a")
    assert kgl.splitlines()[1] == "h\tid\trun_key"
    assert kgl.splitlines()[2].split("\t") == ["run-0", "run-0", "key-a"]
    assert "next_cursor=cursor-2" in kgl
    assert len(kgl.encode("utf-8")) <= 2_000


def _kg_runs_clipped_page(client: MagicMock) -> None:
    page = client.knowledge.graph_runs.return_value
    page["rows"] = [{"id": f"run-{index}-" + "r" * 250} for index in range(20)]
    page["shown"] = 20
    page["total"] = 20


def test_kg_runs_kgl_keeps_exact_key_when_server_clips_attributes():
    client = _kg_runs_client()
    _kg_runs_clipped_page(client)
    run_key = "k" * 500
    kgl = _tools(client)["kg_runs"]["execute"](graph_id="g-a", run_key=run_key)
    first_row = kgl.splitlines()[2].split("\t")
    assert first_row[0] == "run-0-" + "r" * 250
    assert first_row[2] == run_key
    assert "next_cursor=" not in kgl
    assert len(kgl.encode("utf-8")) <= 2_000


def test_kg_runs_kgl_cap_bounds_multibyte_run_key():
    client = _kg_runs_client()
    page = client.knowledge.graph_runs.return_value
    page["rows"] = []
    page["shown"] = 0
    page["total"] = 0
    page["more"] = False
    page["next_cursor"] = None
    run_key = "🙂" * 500

    kgl = _tools(client)["kg_runs"]["execute"](graph_id="g-a", run_key=run_key)

    assert len(kgl.encode("utf-8")) <= 2_000
    assert "# no exact run_key matches" in kgl


class TestKgRuns:
    def _assert_registration(self, tool: dict[str, Any]) -> None:
        assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
        assert tool["parameters"]["properties"]["format"]["default"] == "kgl"
        assert tool["parameters"]["required"] == ["graph_id", "run_key"]
        assert tool["concurrency_safe"] is True
        assert tool["requires_platform"] is True
        assert is_platform_tool(tool)
        assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_runs", {}) is True

    def test_registration_rendering_and_cap(self):
        client = _kg_runs_client()
        tool = _tools(client)["kg_runs"]
        self._assert_registration(tool)
        raw = tool["execute"](graph_id="g-a", run_key="key-a", format="json")
        assert len(raw.encode("utf-8")) <= 2_000
        assert json.loads(raw)["rows"] == client.knowledge.graph_runs.return_value["rows"]
        assert len(tool["execute"](graph_id="g-a", run_key="key-a").encode("utf-8")) <= 2_000
        assert client.knowledge.graph_runs.call_count == 2
        client.list_loops.assert_not_called()
        client.start_loop.assert_not_called()
        client.stop_loop.assert_not_called()
        client.pause_loop.assert_not_called()
        client.resume_loop.assert_not_called()


class _SufficiencyKnowledge(_FakeKnowledge):
    """A K3 server that reports C2's sufficiency (ADR-093 C7)."""

    def __init__(self, results: list[dict[str, Any]], status: str):
        super().__init__(GRAPHS, results)
        self._status = status

    def query(self, query, **kwargs):
        payload = super().query(query, **kwargs)
        payload["query"]["sufficiency"] = {"status": self._status, "basis": "z_null"}
        return payload


_FUSED_HIT = {
    "title": "MERMAID catalog",
    "score": 0.42,
    "source_id": "node-7",
    "content": "chunk text",
    "metadata": {
        "graph_id": "g-a",
        "graph_name": "project-a",
        "node_type": "chunk",
        "lanes": ["embeddings", "rag"],
    },
}


class TestKnowledgeQueryHitsAndSufficiency:
    """ADR-093 C10: hits keep their handle, kind and lanes (KGC-04);
    knowledge_insufficient follows the server's sufficiency (LIVE-06)."""

    def _run(self, knowledge: _FakeKnowledge) -> dict[str, Any]:
        tools = _tools(_FakeClient(knowledge))
        return json.loads(
            tools["knowledge_query"]["execute"](query="FWI catalog", only_graphs=["project-a"])
        )

    def test_hit_keeps_source_id_node_type_and_lanes(self):
        out = self._run(_FakeKnowledge(GRAPHS, [_FUSED_HIT]))

        hit = out["results"][0]
        assert hit["source_id"] == "node-7"
        assert hit["node_type"] == "chunk"
        assert hit["lanes"] == ["embeddings", "rag"]
        assert hit["graph_id"] == "g-a"

    def test_single_lane_hit_reports_its_lane(self):
        hit = dict(_FUSED_HIT, metadata={"node_type": "paper", "lane": "similarity"})

        out = self._run(_FakeKnowledge(GRAPHS, [hit]))

        assert out["results"][0]["lanes"] == ["similarity"]

    def test_insufficient_verdict_flags_even_with_results(self):
        out = self._run(_SufficiencyKnowledge([_FUSED_HIT], "insufficient"))

        assert out["total_results"] == 1
        assert out["knowledge_insufficient"] is True
        assert out["sufficiency"]["status"] == "insufficient"

    def test_sufficient_verdict_does_not_flag(self):
        out = self._run(_SufficiencyKnowledge([_FUSED_HIT], "sufficient"))

        assert "knowledge_insufficient" not in out
        assert out["sufficiency"]["basis"] == "z_null"

    def test_older_server_without_sufficiency_flags_on_zero_results(self):
        out = self._run(_FakeKnowledge(GRAPHS, []))

        assert out["knowledge_insufficient"] is True
        assert "sufficiency" not in out

    def test_an_unknown_verdict_falls_back_to_zero_results(self):
        """K3 says ``unknown`` when no dense or lexical lane ran (catalogue
        only, no encoder): nothing found must still flag (integrator, 2026-10-10)."""
        empty = self._run(_SufficiencyKnowledge([], "unknown"))
        found = self._run(_SufficiencyKnowledge([_FUSED_HIT], "unknown"))

        assert empty["knowledge_insufficient"] is True
        assert "knowledge_insufficient" not in found


def _kg_proposals_client(rows: Any = None) -> MagicMock:
    client = MagicMock()
    client.knowledge.graph_proposals.return_value = (
        [
            {
                "proposal_id": "gp-1",
                "status": "pending",
                "reason": "Add the supporting relation",
                "proposed_operations": [
                    {
                        "operation": "add_edge",
                        "parameters": {"from": "n1", "to": "n2", "label": "supports"},
                    }
                ],
            },
            {
                "proposal_id": "gp-2",
                "status": "pending",
                "reason": "Record a missing result",
                "proposed_operations": ["ingest result.json"],
            },
        ]
        if rows is None
        else rows
    )
    return client


def test_kg_proposals_lists_bounded_pending_rows():
    client = _kg_proposals_client()
    tool = _tools(client)["kg_proposals"]

    raw = tool["execute"](graph_id="graph/α", status="pending", limit=2, format="json")
    payload = json.loads(raw)

    client.knowledge.graph_proposals.assert_called_once_with("graph/α", status="pending", limit=2)
    assert payload == {
        "type": "kg_proposals",
        "graph_id": "graph/α",
        "status": "pending",
        "limit": 2,
        "total": 2,
        "shown": 2,
        "omitted": 0,
        "cap_bytes": 2_000,
        "proposals": [
            {
                "proposal_id": "gp-1",
                "status": "pending",
                "reason": "Add the supporting relation",
                "proposed_operations": [
                    {
                        "operation": "add_edge",
                        "parameters": {"from": "n1", "to": "n2", "label": "supports"},
                    }
                ],
            },
            {
                "proposal_id": "gp-2",
                "status": "pending",
                "reason": "Record a missing result",
                "proposed_operations": ["ingest result.json"],
            },
        ],
        "truncated": False,
    }
    assert "diff" not in payload["proposals"][0]
    assert len(raw.encode("utf-8")) <= 2_000

    kgl = tool["execute"](graph_id="graph/α", status="pending", limit=2)
    assert (
        kgl.startswith("#kg_proposals graph=graph/α status=pending → 2 of 2"),
        "proposal_id\tstatus\treason\tproposed_operations" in kgl,
        "gp-1\tpending\tAdd the supporting relation\t" in kgl,
        '"operation":"add_edge"' in kgl,
        len(kgl.encode("utf-8")) <= 2_000,
    ) == (True, True, True, True, True)
    assert (
        client.knowledge.graph_propose.call_count,
        client.knowledge.graph_decide.call_count,
    ) == (0, 0)


def test_kg_proposals_registration_and_defaults():
    client = _kg_proposals_client([])
    tool = _tools(client)["kg_proposals"]

    payload = json.loads(tool["execute"](graph_id="g-a", format="json"))

    client.knowledge.graph_proposals.assert_called_once_with("g-a", status=None, limit=100)
    assert payload["shown"] == 0
    assert (
        tool["parameters"]["required"],
        tool["parameters"]["properties"]["status"]["enum"],
        tool["parameters"]["properties"]["limit"],
        tool["parameters"]["properties"]["format"]["enum"],
        tool["concurrency_safe"],
        tool["requires_platform"],
        is_platform_tool(tool),
        PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_proposals", {}),
    ) == (
        ["graph_id"],
        ["pending", "approved", "declined", "executed"],
        {"type": "integer", "minimum": 1, "maximum": 100, "default": 100},
        ["kgl", "json"],
        True,
        True,
        True,
        True,
    )
    builtin = {item["name"]: item for item in get_builtin_tools(MagicMock())}
    assert builtin["kg_proposals"]["concurrency_safe"] is True


@pytest.mark.parametrize(
    "arguments",
    [
        {},
        {"graph_id": ""},
        {"graph_id": "   "},
        {"graph_id": None},
        {"graph_id": 7},
        {"graph_id": "g-a", "status": ""},
        {"graph_id": "g-a", "status": "unknown"},
        {"graph_id": "g-a", "status": 1},
        {"graph_id": "g-a", "limit": True},
        {"graph_id": "g-a", "limit": 0},
        {"graph_id": "g-a", "limit": 101},
        {"graph_id": "g-a", "limit": 1.5},
        {"graph_id": "g-a", "limit": "2"},
        {"graph_id": "g-a", "format": "xml"},
        {"graph_id": "g-a", "format": []},
        {"graph_id": "g-a", "format": "JSON"},
    ],
)
def test_kg_proposals_rejects_invalid_input_without_reading(arguments):
    client = _kg_proposals_client()

    raw = _tools(client)["kg_proposals"]["execute"](**arguments)
    error = json.loads(raw)

    assert error["type"] == "knowledge_error"
    assert error["code"] in {"kg_proposals_input_invalid", "kg_proposals_format_invalid"}
    assert len(raw.encode("utf-8")) <= 2_000
    client.knowledge.graph_proposals.assert_not_called()


@pytest.mark.parametrize(
    "response",
    [
        RuntimeError("é" * 2_000),
        {"proposals": []},
        [{"proposal_id": "gp-1"}, "not-an-object"],
        [{"proposal_id": "gp-1", "proposed_operations": "not-a-list"}],
        [{"proposal_id": "gp-1", "proposed_operations": [None]}],
    ],
)
def test_kg_proposals_bounds_transport_and_malformed_response_errors(response):
    client = _kg_proposals_client()
    if isinstance(response, Exception):
        client.knowledge.graph_proposals.side_effect = response
    else:
        client.knowledge.graph_proposals.return_value = response

    raw = _tools(client)["kg_proposals"]["execute"](graph_id="g-a")
    error = json.loads(raw)

    assert error["type"] == "knowledge_error"
    assert error["code"] in {"kg_proposals_failed", "kg_proposals_invalid_response"}
    assert len(raw.encode("utf-8")) <= 2_000


def test_kg_proposals_json_and_kgl_report_byte_truncation():
    rows = [
        {
            "proposal_id": f"gp-{index}",
            "status": "pending",
            "reason": "理由🙂" * 100,
            "proposed_operations": [{"operation": "add_node", "text": "内容🙂" * 100}],
        }
        for index in range(20)
    ]
    client = _kg_proposals_client(rows)
    tool = _tools(client)["kg_proposals"]

    raw = tool["execute"](graph_id="g-a", limit=20, format="json")
    payload = json.loads(raw)
    kgl = tool["execute"](graph_id="g-a", limit=20)

    assert (
        len(raw.encode("utf-8")) <= 2_000,
        payload["truncated"],
        payload["shown"] < payload["total"] == 20,
        payload["omitted"] == 20 - payload["shown"],
        payload["cap_bytes"],
    ) == (True, True, True, True, 2_000)
    assert (
        len(kgl.encode("utf-8")) <= 2_000,
        "# [truncated] omitted=" in kgl,
        "cap_bytes=2000" in kgl,
    ) == (True, True, True)
    assert (
        client.knowledge.graph_propose.call_count,
        client.knowledge.graph_decide.call_count,
    ) == (0, 0)


def test_kg_proposals_kgl_marks_clipped_fields():
    client = _kg_proposals_client(
        [
            {
                "proposal_id": "gp-long",
                "status": "pending",
                "reason": "r" * 200,
                "proposed_operations": [{"operation": "add_node"}],
            }
        ]
    )

    raw = _tools(client)["kg_proposals"]["execute"](graph_id="g-a")

    assert "# [truncated]" in raw
    assert "omitted=0" in raw
    assert len(raw.encode("utf-8")) <= 2_000


class TestProposalFlow:
    def test_propose_stages_without_mutating(self):
        client = _fake_client()
        tools = _tools(client)
        out = json.loads(
            tools["knowledge_graph_propose"]["execute"](
                graph_id="g-b", reason="missing experiment X", source_artifacts=["exp-x.json"]
            )
        )
        assert out["type"] == "knowledge_graph_proposal"
        assert out["proposal"]["status"] == "pending"
        assert "STOP" in out["next"]
        # No query/ingest calls happened — only the proposal
        assert not any("query" in c for c in client.knowledge.calls)

    def test_propose_requires_reason(self):
        tools = _tools(_fake_client())
        out = json.loads(tools["knowledge_graph_propose"]["execute"](graph_id="g-b", reason=""))
        assert out["code"] == "proposal_invalid"

    def test_decide_approve(self):
        tools = _tools(_fake_client())
        out = json.loads(
            tools["knowledge_graph_decide"]["execute"](proposal_id="gp-1", approved=True)
        )
        assert out["proposal"]["status"] == "approved"
        assert "proposal_id" in out["next"] or "provenance" in out["next"]

    def test_decide_decline_forbids_mutation(self):
        tools = _tools(_fake_client())
        out = json.loads(
            tools["knowledge_graph_decide"]["execute"](proposal_id="gp-1", approved=False)
        )
        assert out["proposal"]["status"] == "declined"
        assert "do NOT mutate" in out["next"]
