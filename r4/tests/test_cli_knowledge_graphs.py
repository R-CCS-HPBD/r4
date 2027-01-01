"""CLI handlers for the knowledge graph registry commands (0069)."""

from __future__ import annotations

import argparse
import json
from typing import Any

import pytest

from r4._cli.knowledge import KnowledgeCommand


class _FakeKnowledge:
    find_page = {
        "graph_id": "g-1",
        "class": "r4:Dataset",
        "rows": [
            {
                "id": "n-1",
                "label": "Alpha dataset",
                "class": "r4:Dataset",
                "node_type": "concept",
                "tier": "canonical",
                "attrs": {"r4:score": 0.9},
            }
        ],
        "shown": 1,
        "total": 2,
        "total_capped": False,
        "hidden": {"invalidated": 0},
        "more": True,
        "next_cursor": "next-page",
        "cap_bytes": 32768,
    }
    runs_page = {
        "graph_id": "g-1",
        "class": "r4:Run",
        "rows": [
            {
                "id": "run-1",
                "label": "Run alpha",
                "class": "r4:Run",
                "node_type": "entity",
                "tier": "canonical",
                "attrs": {"r4:runKey": "exact/key:α"},
            }
        ],
        "shown": 1,
        "total": 2,
        "hidden": {"invalidated": 0},
        "more": True,
        "next_cursor": "run-cursor-2",
    }
    schema_page = {
        "graph_id": "g-1",
        "graph_version": 7,
        "ontology": {
            "ontology_id": "lab",
            "version": "1",
            "entity_types": ["r4:Dataset", "r4:Finding"],
            "relation_types": ["r4:supports"],
            "description": "Laboratory ontology",
        },
        "schema": {
            "classes": {"r4:Dataset": {"name": "r4:Dataset", "count": 2}},
            "relations": {"r4:supports": {"name": "r4:supports", "count": 1}},
            "counts": {"nodes": 2, "edges": 1},
            "class_counts": {"r4:Dataset": 2},
            "relation_counts": {"r4:supports": 1},
            "tiers": {"nodes": {"canonical": 2}, "edges": {"canonical": 1}},
            "attributes": {"r4:score": {"r4:Dataset": 2}},
            "time_bases": {},
            "missing_required": 1,
            "gap_count": 2,
            "mode": "warn",
            "truncated": False,
            "server_extension": {"preserve": "this field"},
        },
    }
    path_page = {
        "graph_id": "g-1",
        "a": "n-1",
        "b": "n-3",
        "found": True,
        "depth": 2,
        "paths": [
            {
                "nodes": [
                    {"id": "n-1", "label": "Alpha"},
                    {"id": "n-2", "label": "Beta"},
                    {"id": "n-3", "label": "Gamma"},
                ],
                "edges": [
                    {"relation": "supports", "direction": "outgoing"},
                    {"relation": "related", "direction": "incoming"},
                ],
            }
        ],
        "shown": 1,
        "omitted": 0,
        "max_depth": 4,
        "depth_limit_reached": False,
        "truncated": False,
        "cap_bytes": 32768,
    }
    lineage_page = {
        "graph_id": "g-1",
        "node_id": "n-1",
        "tree": [
            {
                "node": {"id": "n-1", "label": "Alpha"},
                "rel": None,
                "direction": "root",
                "depth": 0,
            },
            {
                "node": {"id": "n-0", "label": "Origin"},
                "rel": "wasDerivedFrom",
                "direction": "ancestor",
                "depth": 1,
            },
        ],
        "shown": 2,
        "omitted": 0,
        "depth": 1,
        "max_depth": 4,
        "depth_limit_reached": False,
        "truncated": False,
        "cap_bytes": 32768,
    }
    content_page = {
        "graph_id": "g-1",
        "nodes": [
            {
                "id": "n-1",
                "node_id": "n-1",
                "name": "Alpha dataset",
                "label": "Alpha dataset",
                "type": "concept",
            }
        ],
        "edges": [{"from": "n-1", "to": "n-2", "label": "supports", "type": "supports"}],
        "omitted": 3,
        "truncated": True,
    }

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def graphs(self, **kwargs):
        self.calls.append({"graphs": kwargs})
        return [
            {
                "graph_id": "g-a",
                "name": "project-a",
                "kind": "project",
                "status": "active",
                "project_id": "project-a",
                "description": "",
            },
        ]

    def graph_info(self, graph_id):
        self.calls.append({"graph_info": graph_id})
        return {"graph_id": graph_id, "name": "project-a"}

    def graph_schema(self, graph_id):
        self.calls.append({"graph_schema": graph_id})
        return self.schema_page

    def graph_find(self, graph_id, **kwargs):
        self.calls.append({"graph_find": {"graph_id": graph_id, **kwargs}})
        return {**self.find_page, "graph_id": graph_id}

    def graph_runs(self, graph_id, run_key, **kwargs):
        self.calls.append({"graph_runs": {"graph_id": graph_id, "run_key": run_key, **kwargs}})
        return {**self.runs_page, "graph_id": graph_id}

    def graph_path(self, graph_id, source, target, **kwargs):
        self.calls.append(
            {"graph_path": {"graph_id": graph_id, "source": source, "target": target, **kwargs}}
        )
        return dict(self.path_page)

    def graph_lineage(self, graph_id, node_id, **kwargs):
        self.calls.append({"graph_lineage": {"graph_id": graph_id, "node_id": node_id, **kwargs}})
        return dict(self.lineage_page)

    def graph_content(self, graph_id, **kwargs):
        self.calls.append({"graph_content": {"graph_id": graph_id, **kwargs}})
        return dict(self.content_page)

    def graph_neighbors(self, graph_id, node_id, **kwargs):
        self.calls.append({"graph_neighbors": {"graph_id": graph_id, "node_id": node_id, **kwargs}})
        return {
            "graph_id": graph_id,
            "node_id": node_id,
            "neighbors": [
                {
                    "edge": {
                        "edge_id": "e-1",
                        "source_id": node_id,
                        "target_id": "n-2",
                        "relation_type": kwargs.get("rel") or "related",
                    },
                    "neighbor": {
                        "node_id": "n-2",
                        "label": "Neighbor",
                        "node_type": kwargs.get("node_type") or "concept",
                    },
                }
            ],
            "offset": kwargs.get("offset") or 0,
            "limit": kwargs.get("limit") or 50,
        }

    def graph_node(self, graph_id, node_id, **kwargs):
        self.calls.append({"graph_node": {"graph_id": graph_id, "node_id": node_id, **kwargs}})
        return {
            "graph_id": graph_id,
            "node": {
                "id": node_id,
                "label": "Alpha dataset",
                "class": "r4:Dataset",
                "node_type": "concept",
                "attrs": {"r4:score": 0.9},
            },
            "edges": {
                "supports": {
                    "outgoing": [
                        {
                            "id": "n-2",
                            "label": "Supporting result",
                            "class": "r4:Result",
                            "node_type": "entity",
                            "edge_id": "e-out",
                        }
                    ],
                    "outgoing_total": 1,
                },
                "derived_from": {
                    "incoming": [
                        {
                            "id": "n-0",
                            "label": "Origin",
                            "class": "r4:Dataset",
                            "node_type": "concept",
                            "edge_id": "e-in",
                        }
                    ],
                    "incoming_total": 1,
                },
            },
            "evidence": ["evidence-1"],
            "truncated": False,
        }

    def graph_claims(self, graph_id, **kwargs):
        self.calls.append({"graph_claims": {"graph_id": graph_id, **kwargs}})
        return [
            {
                "claim_id": "c-1",
                "kind": "finding",
                "status": "current",
                "valid": True,
                "statement": "A governed finding",
            }
        ]

    def graph_create(self, name, **kwargs):
        self.calls.append({"graph_create": {"name": name, **kwargs}})
        return {"graph_id": "g-new", "name": name, "kind": kwargs.get("kind")}

    def graph_archive(self, graph_id):
        self.calls.append({"graph_archive": graph_id})
        return {"graph_id": graph_id, "name": "project-a"}

    def query(self, query, **kwargs):
        self.calls.append({"query": query, **kwargs})
        return {"query": {"results": [], "selected_graphs": ["g-a"], "excluded_graphs": []}}


