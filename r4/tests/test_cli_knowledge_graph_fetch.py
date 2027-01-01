"""Regression tests for #206: bundle export must not silently ship an empty graph.

Server payloads use {"nodes": [...], "edges": [...]}; the export path
previously read "entities"/"relations" and printed ✓ with zero rows.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from r4._cli.knowledge import KnowledgeCommand, _fetch_knowledge_graph


class _GraphClient:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def get_graph(self, project_id: str) -> dict[str, Any]:
        del project_id
        return self._payload


def _client(payload: dict[str, Any]) -> Any:
    return SimpleNamespace(knowledge=_GraphClient(payload))


def test_nodes_edges_payload_maps_to_entities_relations() -> None:
    payload = {
        "nodes": [{"id": "n1", "name": "MERMAID"}],
        "edges": [{"from": "n1", "to": "n2", "type": "uses"}],
    }
    entities, relations = _fetch_knowledge_graph(_client(payload), "p1")
    assert entities == payload["nodes"]
    assert relations == payload["edges"]


def test_legacy_entities_relations_still_accepted() -> None:
    payload = {"entities": [{"id": "e1"}], "relations": [{"a": "e1"}]}
    entities, relations = _fetch_knowledge_graph(_client(payload), "p1")
    assert entities == payload["entities"]
    assert relations == payload["relations"]


def test_unknown_shape_raises_export_error(capsys: Any) -> None:
    with pytest.raises(ValueError, match="Unrecognized knowledge graph response"):
        _fetch_knowledge_graph(_client({"surprise": 1}), "p1")
    assert "WARNING" not in capsys.readouterr().err


def test_fetch_failure_propagates() -> None:
    class BoomClient:
        def get_graph(self, project_id: str) -> dict[str, Any]:
            del project_id
            raise RuntimeError("gateway down")

    client = SimpleNamespace(knowledge=BoomClient())
    with pytest.raises(RuntimeError, match="gateway down"):
        _fetch_knowledge_graph(client, "p1")


def test_export_fails_closed_when_graph_transport_fails(
    monkeypatch: Any, tmp_path: Path, capsys: Any
) -> None:
    class BoomClient:
        def get_graph(self, project_id: str) -> dict[str, Any]:
            del project_id
            raise RuntimeError("gateway down")

    client = SimpleNamespace(knowledge=BoomClient())
    monkeypatch.setattr("r4.client.Client", lambda: client)
    output = tmp_path / "bundle.kb"
    args = argparse.Namespace(
        project_id="p1",
        output=str(output),
        include_graph=True,
        include_catalog=False,
    )

    assert KnowledgeCommand()._handle_export(args) == 1
    captured = capsys.readouterr()
    assert "Export failed: gateway down" in captured.err
    assert "✓ Client-side bundle exported" not in captured.out
    assert not output.exists()
