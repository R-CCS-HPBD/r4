"""Round-result storage through the established publication artifact route."""

from __future__ import annotations

import json

import pytest

from r4.research_loop.result_storage import ResultStorageError, store_round_result


class _Artifacts:
    def __init__(self):
        self.registrations = []

    def register(self, artifact_type, name, owner_id, uri, **kwargs):
        self.registrations.append((artifact_type, name, owner_id, uri, kwargs))
        return {"id": "artifact-round-result", "uri": "memory://registered-result"}


class _Client:
    """The loop fake's established upload and registration receipt shapes."""

    def __init__(self):
        self.uploads = []
        self.artifacts = _Artifacts()

    def upload_file_bytes(self, filename, content, *, content_type, purpose, key=None):
        self.uploads.append((filename, content, content_type, purpose))
        return {"id": "upload-round-result", "uri": "memory://round-result"}


def _publication():
    return {"id": "pub-round-7", "project_id": "project-7"}


def test_store_round_result_uploads_and_registers_the_result_document(tmp_path):
    result_path = tmp_path / "result.json"
    result_bytes = '{\n "run_id": "run-7",\n "note": "café",\n "extra": [1, 2]\n}\n'.encode("utf-8")
    result_path.write_bytes(result_bytes)
    doc = {
        "run_id": "run-7",
        "result_path": str(result_path),
        "durable": {"job_id": "recorded-job-7"},
    }
    client = _Client()

    uri = store_round_result(client, _publication(), doc, owner_id="owner-7")

    assert uri == "memory://round-result"
    assert client.uploads == [
        (
            "team-run-result-pub-round-7.json",
            result_bytes,
            "application/json",
            "publications",
        )
    ]
    assert client.artifacts.registrations == [
        (
            "result",
            "team-run-result-pub-round-7.json",
            "owner-7",
            "memory://round-result",
            {
                "project_id": "project-7",
                "metadata": {
                    "publication_id": "pub-round-7",
                    "run_id": "run-7",
                    "kind": "team_run_result",
                },
            },
        )
    ]


def test_store_round_result_serializes_a_document_deterministically():
    publication = _publication()
    doc = {"run_id": "run-7", "nested": {"z": 1, "a": "café"}}
    reordered = {"nested": {"a": "café", "z": 1}, "run_id": "run-7"}
    first = _Client()
    second = _Client()

    store_round_result(first, publication, doc, owner_id="owner-7")
    store_round_result(second, publication, reordered, owner_id="owner-7")

    expected = json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True, default=str).encode(
        "utf-8"
    )
    assert first.uploads[0][1] == expected
    assert second.uploads[0][1] == expected


@pytest.mark.parametrize("receipt", [{}, {"id": "upload-round-result"}, {"uri": ""}])
def test_store_round_result_refuses_an_upload_receipt_without_a_uri(monkeypatch, receipt):
    client = _Client()
    monkeypatch.setattr(client, "upload_file_bytes", lambda *args, **kwargs: receipt)

    with pytest.raises(ResultStorageError, match="upload receipt carries no uri"):
        store_round_result(client, _publication(), {"run_id": "run-7"}, owner_id="owner-7")

    assert client.artifacts.registrations == []


def test_store_round_result_refuses_registration_without_an_artifact_id(monkeypatch):
    client = _Client()
    monkeypatch.setattr(
        client.artifacts,
        "register",
        lambda *args, **kwargs: {"uri": "memory://registered-result"},
    )

    with pytest.raises(ResultStorageError, match="is missing artifact id"):
        store_round_result(client, _publication(), {"run_id": "run-7"}, owner_id="owner-7")


def test_store_round_result_propagates_upload_failures(monkeypatch):
    client = _Client()
    offline = OSError("result store offline")

    def fail_upload(*args, **kwargs):
        raise offline

    monkeypatch.setattr(client, "upload_file_bytes", fail_upload)
    with pytest.raises(OSError) as caught:
        store_round_result(client, _publication(), {"run_id": "run-7"}, owner_id="owner-7")

    assert caught.value is offline
    assert client.artifacts.registrations == []


def test_store_round_result_propagates_registration_failures(monkeypatch):
    client = _Client()
    offline = OSError("artifact registry offline")

    def fail_registration(*args, **kwargs):
        raise offline

    monkeypatch.setattr(client.artifacts, "register", fail_registration)
    with pytest.raises(OSError) as caught:
        store_round_result(client, _publication(), {"run_id": "run-7"}, owner_id="owner-7")

    assert caught.value is offline
    assert len(client.uploads) == 1