class _FakeClient:
    knowledge = _FakeKnowledge()


@pytest.fixture(autouse=True)
def _client(monkeypatch) -> _FakeClient:
    fake = _FakeClient()
    monkeypatch.setattr("r4.client.Client", lambda: fake)
    return fake


def _args(**kwargs) -> argparse.Namespace:
    defaults = {
        "knowledge_command": "graphs",
        "project_id": None,
        "all": False,
        "query": None,
        "as_json": False,
        "graph_id": "g-a",
        "name": "graph-x",
        "description": "",
        "kind": "research",
        "graphs": None,
        "exclude_graphs": None,
        "scope": "all",
        "limit": 20,
        "status": None,
        "valid": None,
    }
    defaults.update(kwargs)
    return argparse.Namespace(**defaults)


class TestGraphRegistryCommands:
    def test_graphs_lists_registered_graphs(self, capsys):
        rc = KnowledgeCommand().handle(_args(project_id="project-a"))
        assert rc == 0
        out = capsys.readouterr().out
        assert "g-a" in out and "project-a" in out

    def test_graph_show(self, capsys):
        rc = KnowledgeCommand().handle(_args(knowledge_command="graph", graph_id="g-a"))
        assert rc == 0
        assert '"g-a"' in capsys.readouterr().out

    def test_graph_create(self, capsys):
        rc = KnowledgeCommand().handle(
            _args(
                knowledge_command="graph-create",
                name="experiment-history",
                description="Experiments",
                kind="experiment",
            )
        )
        assert rc == 0
        assert "g-new" in capsys.readouterr().out

    def test_graph_archive(self, capsys):
        rc = KnowledgeCommand().handle(_args(knowledge_command="graph-archive", graph_id="g-a"))
        assert rc == 0
        assert "archived" in capsys.readouterr().out

    def test_query_forwards_graph_constraints(self, capsys):
        # Facade unified search moved from 'query' to 'search' on 2026-09-13
        # (WP-15 fold owns 'query' for the corpus rag flow).
        handler = KnowledgeCommand()
        rc = handler.handle(
            _args(
                knowledge_command="search",
                query="FWI?",
                project_id="project-a",
                graphs="project-a,experiment-history",
                exclude_graphs="institutional",
            )
        )
        assert rc == 0
        call = _FakeClient.knowledge.calls[-1]
        assert call["graphs"] == ["project-a", "experiment-history"]
        assert call["exclude_graphs"] == ["institutional"]
        out = capsys.readouterr().out
        assert "graphs: g-a" in out


