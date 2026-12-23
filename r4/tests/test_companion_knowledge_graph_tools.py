"""Companion multi-graph tools: discovery, selection, proposal, decision."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4.companion.knowledge_graph_tools import (
    _kgl_search_result,
    build_knowledge_graph_tools,
)
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.taint import TaintRegistry
from r4.companion.tool_availability import is_platform_tool
from r4.companion.tools import get_builtin_tools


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

    def __init__(self, content: dict[str, Any]):
        self.content = content
        self.calls: list[dict[str, Any]] = []
        self.mutation_calls: list[str] = []

    def graph_content(self, graph_id: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"graph_content": graph_id, **kwargs})
        return self.content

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
        tools, knowledge = _node_tools(_graph_content())
        tool = tools["kg_node"]
        assert tool["parameters"]["required"] == ["graph_id", "node_id"]
        assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
        assert tool["parameters"]["properties"]["format"]["default"] == "kgl"
        assert knowledge.calls == []

    def test_exact_node_read(self):
        tools, knowledge = _node_tools(_graph_content())
        tool = tools["kg_node"]
        raw = tool["execute"](graph_id="g-a", node_id="n-target", format="json")
        result = json.loads(raw)
        assert result["node"]["id"] == "n-target"
        assert result["node"]["class"] == "claim"
        assert result["node"]["tier"] == "E"
        assert result["node"]["attributes"]["confidence"] == 0.9
        assert len(knowledge.calls) == 1
        assert knowledge.calls[0] == {
            "graph_content": "g-a",
            "node_limit": 1000,
            "edge_limit": 2000,
        }
        assert knowledge.mutation_calls == []
        assert len(raw.encode("utf-8")) <= 2500

    def test_only_incident_edges_are_grouped_and_filtered(self):
        tools, knowledge = _node_tools(_graph_content())
        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert set(result["relations"]) == {"supports", "derived_from"}
        assert result["relations"]["supports"]["outgoing"][0]["node_id"] == "n-other"
        assert result["relations"]["derived_from"]["incoming"][0]["node_id"] == "n-other"
        assert "e-other" not in json.dumps(result["relations"])

        filtered = json.loads(
            tools["kg_node"]["execute"](
                graph_id="g-a", node_id="n-target", rels="supports", format="json"
            )
        )
        assert set(filtered["relations"]) == {"supports"}
        assert len(knowledge.calls) == 2

    def test_kg_node_self_loop_is_not_duplicated(self):
        content = _graph_content()
        content["edges"].append(
            {
                "id": "e-self",
                "source_id": "n-target",
                "target_id": "n-target",
                "relation_type": "self_loop",
            }
        )
        tools, knowledge = _node_tools(content)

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
        content = _graph_content()
        content["nodes"][0]["label"] = "é" * 2000
        content["nodes"][0]["content"]["evidence"] = ["α" * 1000, "β" * 1000, "γ" * 1000, "δ"]
        tools, _ = _node_tools(content)
        raw = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        result = json.loads(raw)
        assert len(result["evidence"]) == 3
        assert len(raw.encode("utf-8")) <= 2500

        kgl = tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target")
        assert kgl.startswith("#kg_node graph=g-a id=n-target")
        assert len(kgl.encode("utf-8")) <= 2500
        kgl.encode("utf-8").decode("utf-8")

    def test_missing_node_is_a_bounded_structured_error(self):
        tools, knowledge = _node_tools(_graph_content())
        raw = tools["kg_node"]["execute"](graph_id="g-a", node_id="absent")
        missing = json.loads(raw)
        assert missing["type"] == "knowledge_error"
        assert missing["code"] == "kg_node_not_found"
        assert missing["details"]["node_id"] == "absent"
        assert len(knowledge.calls) == 1
        assert len(raw.encode("utf-8")) <= 2500

    def test_bad_format_is_structured_and_does_not_read(self):
        tools, knowledge = _node_tools(_graph_content())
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
        content = _graph_content()
        content["nodes"][0]["id"] = "n-target"
        content["nodes"][0]["label"] = "x" * 10000
        tools, _ = _node_tools(content)
        result = json.loads(
            tools["kg_node"]["execute"](graph_id="g-a", node_id="n-target", format="json")
        )
        assert result["node_id"] == "n-target"
        assert len(json.dumps(result, ensure_ascii=False).encode("utf-8")) <= 2500

    def test_json_cap_handles_oversized_ids(self):
        content = _graph_content()
        content["nodes"][0]["id"] = "é" * 2000
        tools, _ = _node_tools(content)
        raw = tools["kg_node"]["execute"](graph_id="β" * 2000, node_id="é" * 2000, format="json")
        result = json.loads(raw)
        assert result["type"] == "kg_node"
        assert len(raw.encode("utf-8")) <= 2500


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


def test_kg_neighbors_registration():
    tools, knowledge = _node_tools(_kg_neighbors_content())
    tool = tools["kg_neighbors"]
    assert tool["parameters"]["required"] == ["graph_id", "node_id"]
    assert set(tool["parameters"]["properties"]) == {
        "graph_id",
        "node_id",
        "rel",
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
        {"graph_content": "g-a", "node_limit": 1000, "edge_limit": 2000},
        {"graph_content": "g-a", "node_limit": 1000, "edge_limit": 2000},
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
    knowledge.graph_content = lambda *args, **kwargs: (_ for _ in ()).throw(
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
    client.knowledge.graph_content.side_effect = RuntimeError("é" * 5_000)
    failed = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")
    assert len(failed.encode("utf-8")) <= 2_500
    assert json.loads(failed)["code"] == "kg_neighbors_read_failed"


def test_kg_neighbors_invalid_response_is_typed():
    client = MagicMock()
    client.knowledge.graph_content.return_value = []
    raw = _tools(client)["kg_neighbors"]["execute"](graph_id="g-a", node_id="root")
    assert json.loads(raw)["code"] == "kg_neighbors_invalid_response"


def _kg_find_content() -> dict[str, Any]:
    return {
        "nodes": [
            {
                "id": "n-b",
                "label": "Alpha Needle",
                "node_type": "concept",
                "attributes": {"rank": 2},
                "evidence": [{"text": "must not be rendered"}],
            },
            {
                "id": "n-a",
                "label": "needle result",
                "node_type": "concept",
                "attributes": {"rank": 1},
            },
            {
                "id": "n-c",
                "label": "NEEDLE other type",
                "node_type": "entity",
                "attributes": {"rank": 3},
            },
            {"id": "n-d", "label": "unrelated", "node_type": "concept"},
        ]
        + [
            {
                "id": f"z-{index:02d}",
                "label": f"needle {index:02d}",
                "node_type": "concept",
                "attributes": {"index": index},
            }
            for index in range(4, 25)
        ],
        "edges": [{"id": "e-1", "source": "n-a", "target": "n-b"}],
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
    client.knowledge.graph_content.return_value = {
        "nodes": [
            {
                "id": "n-target",
                "label": "bounded evidence",
                "evidence": [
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
                ],
            }
        ],
        "edges": [],
    }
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
    client.knowledge.graph_content.assert_called_once_with("g-a", node_limit=1000, edge_limit=2000)
    _assert_kg_evidence_registration(tool)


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

    missing = json.loads(tool["execute"](graph_id="g-a", node_id="absent"))
    assert missing["type"] == "knowledge_error"
    assert missing["code"] == "kg_evidence_not_found"

    client.knowledge.graph_content.side_effect = RuntimeError("read unavailable")
    failed = json.loads(tool["execute"](graph_id="g-a", node_id="n-target"))
    assert failed["type"] == "knowledge_error"
    assert failed["code"] == "kg_evidence_read_failed"
    assert failed["message"] == "read unavailable"


def test_kg_evidence_json_cap_handles_oversized_identity():
    client = _kg_evidence_client()
    content = client.knowledge.graph_content.return_value
    content["nodes"][0]["id"] = "n" * 3_000
    tool = _tools(client)["kg_evidence"]

    raw = tool["execute"](graph_id="g" * 3_000, node_id="n" * 3_000, format="json")

    payload = json.loads(raw)
    assert payload["type"] == "kg_evidence"
    assert len(raw.encode("utf-8")) <= 2_000


class TestKgFind:
    def test_registration_rendering_permissions_and_concurrency(self):
        content = _kg_find_content()
        tools, knowledge = _node_tools(content)
        tool = tools["kg_find"]
        assert (tool["parameters"]["required"], set(tool["parameters"]["properties"])) == (
            ["graph_id", "label"],
            {"graph_id", "label", "node_type"},
        )
        output = tool["execute"](graph_id="g-a", label="nEeDlE", node_type="concept")
        expected = """#kg_find graph=g-a q=nEeDlE type=concept → 20 of 23
