"""R4's submission of already-uploaded objects through UMRS data-ready."""

from __future__ import annotations

from typing import Any

from r4.files import FilesClient


def test_data_ready_returns_request_identity(monkeypatch) -> None:
    response = {
        "request_id": "request-123",
        "job_id": "job-456",
        "server_extension": {"retained": ["unchanged"]},
    }
    objects = [
        {
            "key": "inputs/already uploaded.txt",
            "size": 42,
            "sha256": "a" * 64,
        }
    ]
    calls: list[tuple[str, str, dict[str, Any]]] = []

    def fake_json(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        calls.append((method, path, kwargs))
        return response

    client = FilesClient()
    monkeypatch.setattr(client, "_json", fake_json)

    assert client.data_ready("lab/input data", objects) is response
    assert calls == [
        (
            "POST",
            "/gw/buckets/lab%2Finput%20data/ready",
            {"body": {"objects": objects}},
        )
    ]