def test_graph_claims_prints_claims(capsys):
    rc = KnowledgeCommand().handle(
        _args(
            knowledge_command="graph-claims",
            graph_id="g-a",
            status="current",
            kind="finding",
            valid="false",
            limit=5,
        )
    )

    assert rc == 0
    assert _FakeClient.knowledge.calls[-1]["graph_claims"] == {
        "graph_id": "g-a",
        "status": "current",
        "kind": "finding",
        "valid": False,
        "limit": 5,
    }
    out = capsys.readouterr().out
    assert "c-1" in out
    assert "finding" in out
    assert "A governed finding" in out


def test_graph_claims_forwards_subject_filter():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(["knowledge", "graph-claims", "g-1", "--subject", "node-7"])

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _FakeClient.knowledge.calls[-1]["graph_claims"] == {
        "graph_id": "g-1",
        "status": None,
        "kind": None,
        "valid": None,
        "limit": None,
        "subject": "node-7",
    }


def test_graph_claims_prints_json(capsys):
    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-claims", graph_id="g-a", as_json=True, kind=None)
    )

    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["claims"][0]["claim_id"] == "c-1"


def test_graph_schema_outputs_server_payload(_client, capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(["knowledge", "graph-schema", "g-1", "--json"])

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1] == {"graph_schema": "g-1"}
    assert json.loads(capsys.readouterr().out) == _client.knowledge.schema_page