h	id	label	type	attributes
n-a	n-a	needle result	concept	{"rank":1}
n-b	n-b	Alpha Needle	concept	{"rank":2}
z-04	z-04	needle 04	concept	{"index":4}
z-05	z-05	needle 05	concept	{"index":5}
z-06	z-06	needle 06	concept	{"index":6}
z-07	z-07	needle 07	concept	{"index":7}
z-08	z-08	needle 08	concept	{"index":8}
z-09	z-09	needle 09	concept	{"index":9}
z-10	z-10	needle 10	concept	{"index":10}
z-11	z-11	needle 11	concept	{"index":11}
z-12	z-12	needle 12	concept	{"index":12}
z-13	z-13	needle 13	concept	{"index":13}
z-14	z-14	needle 14	concept	{"index":14}
z-15	z-15	needle 15	concept	{"index":15}
z-16	z-16	needle 16	concept	{"index":16}
z-17	z-17	needle 17	concept	{"index":17}
z-18	z-18	needle 18	concept	{"index":18}
z-19	z-19	needle 19	concept	{"index":19}
z-20	z-20	needle 20	concept	{"index":20}
z-21	z-21	needle 21	concept	{"index":21}"""
        assert output == expected
        assert len(output.encode("utf-8")) <= 3_000
        assert knowledge.calls == [{"graph_content": "g-a", "node_limit": 1000, "edge_limit": 2000}]
        assert knowledge.mutation_calls == []

        # Reversing the snapshot cannot change the stable id ordering.
        reversed_tools, _ = _node_tools({"nodes": list(reversed(content["nodes"]))})
        assert (
            reversed_tools["kg_find"]["execute"](
                graph_id="g-a", label="nEeDlE", node_type="concept"
            )
            == output
        )

        missing = json.loads(tool["execute"](graph_id="", label="needle"))
        oversized = json.loads(tool["execute"](graph_id="x" * 20_001, label="needle"))
        assert missing["code"] == oversized["code"] == "kg_find_input_invalid"
        assert len(knowledge.calls) == 1
        _assert_kg_find_registration(tool, knowledge)


def _path_content(*, truncated: bool = False) -> dict[str, Any]:
    return {
        "nodes": [{"id": node_id} for node_id in ("a", "b", "c", "d", "e")],
        "edges": [
            {"source": "a", "target": "b", "relation": "supports"},
            {"source": "b", "target": "d", "relation": "supports"},
            {"source": "a", "target": "c", "relation": "depends_on"},
            {"source": "c", "target": "d", "relation": "depends_on"},
            {"source": "d", "target": "e", "relation": "supports"},
            {"source": "b", "target": "a", "relation": "supports"},
        ],
        "truncated": truncated,
    }


class TestKgPath:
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

    def test_shortest_path_uses_bounded_graph_content(self):
        tools, knowledge = _node_tools(_path_content())
        tool = tools["kg_path"]
        result = json.loads(tool["execute"](graph_id="g-a", source="a", target="e", format="json"))
        assert result["found"] is True
        assert knowledge.calls == [{"graph_content": "g-a", "node_limit": 1000, "edge_limit": 2000}]

    def test_shortest_path_tie_break_is_stable(self):
        content = _path_content()
        content["edges"].reverse()
        tools, _ = _node_tools(content)
        result = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="d", format="json")
        )
        assert result["nodes"] == ["a", "b", "d"]

    def test_relation_and_direction_filters_are_applied_during_traversal(self):
        tools, _ = _node_tools(_path_content())
        filtered = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a",
                source="a",
                target="d",
                relations="depends_on",
                format="json",
            )
        )
        assert filtered["nodes"] == ["a", "c", "d"]
        incoming = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a",
                source="e",
                target="a",
                direction="incoming",
                format="json",
            )
        )
        assert incoming["nodes"] == ["e", "d", "b", "a"]
        assert {step["direction"] for step in incoming["path"]} == {"incoming"}

    def test_cycles_terminate_and_zero_depth_is_explicit(self):
        tools, _ = _node_tools(_path_content())
        same = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="a", target="a", max_depth=0, format="json"
            )
        )
        assert same["found"] is True
        assert same["depth"] == 0
        assert same["path"] == []
        cyclic = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="b", target="b", max_depth=16, format="json"
            )
        )
        assert cyclic["found"] is True
        assert cyclic["depth"] == 0
        assert cyclic["path"] == []
        missing = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="e", target="a", max_depth=16, format="json"
            )
        )
        assert missing["found"] is False
        assert missing["code"] == "kg_path_not_found"

    def test_missing_and_depth_limited_paths_are_typed_results(self):
        tools, _ = _node_tools(_path_content())
        missing = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent", format="json")
        )
        assert missing["type"] == "kg_path"
        assert missing["found"] is False
        assert missing["code"] == "kg_path_not_found"
        assert missing["complete"] is True
        limited = json.loads(
            tools["kg_path"]["execute"](
                graph_id="g-a", source="a", target="e", max_depth=2, format="json"
            )
        )
        assert limited["found"] is False
        assert limited["code"] == "kg_path_depth_exceeded"
        assert limited["depth_limit_reached"] is True

    def test_truncated_graph_miss_is_not_claimed_complete(self):
        tools, _ = _node_tools(_path_content(truncated=True))
        result = json.loads(
            tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent", format="json")
        )
        assert result["type"] == "kg_path"
        assert result["found"] is False
        assert result["truncated"] is True
        assert result["complete"] is False
        assert result["code"] == "kg_path_not_found_in_bounded_graph"

        kgl = tools["kg_path"]["execute"](graph_id="g-a", source="a", target="absent")
        assert "found=false" in kgl
        assert "truncated=true" in kgl
        assert "kg_path_not_found_in_bounded_graph" in kgl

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
        content = {
            "nodes": [{"id": f"n-{index}"} for index in range(17)],
            "edges": [
                {
                    "source": f"n-{index}",
                    "target": f"n-{index + 1}",
                    "relation": "é" * 1000,
                }
                for index in range(16)
            ],
            "truncated": True,
        }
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
        assert set(properties) == {"artifact_id", "depth", "project_id", "format"}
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
        "g-a", status=None, kind=None, valid=None, limit=20
    )


def test_kg_claims_forwards_subject_filter():
    client = _kg_claims_client()
    tool = _tools(client)["kg_claims"]

    raw = tool["execute"](graph_id="g-a", subject="node-7", format="json")

    payload = json.loads(raw)
    _assert_kg_claims_json_payload(payload)
    client.knowledge.graph_claims.assert_called_once_with(
        "g-a", status=None, kind=None, valid=None, limit=20, subject="node-7"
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
        "g-a", status="current", kind="finding", valid=False, limit=1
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
    running = [
        {
            "loop_id": f"loop-{index:02d}",
            "project_id": "project-a",
            "status": "running",
            "phase": "hypothesis",
            "current_iteration": index,
            "max_iterations": 30,
            "research_goal": "Goal " + ("é" * 180),
        }
        for index in range(25)
    ]
    other = [
        {"loop_id": "paused-loop", "status": "paused"},
        {"loop_id": "completed-loop", "status": "completed"},
        {"loop_id": "stopped-loop", "status": "stopped"},
    ]
    client.list_loops.return_value = {"loops": [running[0], *other, *running[1:]]}
    return client


def _assert_kg_runs_json(tool: dict[str, Any]) -> None:
    structured = json.loads(tool["execute"](format="json"))
    assert structured["type"] == "kg_runs"
    assert structured["count"] == 20
    assert structured["total_running"] == 25
    assert structured["truncated"] is True
    _assert_kg_runs_json_rows(structured["loops"])


def _assert_kg_runs_json_rows(loops: list[dict[str, Any]]) -> None:
    assert len(loops) == 20
    assert [loop["loop_id"] for loop in loops] == [f"loop-{index:02d}" for index in range(20)]
    assert {loop["status"] for loop in loops} == {"running"}


def _assert_kg_runs_kgl(tool: dict[str, Any]) -> None:
    kgl = tool["execute"]()
    assert kgl.startswith("#kg_runs status=running → ")
    shown = int(kgl.split(" → ", 1)[1].split(" of ", 1)[0])
    assert shown == len(kgl.splitlines()) - 3
    assert "loop-00" in kgl
    assert "paused-loop" not in kgl
    assert "completed-loop" not in kgl
    assert "stopped-loop" not in kgl
    assert "[truncated]" in kgl
    assert len(kgl.encode("utf-8")) <= 2_000


class TestKgRuns:
    def test_registration_rendering_and_cap(self):
        client = _kg_runs_client()
        tool = _tools(client)["kg_runs"]
        assert tool["parameters"]["properties"]["format"]["enum"] == ["kgl", "json"]
        assert tool["parameters"]["properties"]["format"]["default"] == "kgl"
        assert tool["concurrency_safe"] is True
        assert tool["requires_platform"] is True
        assert is_platform_tool(tool)
        assert PermissionManager(mode=PermissionMode.AUTO_SAFE).check("kg_runs", {}) is True

        _assert_kg_runs_json(tool)
        _assert_kg_runs_kgl(tool)
        assert client.list_loops.call_count == 2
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
