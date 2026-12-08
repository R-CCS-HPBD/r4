"""ADR-105 D-1 (slice S1): the UMRS agent capability manifest.

Offline mirror of ``tools/umrs_agent_manifest.py --check``: the committed
``contracts/umrs-http/v1/agent-tools.json`` and ``agent-openapi.json`` are
what the pinned UMRS app and the allowlist produce. The builder itself is
pinned on synthetic specifications (unknown or untyped operations are
refused; identity headers never reach the agent surface). The r4 side of the
allowlist is ``r4/tests/test_umrs_agent_manifest_parity.py``.
"""

from __future__ import annotations

import json
from copy import deepcopy

import pytest

from tools import umrs_agent_manifest as manifest

_REF = "#/components/schemas/"


def _op(op_id: str, *, body: dict | None = None, response: dict | None = None, headers=()) -> dict:
    op = {
        "operationId": op_id,
        "parameters": [{"in": "header", "name": h, "schema": {"type": "string"}} for h in headers],
        "responses": {"200": {"content": {"application/json": {"schema": response or {}}}}},
    }
    if body is not None:
        op["requestBody"] = {"content": {"application/json": {"schema": body}}}
    return op


def _spec(paths: dict, schemas: dict | None = None) -> dict:
    return {
        "openapi": "3.1.0",
        "info": {"title": "t"},
        "paths": paths,
        "components": {"schemas": schemas or {}},
    }


def _allow(*ids: str) -> dict:
    return {
        "version": 1,
        "operations": [
            {
                "operation_id": i,
                "tool": i,
                "risk": "safe",
                "taint": "none",
                "scope": "mcp-eligible",
                "site": False,
            }
            for i in ids
        ],
    }


def test_committed_artifacts_match_the_pinned_umrs():
    assert manifest.drifted() == [], "run: python tools/umrs_agent_manifest.py --write"


def test_every_allowlisted_operation_is_in_the_manifest():
    allow = json.loads(manifest.ALLOWLIST.read_text())
    built = json.loads((manifest.OUT_DIR / manifest.MANIFEST_NAME).read_text())
    assert [r["operation_id"] for r in built["operations"]] == sorted(
        r["operation_id"] for r in allow["operations"]
    )


def test_unknown_operation_is_a_problem():
    _, _, problems = manifest.build(_spec({}), _allow("ghost"))
    assert problems == ["ghost: no UMRS route declares this explicit operation_id"]


def test_untyped_request_and_response_are_refused():
    spec = _spec(
        {"/x": {"post": _op("x_run", body={"type": "object"}, response={"type": "object"})}}
    )
    _, _, problems = manifest.build(spec, _allow("x_run"))
    assert problems == [
        "x_run: untyped request body (type before expose)",
        "x_run: untyped success response (type before expose)",
    ]


def test_identity_headers_are_stripped_and_schemas_closed_over():
    schemas = {
        "Out": {"type": "object", "properties": {"inner": {"$ref": _REF + "Inner"}}},
        "Inner": {"type": "object", "properties": {"v": {"type": "string"}}},
        "Unused": {"type": "object", "properties": {}},
    }
    headers = ("x-user-id", "x-verified-project-id", "x-project-memberships-hmac", "x-request-id")
    spec = _spec(
        {"/x": {"get": _op("x_get", response={"$ref": _REF + "Out"}, headers=headers)}}, schemas
    )
    built, subset, problems = manifest.build(spec, _allow("x_get"))
    assert problems == []
    params = subset["paths"]["/x"]["get"]["parameters"]
    assert [p["name"] for p in params] == ["x-request-id"]
    assert sorted(subset["components"]["schemas"]) == ["Inner", "Out"]
    assert built["operations"][0]["response_schema"] == "Out"


def _semantic_document() -> dict:
    return {
        "info": {"title": "t", "x-generated-with": {"fastapi": "0"}},
        "paths": {"/x": {"post": {"description": "operation text"}}},
        "components": {
            "schemas": {
                "Body": {
                    "type": "object",
                    "properties": {"value": {"type": "string", "description": "old"}},
                }
            }
        },
    }


def _semantic_change(kind: str) -> dict:
    changed = _semantic_document()
    properties = changed["components"]["schemas"]["Body"]["properties"]
    if kind == "property-add":
        properties["extra"] = {"type": "string"}
    elif kind == "property-remove":
        properties.pop("value")
    elif kind == "property-description":
        properties["value"]["description"] = "new"
    elif kind == "operation-description":
        changed["paths"]["/x"]["post"]["description"] = "new operation text"
    elif kind == "other-info":
        changed["info"]["title"] = "other"
    return changed