def test_graph_schema_human_output_identifies_ontology_and_terms(_client, capsys):
    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-schema", graph_id="g-1", as_json=False)
    )

    assert rc == 0
    assert _client.knowledge.calls[-1] == {"graph_schema": "g-1"}
    output = capsys.readouterr().out
    assert output.splitlines() == [
        "Graph g-1 (version 7)",
        "Ontology: lab@1",
        "Classes:",
        "  r4:Dataset",
        "  r4:Finding",
        "Relations:",
        "  r4:supports",
        "Observed: nodes=2 edges=1",
        "Vocabulary gaps: 2 (missing required: 1)",
    ]


def test_graph_schema_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_schema", fail)

    rc = KnowledgeCommand().handle(_args(knowledge_command="graph-schema", graph_id="g-a"))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to read graph schema: transport unavailable" in captured.err


def test_graph_find_command_forwards_typed_filters(_client, capsys):
    where = [{"attribute": "r4:score", "name": "ge", "value": 0.5}]
    related = {"node": "n-root", "rel": "r4:derivedFrom", "direction": "outgoing"}
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(
        [
            "knowledge",
            "graph-find",
            "g-1",
            "--class-name",
            "r4:Dataset",
            "--q",
            "alpha",
            "--node-type",
            "concept",
            "--where",
            json.dumps(where),
            "--related",
            json.dumps(related),
            "--cols",
            "id, label, r4:score",
            "--sort=-r4:score",
            "--include-invalidated",
            "--limit",
            "5",
            "--cursor",
            "opaque-cursor",
            "--json",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1] == {
        "graph_find": {
            "graph_id": "g-1",
            "class_name": "r4:Dataset",
            "q": "alpha",
            "node_type": "concept",
            "where": where,
            "related": related,
            "cols": ["id", "label", "r4:score"],
            "sort": "-r4:score",
            "include_invalidated": True,
            "limit": 5,
            "cursor": "opaque-cursor",
        }
    }
    assert json.loads(capsys.readouterr().out) == _client.knowledge.find_page


def test_graph_find_human_output_includes_rows_and_pagination(_client, capsys):
    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-find", graph_id="g-1", as_json=False)
    )

    assert rc == 0
    output = capsys.readouterr().out
    for expected in (
        "n-1",
        "Alpha dataset",
        "r4:Dataset",
        "r4:score",
        "shown=1",
        "total=2",
        "more=True",
        "next_cursor=next-page",
    ):
        assert expected in output


def test_graph_find_empty_page(_client, monkeypatch, capsys):
    def empty_page(graph_id, **kwargs):
        return {
            "graph_id": graph_id,
            "rows": [],
            "shown": 0,
            "total": 0,
            "more": False,
            "next_cursor": None,
        }

    monkeypatch.setattr(_client.knowledge, "graph_find", empty_page)

    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-find", graph_id="g-empty", as_json=False)
    )

    assert rc == 0
    output = capsys.readouterr().out
    assert "No nodes found." in output
    assert "shown=0" in output
    assert "total=0" in output
    assert "next_cursor=None" in output


def test_graph_find_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_find", fail)

    rc = KnowledgeCommand().handle(_args(knowledge_command="graph-find", graph_id="g-a"))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to find nodes: transport unavailable" in captured.err


