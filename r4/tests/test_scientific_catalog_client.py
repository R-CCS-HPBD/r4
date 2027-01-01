"""Focused tests for the Scientific Catalog client routes (D-39)."""

from __future__ import annotations

from unittest.mock import MagicMock, call

import pytest

from r4.client import Client
from r4.config import Config


@pytest.fixture
def client_and_http(monkeypatch: pytest.MonkeyPatch) -> tuple[Client, MagicMock]:
    client = Client(config=Config(gateway_url="https://gateway.example", api_key="test-key"))
    http = MagicMock()
    http.get.return_value = {"pins": []}
    monkeypatch.setattr(Client, "http", property(lambda _self: http))
    monkeypatch.setattr(Client, "_api_prefix", property(lambda _self: "/gw"))
    return client, http


def test_catalog_pins_by_ref_encodes_ref_as_one_path_segment(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    result = client.catalog_pins_by_ref("dataset/run?version=2#row", project_id="proj-a")

    assert result == {"pins": []}
    http.get.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/pins/by-ref/"
        "dataset%2Frun%3Fversion%3D2%23row",
        params={"project_id": "proj-a"},
        timeout=10,
    )


def test_catalog_pins_by_ref_keeps_ordinary_ref_route(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    client.catalog_pins_by_ref("dataset-123")

    http.get.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/pins/by-ref/dataset-123",
        params=None,
        timeout=10,
    )