def test_cross_version_openapi_comparison_ignores_only_generator_metadata(monkeypatch):
    name = manifest.OPENAPI_NAME
    committed = json.dumps(_semantic_document(), indent=2)
    fresh = _semantic_document()
    fresh["info"]["x-generated-with"] = {"fastapi": "1", "pydantic": "1"}
    monkeypatch.setattr(manifest, "generator_versions", lambda: {"fastapi": "1"})
    assert manifest._same(name, committed, json.dumps(fresh, separators=(",", ":")))
    assert not manifest._same(manifest.MANIFEST_NAME, "{}\n", "{ }")


@pytest.mark.parametrize(
    "kind",
    [
        "property-add",
        "property-remove",
        "property-description",
        "operation-description",
        "other-info",
    ],
)
def test_cross_version_comparison_catches_semantic_drift(monkeypatch, kind):
    """Paths, methods and component names stay fixed for every mutation."""
    committed = json.dumps(_semantic_document())
    changed = _semantic_change(kind)
    assert set(changed["paths"]) == {"/x"}
    assert set(changed["paths"]["/x"]) == {"post"}
    assert set(changed["components"]["schemas"]) == {"Body"}
    monkeypatch.setattr(manifest, "generator_versions", lambda: {"fastapi": "1"})
    assert not manifest._same(manifest.OPENAPI_NAME, committed, json.dumps(changed))


def test_openapi_text_must_still_be_exact_for_the_same_generator(monkeypatch):
    committed = json.dumps(_semantic_document())
    monkeypatch.setattr(manifest, "generator_versions", lambda: {"fastapi": "0"})
    changed = json.dumps(_semantic_change("operation-description"))
    assert manifest._same(manifest.OPENAPI_NAME, committed, committed)
    assert not manifest._same(manifest.OPENAPI_NAME, committed, changed)


_RESERVED = ("grant_id", "intent", "signature")


def _reserved_properties(*, read_only: bool = False) -> dict:
    return {name: {"type": "string", "readOnly": read_only} for name in _RESERVED}


def _reserved_request_spec() -> tuple[dict, dict]:
    request = {
        "type": "object",
        "properties": {"value": {"type": "string"}, **_reserved_properties()},
        "required": ["value", *_RESERVED],
    }
    response = {
        "type": "object",
        "properties": {
            "requires_intent": {"type": "boolean", "readOnly": True},
            **_reserved_properties(read_only=True),
        },
    }
    op = _op("x_run", body={"$ref": _REF + "Request"}, response={"$ref": _REF + "Response"})
    op["parameters"] += [
        {"in": "query", "name": name, "schema": {"type": "string"}} for name in _RESERVED
    ]
    op["parameters"].append({"in": "query", "name": "scope", "schema": {"type": "string"}})
    schemas = {"Request": request, "Response": response}
    return _spec({"/x": {"post": op}}, schemas=schemas), response


def test_reserved_request_inputs_are_removed_without_touching_response_schemas():
    spec, response = _reserved_request_spec()
    original = deepcopy(spec)
    _, subset, problems = manifest.build(spec, _allow("x_run"))
    assert problems == []
    names = [p["name"] for p in subset["paths"]["/x"]["post"]["parameters"]]
    assert names == ["scope"]
    projected = subset["components"]["schemas"]["Request"]
    assert set(projected["properties"]) == {"value"}
    assert projected["required"] == ["value"]
    assert subset["components"]["schemas"]["Response"] == response
    assert spec == original


def test_reserved_projection_does_not_leave_an_empty_required_list():
    body = {
        "type": "object",
        "properties": {name: {"type": "string"} for name in _RESERVED},
        "required": list(_RESERVED),
    }
    op = _op("x_run", body={"$ref": _REF + "Request"}, response={"$ref": _REF + "Response"})
    schemas = {"Request": body, "Response": {"type": "object", "properties": {}}}
    _, subset, problems = manifest.build(
        _spec({"/x": {"post": op}}, schemas=schemas), _allow("x_run")
    )
    assert problems == []
    assert subset["components"]["schemas"]["Request"]["properties"] == {}
    assert "required" not in subset["components"]["schemas"]["Request"]


def test_shared_request_response_schema_is_a_problem_not_a_response_mutation():
    shared = {
        "type": "object",
        "properties": {"grant_id": {"type": "string", "readOnly": True}},
        "required": ["grant_id"],
    }
    op = _op("x_run", body={"$ref": _REF + "Shared"}, response={"$ref": _REF + "Shared"})
    spec = _spec({"/x": {"post": op}}, schemas={"Shared": shared})
    original = deepcopy(spec)
    _, subset, problems = manifest.build(spec, _allow("x_run"))
    assert len(problems) == 1
    assert "request/response shared schema" in problems[0]
    assert "Shared" in problems[0]
    assert subset["components"]["schemas"]["Shared"] == shared
    assert spec == original


