"""R4's optional pipeline-model selection when creating a bucket."""

from __future__ import annotations

from typing import Any

from r4.files import FilesClient


def test_create_bucket_names_model(monkeypatch) -> None:
    response = {
        "bucket": "alice.lab.images",
        "output_bucket": "alice.lab.images-output",
    }
    calls: list[tuple[str, str, dict[str, Any]]] = []

    def fake_json(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        calls.append((method, path, kwargs))
        return response

    client = FilesClient()
    monkeypatch.setattr(client, "_json", fake_json)

    assert client.create_bucket("lab", "images", model="embedder-v1") is response
    assert calls == [
        (
            "POST",
            "/gw/buckets",
            {
                "body": {
                    "project": "lab",
                    "alias": "images",
                    "model": "embedder-v1",
                }
            },
        )
    ]


def test_create_bucket_omits_model_by_default(monkeypatch) -> None:
    response = {
        "bucket": "alice.lab.images",
        "output_bucket": "alice.lab.images-output",
    }
    calls: list[tuple[str, str, dict[str, Any]]] = []

    def fake_json(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        calls.append((method, path, kwargs))
        return response

    client = FilesClient()
    monkeypatch.setattr(client, "_json", fake_json)

    assert client.create_bucket("lab", "images") is response
    assert calls == [
        (
            "POST",
            "/gw/buckets",
            {"body": {"project": "lab", "alias": "images"}},
        )
    ]