def test_catalog_identifier_methods_encode_path_segments(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    catalog_id = "scat/run?version=2#row"
    encoded_id = "scat%2Frun%3Fversion%3D2%23row"
    base_url = "https://gateway.example/gw/scientific-catalogs"

    client.restore_scientific_catalog(catalog_id, version="1.2.3", change_note="restore")
    client.get_scientific_catalog(catalog_id)
    client.patch_scientific_catalog(catalog_id, patch={"description": "updated"})
    client.retire_scientific_catalog(catalog_id)
    client.add_catalog_pin(catalog_id, kind="job", ref="job-1", note="note")
    client.set_catalog_access(catalog_id, ["project-a"])
    client.get_catalog_access(catalog_id)

    assert http.method_calls == [
        call.post(
            f"{base_url}/{encoded_id}/restore",
            json_body={"version": "1.2.3", "change_note": "restore"},
            timeout=10,
        ),
        call.get(f"{base_url}/{encoded_id}", timeout=10),
        call.patch(
            f"{base_url}/{encoded_id}",
            json_body={"description": "updated"},
            timeout=10,
        ),
        call.delete(f"{base_url}/{encoded_id}", timeout=10),
        call.post(
            f"{base_url}/{encoded_id}/pins",
            json_body={"kind": "job", "ref": "job-1", "note": "note"},
            timeout=10,
        ),
        call.put(f"{base_url}/{encoded_id}/access", json_body={"access": ["project-a"]}),
        call.get(f"{base_url}/{encoded_id}/access"),
    ]


def _create_catalog(client: Client, **overrides) -> None:
    kwargs = {
        "project_id": "proj-a",
        "name": "mof-defects",
        "version": "0.1.0",
        "description": "A catalog",
        "ontology": "ontology-a",
        "member_graph_ids": ["kg-1"],
        "skill_ids": ["skill-1"],
        "mcp_server_ids": ["mcp-1"],
        "embedding_model_ids": ["embed-1"],
        "contributors": ["contributor-a"],
        "licence": "CC-BY-4.0",
        "provenance": {"source": "test"},
        "change_note": "initial",
    }
    kwargs.update(overrides)
    client.create_scientific_catalog(**kwargs)


_CATALOG_COLLECTION_FIELDS = (
    "member_graph_ids",
    "skill_ids",
    "mcp_server_ids",
    "embedding_model_ids",
    "contributors",
)


@pytest.mark.parametrize("field", _CATALOG_COLLECTION_FIELDS)
@pytest.mark.parametrize(
    "value",
    [42, "kg-1", {"id": "kg-1"}, ["kg-1", 42], ["kg-1", " \t"]],
)
def test_create_catalog_rejects_invalid_member_collections(
    client_and_http: tuple[Client, MagicMock], field: str, value
) -> None:
    client, http = client_and_http

    with pytest.raises(ValueError, match=field):
        _create_catalog(client, **{field: value})

    http.post.assert_not_called()


@pytest.mark.parametrize("field", _CATALOG_COLLECTION_FIELDS)
@pytest.mark.parametrize(
    "value",
    [42, "kg-1", {"id": "kg-1"}, ["kg-1", 42], ["kg-1", " \t"]],
)
def test_patch_catalog_rejects_invalid_member_collections(
    client_and_http: tuple[Client, MagicMock], field: str, value
) -> None:
    client, http = client_and_http

    with pytest.raises(ValueError, match=field):
        client.patch_scientific_catalog("scat-1", patch={field: value})

    http.patch.assert_not_called()


def test_create_catalog_omits_none_member_collections(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    _create_catalog(client, **{field: None for field in _CATALOG_COLLECTION_FIELDS})

    payload = http.post.call_args.kwargs["json_body"]
    assert all(field not in payload for field in _CATALOG_COLLECTION_FIELDS)


def test_patch_catalog_omits_none_member_collections(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    client.patch_scientific_catalog(
        "scat-1", patch={field: None for field in _CATALOG_COLLECTION_FIELDS}
    )

    http.patch.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-1",
        json_body={},
        timeout=10,
    )


def test_create_catalog_copies_valid_member_collections(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    values = {field: (f"{field}-1", f"{field}-2") for field in _CATALOG_COLLECTION_FIELDS}

    _create_catalog(client, **values)

    payload = http.post.call_args.kwargs["json_body"]
    assert all(payload[field] == list(value) for field, value in values.items())
    assert all(payload[field] is not value for field, value in values.items())


def test_patch_catalog_copies_valid_member_collections(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    values = {field: (f"{field}-1", f"{field}-2") for field in _CATALOG_COLLECTION_FIELDS}

    client.patch_scientific_catalog("scat-1", patch={**values, "description": "updated"})

    expected = {field: list(value) for field, value in values.items()}
    expected["description"] = "updated"
    http.patch.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-1",
        json_body=expected,
        timeout=10,
    )


def test_create_catalog_serializes_redaction_rules(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    rules = [
        {"field": "raw", "action": "drop"},
        {"target": "contributors", "action": "hash", "x-extension": {"kept": True}},
        {"target": "raw", "action": "drop", "kinds": ["code", "text"]},
    ]

    _create_catalog(client, redaction_rules=rules)

    http.post.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs",
        json_body={
            "project_id": "proj-a",
            "name": "mof-defects",
            "version": "0.1.0",
            "description": "A catalog",
            "ontology": "ontology-a",
            "member_graph_ids": ["kg-1"],
            "skill_ids": ["skill-1"],
            "mcp_server_ids": ["mcp-1"],
            "embedding_model_ids": ["embed-1"],
            "contributors": ["contributor-a"],
            "licence": "CC-BY-4.0",
            "provenance": {"source": "test"},
            "change_note": "initial",
            "redaction_rules": rules,
        },
        timeout=10,
    )


@pytest.mark.parametrize(
    "rules",
    [
        {"field": "raw", "action": "drop"},
        "raw",
        [None],
        [[]],
        [{"action": "drop"}],
        [{"field": "", "action": "drop"}],
        [{"field": "   ", "action": "drop"}],
        [{"field": 1, "action": "drop"}],
        [{"target": "", "action": "drop"}],
        [{"target": "   ", "action": "drop"}],
        [{"target": 1, "action": "drop"}],
        [{"field": "raw"}],
        [{"field": "raw", "action": "delete"}],
        [{"field": "raw", "action": "drop", "kinds": "code"}],
        [{"field": "raw", "action": "drop", "kinds": None}],
        [{"field": "raw", "action": "drop", "kinds": [""]}],
        [{"field": "raw", "action": "drop", "kinds": ["   "]}],
        [{"field": "raw", "action": "drop", "kinds": [1]}],
    ],
)
def test_create_catalog_rejects_malformed_redaction_rules(
    client_and_http: tuple[Client, MagicMock], rules
) -> None:
    client, http = client_and_http

    with pytest.raises(ValueError, match="redaction_rules"):
        _create_catalog(client, redaction_rules=rules)

    http.post.assert_not_called()


def test_create_catalog_without_redaction_preserves_request_body(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    _create_catalog(client)

    http.post.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs",
        json_body={
            "project_id": "proj-a",
            "name": "mof-defects",
            "version": "0.1.0",
            "description": "A catalog",
            "ontology": "ontology-a",
            "member_graph_ids": ["kg-1"],
            "skill_ids": ["skill-1"],
            "mcp_server_ids": ["mcp-1"],
            "embedding_model_ids": ["embed-1"],
            "contributors": ["contributor-a"],
            "licence": "CC-BY-4.0",
            "provenance": {"source": "test"},
            "change_note": "initial",
        },
        timeout=10,
    )


def test_restore_scientific_catalog_posts_version_and_change_note(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    restored = {"id": "scat-restored", "status": "active"}
    http.post.return_value = restored

    result = client.restore_scientific_catalog(
        "scat-source", version="0.2.0", change_note="restore v1", timeout=2.5
    )

    assert result is restored
    http.post.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-source/restore",
        json_body={"version": "0.2.0", "change_note": "restore v1"},
        timeout=2.5,
    )


def test_restore_scientific_catalog_uses_default_change_note(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    http.post.return_value = {"id": "scat-restored"}

    result = client.restore_scientific_catalog("scat-source", version="0.2.0")

    assert result == {"id": "scat-restored"}
    http.post.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-source/restore",
        json_body={"version": "0.2.0", "change_note": ""},
        timeout=10,
    )


def test_patch_catalog_serializes_redaction_rules(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http
    rules = [
        {"field": "raw", "action": "drop", "kinds": ["code", "text"]},
        {"target": "metadata.internal", "action": "drop"},
    ]

    client.patch_scientific_catalog("scat-1", patch={"redaction_rules": rules})

    http.patch.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-1",
        json_body={"redaction_rules": rules},
        timeout=10,
    )


def test_patch_catalog_rejects_malformed_redaction_rules(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    with pytest.raises(ValueError, match="redaction_rules"):
        client.patch_scientific_catalog(
            "scat-1",
            patch={"redaction_rules": [{"field": "raw", "action": "delete"}]},
        )

    http.patch.assert_not_called()


def test_patch_catalog_without_redaction_preserves_request_body(
    client_and_http: tuple[Client, MagicMock],
) -> None:
    client, http = client_and_http

    client.patch_scientific_catalog("scat-1", patch={"description": "updated"})

    http.patch.assert_called_once_with(
        "https://gateway.example/gw/scientific-catalogs/scat-1",
        json_body={"description": "updated"},
        timeout=10,
    )