_IDENTITY_QUERY = ("caller_user_id", "caller_project_id", "is_admin", "verified_project_id")
_IDENTITY_HEADER_PREFIXES = ("x-user-", "x-verified-")
_IDENTITY_OWNERS = frozenset(
    {
        ("workflow_list", "user_id"),
        ("workflow_executions", "user_id"),
        ("model_list", "user_id"),
        ("model_list", "project_memberships"),
        ("model_details", "user_id"),
        ("model_details", "project_memberships"),
    }
)


def _committed_params() -> list[tuple[str, str]]:
    doc = json.loads((manifest.OUT_DIR / manifest.OPENAPI_NAME).read_text())
    return [
        (op["operationId"], p["name"].lower())
        for item in doc["paths"].values()
        for op in item.values()
        for p in op.get("parameters", [])
    ]


def _is_identity(op_id: str, name: str) -> bool:
    if name in _IDENTITY_QUERY or name in {"x-r4-session-id", "authorization", "x-project-id"}:
        return True
    if name.startswith(_IDENTITY_HEADER_PREFIXES) or name.endswith("-hmac"):
        return True
    return (op_id, name) in _IDENTITY_OWNERS


def test_committed_surface_has_no_identity_input():
    """Identity headers, MVP identity queries and route-specific owners stay hidden."""
    params = _committed_params()
    assert [row for row in params if _is_identity(*row)] == []
    # Real filters stay: an admin's project filter, the corpus, the session filter.
    assert {
        ("job_list", "project_id"),
        ("rag_list_documents", "project_id"),
        ("job_events", "session_id"),
    } <= set(params)


@pytest.mark.parametrize(
    "op_id", ["workflow_list", "workflow_executions", "model_list", "model_details"]
)
def test_identity_query_and_session_header_are_stripped(op_id):
    op = _op(op_id, headers=("x-r4-session-id", "authorization", "x-project-id", "x-request-id"))
    op["parameters"] += [
        {"in": "query", "name": n, "schema": {"type": "string"}}
        for n in (
            *_IDENTITY_QUERY,
            "user_id",
            *(("project_memberships",) if op_id.startswith("model_") else ()),
            "scope",
        )
    ]
    _, subset, _ = manifest.build(_spec({"/w": {"get": op}}), _allow(op_id))
    names = [p["name"] for p in subset["paths"]["/w"]["get"]["parameters"]]
    assert names == ["x-request-id", "scope"]


def test_user_id_is_kept_where_the_route_honours_it():
    op = _op("other_list")
    op["parameters"] = [{"in": "query", "name": "user_id", "schema": {"type": "string"}}]
    _, subset, _ = manifest.build(_spec({"/o": {"get": op}}), _allow("other_list"))
    assert [p["name"] for p in subset["paths"]["/o"]["get"]["parameters"]] == ["user_id"]


def test_the_mcp_package_mirror_is_byte_exact(tmp_path):
    """ADR-105 D-2 (S5): the MCP server reads its package copy at runtime."""
    assert manifest.mirror_drift() == []
    for name in (manifest.MANIFEST_NAME, manifest.OPENAPI_NAME):
        (tmp_path / name).write_text("{}\n")
    assert len(manifest.mirror_drift(manifest.OUT_DIR, tmp_path)) == 2


def test_the_native_umrs_mcp_mirror_is_byte_exact():
    """ADR-124: the native package consumes the same generated artifacts."""
    assert manifest.UMRS_MCP_MIRROR_DIR in manifest.MIRROR_DIRS
    for name in (manifest.MANIFEST_NAME, manifest.OPENAPI_NAME):
        source = manifest.OUT_DIR / name
        packaged = manifest.UMRS_MCP_MIRROR_DIR / name
        assert packaged.read_bytes() == source.read_bytes()


def test_the_canonical_umrs_contract_and_allowlist_are_byte_exact():
    assert manifest.CANONICAL_OUT_DIR in manifest.MIRROR_DIRS
    for name in (manifest.MANIFEST_NAME, manifest.OPENAPI_NAME):
        assert (manifest.CANONICAL_OUT_DIR / name).read_bytes() == (
            manifest.OUT_DIR / name
        ).read_bytes()
    assert manifest.CANONICAL_ALLOWLIST.read_bytes() == manifest.ALLOWLIST.read_bytes()
