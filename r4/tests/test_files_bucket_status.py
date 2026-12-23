"""R4's read of the native UMRS bucket-status document over HTTPS."""

from __future__ import annotations

from typing import Any

from r4.files import FilesClient


def test_bucket_status_uses_https_route(monkeypatch) -> None:
    status = {
        "pipeline_configured": True,
        "status": "Running",
        "objects_indexed": 3,
        "server_extension": {"retained": ["unchanged"]},
    }
    calls: list[tuple[str, str, dict[str, Any]]] = []

    def fake_json(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        calls.append((method, path, kwargs))
        return status

    client = FilesClient()
    monkeypatch.setattr(client, "_json", fake_json)

    assert client.bucket_status("lab/input data") is status
    assert calls == [("GET", "/gw/buckets/lab%2Finput%20data/status", {})]