def test_graph_runs_forwards_exact_run_key_and_cursor(_client, capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="knowledge_command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(
        [
            "knowledge",
            "graph-runs",
            "g-1",
            "exact/key:α",
            "--limit",
            "7",
            "--cursor",
            "run-cursor-1",
            "--json",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1]["graph_runs"] == {
        "graph_id": "g-1",
        "run_key": "exact/key:α",
        "limit": 7,
        "cursor": "run-cursor-1",
    }
    assert json.loads(capsys.readouterr().out) == _client.knowledge.runs_page


def test_graph_runs_human_output_identifies_runs_and_pagination(_client, capsys):
    rc = KnowledgeCommand().handle(
        _args(
            knowledge_command="graph-runs",
            graph_id="g-1",
            run_key="exact/key:α",
            limit=20,
            cursor=None,
            as_json=False,
        )
    )

    assert rc == 0
    output = capsys.readouterr().out
    assert "run-1" in output
    assert "Run alpha" in output
    assert "shown=1" in output
    assert "total=2" in output
    assert "more=True" in output
    assert "next_cursor=run-cursor-2" in output


def test_graph_runs_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_runs", fail)

    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-runs", graph_id="g-a", run_key="key-a")
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to read graph runs: transport unavailable" in captured.err


def test_graph_neighbors_forwards_filters_and_json(capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(
        [
            "knowledge",
            "graph-neighbors",
            "g-1",
            "n-1",
            "--rel",
            "depends",
            "--direction",
            "outgoing",
            "--node-type",
            "concept",
            "--offset",
            "2",
            "--limit",
            "1",
            "--json",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _FakeClient.knowledge.calls[-1]["graph_neighbors"] == {
        "graph_id": "g-1",
        "node_id": "n-1",
        "rel": "depends",
        "direction": "outgoing",
        "node_type": "concept",
        "offset": 2,
        "limit": 1,
    }
    payload = json.loads(capsys.readouterr().out)
    assert payload == {
        "graph_id": "g-1",
        "node_id": "n-1",
        "neighbors": [
            {
                "edge": {
                    "edge_id": "e-1",
                    "source_id": "n-1",
                    "target_id": "n-2",
                    "relation_type": "depends",
                },
                "neighbor": {
                    "node_id": "n-2",
                    "label": "Neighbor",
                    "node_type": "concept",
                },
            }
        ],
        "offset": 2,
        "limit": 1,
    }


def test_graph_neighbors_prints_bounded_rows(capsys):
    rc = KnowledgeCommand().handle(
        _args(
            knowledge_command="graph-neighbors",
            graph_id="g-1",
            node_id="n-1",
            rel=None,
            direction=None,
            node_type=None,
            offset=None,
            limit=None,
            as_json=False,
        )
    )

    assert rc == 0
    output = capsys.readouterr().out
    assert "n-2" in output
    assert "Neighbor" in output
    assert "concept" in output
    assert "related" in output
    assert "offset=0" in output
    assert "limit=50" in output


def test_graph_claims_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_claims", fail)

    rc = KnowledgeCommand().handle(_args(knowledge_command="graph-claims", graph_id="g-a"))

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to list claims: transport unavailable" in captured.err


def test_graph_path_cli_forwards_bounds(_client, capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="knowledge_command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(
        [
            "knowledge",
            "graph-path",
            "g-1",
            "n-1",
            "n-3",
            "--max-depth",
            "3",
            "--direction",
            "outgoing",
            "--rel",
            "supports",
            "--rel",
            "related",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1]["graph_path"] == {
        "graph_id": "g-1",
        "source": "n-1",
        "target": "n-3",
        "rels": "supports,related",
        "direction": "outgoing",
        "max_depth": 3,
    }
    output = capsys.readouterr().out
    assert all(
        text in output
        for text in ("Path 1:", "n-1", "supports/outgoing", "n-3", "shown=1 omitted=0 max_depth=4")
    )

    args.as_json = True
    assert KnowledgeCommand().handle(args) == 0
    assert json.loads(capsys.readouterr().out) == _client.knowledge.path_page


def test_graph_content_cli_forwards_bounds(_client, capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="knowledge_command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(
        [
            "knowledge",
            "graph-content",
            "g-1",
            "--node-limit",
            "7",
            "--edge-limit",
            "11",
            "--json",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1]["graph_content"] == {
        "graph_id": "g-1",
        "node_limit": 7,
        "edge_limit": 11,
    }
    assert json.loads(capsys.readouterr().out) == _client.knowledge.content_page


def test_graph_content_human_output_includes_rows_and_truncation(_client, capsys):
    rc = KnowledgeCommand().handle(
        _args(
            knowledge_command="graph-content",
            graph_id="g-1",
            node_limit=200,
            edge_limit=400,
        )
    )

    assert rc == 0
    output = capsys.readouterr().out
    for text in (
        "Nodes (1):",
        "n-1  Alpha dataset  [concept]",
        "Edges (1):",
        "n-1  supports  n-2",
        "omitted=3",
        "nodes=1 edges=1 omitted=3 truncated=True",
    ):
        assert text in output


def _graph_node_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="knowledge_command")
    KnowledgeCommand().register(sub)
    return parser


def _assert_graph_node_json(payload):
    assert payload["graph_id"] == "g-1"
    assert payload["node"]["id"] == "n/1"
    assert payload["node"]["attrs"] == {"r4:score": 0.9}
    assert payload["edges"]["supports"]["outgoing"][0]["id"] == "n-2"
    assert payload["edges"]["derived_from"]["incoming"][0]["id"] == "n-0"
    assert payload["evidence"] == ["evidence-1"]
    assert payload["truncated"] is False


def _assert_graph_node_human(output):
    assert "n/1  Alpha dataset  [r4:Dataset]  concept" in output
    assert "supports outgoing (1):" in output
    assert "n-2  Supporting result  [r4:Result]  entity" in output
    assert "derived_from incoming (1):" in output
    assert "n-0  Origin  [r4:Dataset]  concept" in output


def test_graph_node_reads_one_node_and_grouped_edges(_client, capsys):
    parser = _graph_node_parser()
    args = parser.parse_args(
        [
            "knowledge",
            "graph-node",
            "g-1",
            "n/1",
            "--rel",
            "supports",
            "--rel",
            "derived_from",
        ]
    )

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1] == {
        "graph_node": {
            "graph_id": "g-1",
            "node_id": "n/1",
            "rels": ["supports", "derived_from"],
        }
    }
    assert sum("graph_node" in call for call in _client.knowledge.calls) == 1
    _assert_graph_node_human(capsys.readouterr().out)

    args = parser.parse_args(
        ["knowledge", "graph-node", "g-1", "n/1", "--rel", "supports", "--json"]
    )
    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    _assert_graph_node_json(json.loads(capsys.readouterr().out))


def test_graph_lineage_cli_forwards_depth(_client, capsys):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="knowledge_command")
    KnowledgeCommand().register(sub)
    args = parser.parse_args(["knowledge", "graph-lineage", "g-1", "n-1", "--max-depth", "2"])

    rc = KnowledgeCommand().handle(args)

    assert rc == 0
    assert _client.knowledge.calls[-1]["graph_lineage"] == {
        "graph_id": "g-1",
        "node_id": "n-1",
        "depth": 2,
    }
    output = capsys.readouterr().out
    assert all(
        text in output
        for text in (
            "n-1 (Alpha) [root]",
            "n-0 (Origin) [ancestor, wasDerivedFrom]",
            "shown=2 omitted=0 max_depth=4",
        )
    )

    args.as_json = True
    assert KnowledgeCommand().handle(args) == 0
    assert json.loads(capsys.readouterr().out) == _client.knowledge.lineage_page


def test_graph_read_human_output_reports_bounds_without_parsed_defaults(_client, capsys):
    _client.knowledge.path_page = {
        "paths": [],
        "code": "kg_path_depth_exceeded",
        "depth_limit_reached": True,
        "truncated": True,
    }
    _client.knowledge.lineage_page = {
        "tree": [],
        "depth_limit_reached": True,
        "truncated": True,
    }

    path_rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-path", graph_id="g-1", a="n-1", b="n-3")
    )
    path_output = capsys.readouterr().out
    lineage_rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-lineage", graph_id="g-1", node_id="n-1")
    )
    lineage_output = capsys.readouterr().out

    assert path_rc == lineage_rc == 0
    assert "kg_path_depth_exceeded" in path_output
    assert all(
        "max_depth=4 depth_limit_reached=True truncated=True" in output
        for output in (path_output, lineage_output)
    )


def test_graph_path_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_path", fail)

    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-path", graph_id="g-a", a="n-1", b="n-2")
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to read graph path: transport unavailable" in captured.err


def test_graph_lineage_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_lineage", fail)

    rc = KnowledgeCommand().handle(
        _args(knowledge_command="graph-lineage", graph_id="g-a", node_id="n-1")
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to read graph lineage: transport unavailable" in captured.err


def test_graph_content_transport_failure_is_an_error(monkeypatch, capsys):
    def fail(*args, **kwargs):
        raise RuntimeError("transport unavailable")

    monkeypatch.setattr(_FakeClient.knowledge, "graph_content", fail)

    rc = KnowledgeCommand().handle(
        _args(
            knowledge_command="graph-content",
            graph_id="g-a",
            node_limit=200,
            edge_limit=400,
        )
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "Failed to read graph content: transport unavailable" in captured.err
