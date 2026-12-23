"""The companion bridge serves the same read-only catalog search as ACP."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from r4.acp import _catalog_search
from r4.companion.ui.bridge_server import CompanionBridgeServer, _bridge_rpc_bindings


class _FakeCatalog:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def search(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("search", kwargs))
        return {
            "results": [{"s3_key": "project-a/reads/sample.txt", "title": "Sample"}],
            "total": 1,
        }

    def list(self, project_id: str, **kwargs: Any) -> list[dict[str, Any]]:
        self.calls.append(("list", {"project_id": project_id, **kwargs}))
        return [{"s3_key": "project-a/reads/sample.txt", "title": "Sample"}]


def _runtime(client: Any) -> Any:
    return SimpleNamespace(client=lambda: client)


def test_bridge_catalog_search_matches_the_acp_handler() -> None:
    catalog = _FakeCatalog()
    client = SimpleNamespace(
        config=SimpleNamespace(project_id="project-a"),
        data_catalog=catalog,
    )
    bridge = CompanionBridgeServer(client=client, store=SimpleNamespace())
    bridge_search = _bridge_rpc_bindings(bridge)["catalog_search"]

    for params in (
        {"q": "sample", "project_id": "project-a", "limit": 7},
        {"q": "", "limit": 7},
    ):
        expected = _catalog_search(_runtime(client), params)
        actual = bridge_search(params)
        assert actual["results"] == expected["results"]
        assert actual["total"] == expected["total"]
        assert actual == expected

    assert [call[0] for call in catalog.calls] == ["search", "search", "list", "list"]
