"""Focused tests for the ADR-136 strict validators and public manifest parser."""

from __future__ import annotations

import builtins
import importlib
import json
import socket
import subprocess
from typing import Any

import pytest

from r4.mcp_workflow_templates import (
    _array,
    _digest,
    _identifier,
    _object,
    _strict_json_loads,
    _text,
    _validate_identity,
    _validate_inputs,
    _validate_package,
    _validate_parameters,
    _validate_tools,
    _validate_trust,
    _version,
    parse_manifest,
)

_PATH = "$.template.value"
_DIGEST_VALUE = "sha256:" + "0123456789abcdef" * 4


@pytest.mark.parametrize(
    "source",
    [
        '{"key": 1, "key": 2}',
        '{"outer": {"key": 1, "key": 2}}',
        '{"outer": [{"key": 1, "key": 2}]}',
        "NaN",
        "Infinity",
        "-Infinity",
        "1e9999",
        '{"nested": -1e9999}',
        '{"unterminated": ',
        b'{"text": "\xff"}',
        '{"key": 1}'.encode("utf-16"),
    ],
    ids=[
        "duplicate-root",
        "duplicate-object",
        "duplicate-in-array",
        "nan",
        "infinity",
        "negative-infinity",
        "overflow",
        "nested-negative-overflow",
        "malformed",
        "non-utf8",
        "utf16-not-accepted",
    ],
)
def test_strict_json_rejects_duplicate_keys_and_non_finite_numbers(source: Any) -> None:
    with pytest.raises(ValueError):
        _strict_json_loads(source)


def test_strict_json_loads_one_object_without_coercion() -> None:
    source = b'{"name":"example","nested":[true,null,1,1.25e2]}'

    assert _strict_json_loads(source) == {
        "name": "example",
        "nested": [True, None, 1, 125.0],
    }


@pytest.mark.parametrize(
    ("helper", "value"),
    [
        (_object, None),
        (_object, []),
        (_object, "object"),
        (_object, 1),
        (_object, False),
        (_array, None),
        (_array, {}),
        (_array, "array"),
        (_array, 1),
        (_array, False),
    ],
    ids=[
        "object-none",
        "object-array",
        "object-string",
        "object-integer",
        "object-boolean",
        "array-none",
        "array-object",
        "array-string",
        "array-integer",
        "array-boolean",
    ],
)
def test_container_helpers_reject_wrong_types_with_path(helper: Any, value: Any) -> None:
    with pytest.raises(ValueError) as caught:
        helper(value, _PATH)

    assert type(caught.value) is ValueError
    assert _PATH in str(caught.value)


def test_container_helpers_return_json_containers() -> None:
    obj: dict[str, Any] = {"items": []}
    array: list[Any] = [obj]

    assert _object(obj, "$.tool") is obj
    assert _array(array, "$.steps") is array


@pytest.mark.parametrize(
    "helper",
    [_text, _identifier, _version, _digest],
    ids=["text", "identifier", "version", "digest"],
)
@pytest.mark.parametrize(
    "value", [None, 1, False, [], {}], ids=["none", "integer", "boolean", "array", "object"]
)
def test_string_helpers_reject_non_strings_with_path(helper: Any, value: Any) -> None:
    with pytest.raises(ValueError) as caught:
        helper(value, _PATH)

    assert type(caught.value) is ValueError
    assert _PATH in str(caught.value)


@pytest.mark.parametrize(
    ("helper", "value"),
    [
        (_text, "  A non-blank description.  "),
        (_identifier, "a"),
        (_identifier, "document_summary"),
        (_identifier, "documents.extract-v2"),
        (_identifier, "a" * 128),
        (_version, "0.0.0"),
        (_version, "1.2.3"),
        (_version, "1.2.3-alpha.1"),
        (_version, "1.2.3-0"),
        (_digest, _DIGEST_VALUE),
    ],
    ids=[
        "text",
        "identifier-minimum",
        "identifier-underscore",
        "identifier-punctuation",
        "identifier-maximum",
        "version-zero",
        "version-release",
        "version-prerelease",
        "version-numeric-prerelease",
        "digest",
    ],
)
def test_shared_primitives_accept_valid_values(helper: Any, value: str) -> None:
    assert helper(value, _PATH) == value


@pytest.mark.parametrize(
    ("helper", "value"),
    [
        (_text, ""),
        (_text, " \n\t"),
        (_identifier, "1document"),
        (_identifier, "Document"),
        (_identifier, "document/name"),
        (_identifier, "documént"),
        (_identifier, "a" * 129),
        (_version, "1.0"),
        (_version, "01.0.0"),
        (_version, "1.0.0+build"),
        (_version, "1.0.0-01"),
        (_version, "1.0.0-alpha..1"),
        (_version, "1\u0661.2.3"),
        (_digest, "a" * 64),
        (_digest, "sha256:" + "a" * 63),
        (_digest, "sha256:" + "A" * 64),
        (_digest, "sha256:" + "g" * 64),
        (_digest, "sha512:" + "a" * 64),
    ],
    ids=[
        "text-empty",
        "text-blank",
        "identifier-leading-digit",
        "identifier-uppercase",
        "identifier-slash",
        "identifier-non-ascii",
        "identifier-too-long",
        "version-missing-patch",
        "version-leading-zero",
        "version-build-metadata",
        "version-numeric-prerelease-zero",
        "version-empty-prerelease-part",
        "version-non-ascii-digit",
        "digest-no-prefix",
        "digest-short",
        "digest-uppercase",
        "digest-non-hex",
        "digest-wrong-algorithm",
    ],
)
def test_shared_primitives_reject_invalid_strings_with_path(helper: Any, value: str) -> None:
    with pytest.raises(ValueError) as caught:
        helper(value, _PATH)

    assert type(caught.value) is ValueError
    assert _PATH in str(caught.value)


def _trust() -> dict[str, Any]:
    return {
        "server_id": "example-mcp",
        "sandbox_profile": "mcp-trusted",
        "tools": ["documents.extract"],
        "egress_allowlist": [],
        "mounts": [],
        "credentials": "none",
    }


def _envelope() -> dict[str, Any]:
    return {
        "schema_version": "1",
        "kind": "mcp_workflow_template",
        "template": {
            "name": "document_summary",
            "version": "1.0.0",
            "digest": "sha256:" + "a" * 64,
        },
        "package": {
            "name": "example-mcp-workflows",
            "version": "2.1.0",
            "digest": "sha256:" + "b" * 64,
            "manifest_digest": "sha256:" + "c" * 64,
            "verification": {
                "method": "registry-ed25519",
                "key_id": "example-key-v1",
                "signature": "signature-placeholder",
            },
        },
        "description": "Extract and summarise supplied document objects.",
        "parameters": {},
        "inputs": [],
        "tools": {},
        "steps": [],
        "outputs": [],
        "trust": _trust(),
    }


def _input() -> dict[str, Any]:
    return {"name": "source_files", "type": "file_list", "required": True}


def _reject(validator: Any, value: Any) -> None:
    with pytest.raises(ValueError):
        validator(value)


def _set_path(manifest: dict[str, Any], path: str, value: Any) -> None:
    target = manifest
    parts = path.split(".")
    for part in parts[:-1]:
        target = target[part]
    target[parts[-1]] = value


def _reject_identity_values(path: str, values: tuple[Any, ...]) -> None:
    for value in values:
        manifest = _envelope()
        _set_path(manifest, path, value)
        _reject(_validate_identity, manifest)


def _identity_rejections() -> None:
    for key, values in {
        "schema_version": ("2", "1.0", 1, None),
        "kind": ("workflow", "MCP_WORKFLOW_TEMPLATE", "", None),
    }.items():
        _reject_identity_values(key, values)
    for path, value in (
        ("description", " \n"),
        ("template.name", ""),
        ("package.name", " "),
        ("package.verification.key_id", ""),
        ("package.verification.signature", "\t"),
    ):
        manifest = _envelope()
        _set_path(manifest, path, value)
        _reject(_validate_identity, manifest)
    for path in ("template.version", "package.version"):
        _reject_identity_values(path, ("1.0", "01.0.0", "1.0.0+build", "latest", None))
    for path in ("template.digest", "package.digest", "package.manifest_digest"):
        _reject_identity_values(
            path, ("sha512:" + "a" * 64, "sha256:" + "A" * 64, "sha256:" + "a" * 63)
        )
    for path in ("package.name", "package.verification.key_id"):
        _reject_identity_values(path, ("https://registry.invalid/item",))
        _reject_identity_values(path, ("registry.invalid/not-an-identity",))
    for key in ("method", "key_id", "signature"):
        manifest = _envelope()
        del manifest["package"]["verification"][key]
        _reject(_validate_identity, manifest)
    manifest = _envelope()
    manifest["package"]["verification"]["method"] = "ed25519"
    _reject(_validate_identity, manifest)
    for key in ("unknown", "entrypoint"):
        manifest = _envelope()
        manifest[key] = {}
        _reject(_validate_identity, manifest)


def _trust_rejections() -> None:
    for key, values in {
        "sandbox_profile": ("in_process", "trusted", "", None),
        "server_id": ("", " ", None),
        "tools": (
            None,
            {},
            [""],
            ["https://registry.invalid/tool"],
            [1],
            ["Bad/Tool"],
            ["documents.extract", "documents.extract"],
        ),
        "egress_allowlist": (
            None,
            {},
            [""],
            [1],
            "example.invalid",
            ["https://registry.invalid"],
            ["*"],
            ["registry.invalid:70000"],
            [".".join(["a"] * 128)],
            ["registry.invalid", "registry.invalid"],
        ),
        "mounts": (None, {}, ["/host"], [""]),
        "credentials": (None, "", "token", "environment"),
    }.items():
        for value in values:
            trust = _trust()
            trust[key] = value
            _reject(_validate_trust, trust)
    for key in ("egress_allowlist", "mounts", "credentials", "tools"):
        trust = _trust()
        del trust[key]
        _reject(_validate_trust, trust)
    for key in ("unknown", "entrypoint"):
        trust = _trust()
        trust[key] = None
        _reject(_validate_trust, trust)
    for value in ("https://registry.invalid/server", "registry.invalid/not-an-identity"):
        trust = _trust()
        trust["server_id"] = value
        _reject(_validate_trust, trust)


def _input_rejections() -> None:
    for key, values in {
        "name": ("", " ", None, 1),
        "type": ("", " ", None, 1),
        "required": (None, 0, 1, "true", [], {}),
        "min_items": (None, -1, 1.5, True, "1", []),
        "max_items": (None, -1, 1.5, False, "1", {}),
    }.items():
        for value in values:
            declaration = _input()
            declaration[key] = value
            _reject(_validate_inputs, [declaration])
    for key in ("name", "type", "required"):
        declaration = _input()
        del declaration[key]
        _reject(_validate_inputs, [declaration])
    declaration = _input()
    declaration["min_items"] = 3
    declaration["max_items"] = 2
    _reject(_validate_inputs, [declaration])
    declaration = _input()
    declaration["media_type"] = " "
    _reject(_validate_inputs, [declaration])
    declaration["type"] = "file"
    _reject(_validate_inputs, [declaration])


def test_identity_trust_and_file_inputs_fail_closed() -> None:
    """Every malformed identity, trust, or file declaration is refused."""
    _identity_rejections()
    _trust_rejections()
    _input_rejections()


def test_identity_trust_and_file_inputs_accept_optional_declarations() -> None:
    manifest = _envelope()
    assert _validate_identity(manifest) == manifest
    assert _validate_package(manifest["package"]) == manifest["package"]
    assert _validate_trust(manifest["trust"]) == manifest["trust"]
    assert _validate_inputs([_input()]) == [_input()]

    trust = _trust()
    trust["egress_allowlist"] = ["registry.invalid", "objects.invalid"]
    assert _validate_trust(trust) == trust
    declaration = _input()
    declaration.update({"media_type": "application/octet-stream", "min_items": 0, "max_items": 4})
    assert _validate_inputs([declaration]) == [declaration]
    assert _validate_inputs([{**_input(), "min_items": 1}]) == [{**_input(), "min_items": 1}]
    assert _validate_inputs([{**_input(), "max_items": 2}]) == [{**_input(), "max_items": 2}]


def _schema(schema_type: Any = "object", **members: Any) -> dict[str, Any]:
    return {
        "type": schema_type,
        "properties": {},
        "required": [],
        "additionalProperties": False,
        **members,
    }


def test_restricted_schemas_reject_malformed_types() -> None:
    malformed = [
        _schema([]),
        _schema(3),
        _schema({"name": "object"}),
        _schema(None),
        _schema(properties=[]),
        _schema(properties="name"),
        _schema(required={}),
        _schema(required="name"),
        _schema(required=[1]),
        _schema(required=[""]),
        _schema(properties={"value": {"type": "array", "items": []}}),
        _schema(properties={"value": {"type": "array", "items": "string"}}),
        _schema(properties={"value": {"type": "string", "enum": {}}}),
        _schema(properties={"value": {"type": "string", "enum": "one"}}),
        _schema(additionalProperties=0),
        _schema(additionalProperties="false"),
        _schema(additionalProperties=[]),
        _schema(additionalProperties={}),
        _schema(description=4),
        _schema(properties={"value": {"type": "number", "minimum": "0"}}),
        _schema(properties={"value": {"type": "number", "maximum": True}}),
        _schema(properties={"value": {"type": "array", "minItems": -1}}),
        _schema(properties={"value": {"type": "array", "minItems": 1.5}}),
        _schema(properties={"value": {"type": "array", "maxItems": False}}),
    ]
    for schema in malformed:
        with pytest.raises(ValueError):
            _validate_parameters(schema)

    nested = _schema(properties={"child": {"type": [], "additionalProperties": False}})
    with pytest.raises(ValueError, match=r"\.type must be a string"):
        _validate_parameters(nested)


def test_restricted_schemas_reject_unknown_open_or_incomplete_objects() -> None:
    for member in ("type", "properties", "required", "additionalProperties"):
        schema = _schema()
        del schema[member]
        with pytest.raises(ValueError, match="missing required member"):
            _validate_parameters(schema)

    for schema in (
        _schema("string"),
        _schema(pattern="^x"),
        _schema(properties={"child": {"type": "object", "additionalProperties": True}}),
        _schema(properties={"child": {"type": "object"}}),
        _schema(properties={"child": {"type": "string", "$ref": "#/x"}}),
    ):
        with pytest.raises(ValueError):
            _validate_parameters(schema)


def test_restricted_parameter_schema_accepts_supported_declarations() -> None:
    schema = _schema(
        description="Scalar, array, enum, defaults, bounds, and a closed nested object.",
        properties={
            "title": {"type": "string", "description": "Display title"},
            "count": {"type": "integer", "minimum": 0, "maximum": 10, "default": 2},
            "ratio": {"type": "number", "minimum": 0.0, "maximum": 1.0},
            "enabled": {"type": "boolean", "default": False},
            "mode": {"type": "string", "enum": ["fast", "careful"], "default": "fast"},
            "tags": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 0,
                "maxItems": 4,
                "default": ["science"],
            },
            "nested": {
                "type": "object",
                "properties": {"label": {"type": "string", "default": "example"}},
                "required": [],
                "additionalProperties": False,
                "default": {"label": "example"},
            },
        },
        required=["title"],
    )

    assert _validate_parameters(schema) == schema


def test_restricted_tool_input_and_output_schemas_are_validated() -> None:
    tools = {
        "documents.extract": {
            "input_schema": _schema(
                properties={
                    "language": {"type": "string", "enum": ["en", "fr"], "default": "en"},
                    "pages": {
                        "type": "array",
                        "items": {"type": "integer", "minimum": 1},
                        "maxItems": 8,
                    },
                },
                required=["pages"],
            ),
            "output_schema": _schema(
                properties={
                    "result": {
                        "type": "object",
                        "properties": {"text": {"type": "string"}},
                        "required": ["text"],
                        "additionalProperties": False,
                    },
                    "ok": {"type": "boolean", "default": True},
                },
                required=["result"],
            ),
        }
    }

    assert _validate_tools(tools) == tools

    broken = {"documents.extract": {"input_schema": _schema([]), "output_schema": _schema()}}
    with pytest.raises(ValueError, match="type must be a string"):
        _validate_tools(broken)


def test_parameter_defaults_obey_their_declared_schema() -> None:
    required_default = _schema(
        properties={"count": {"type": "integer", "default": 1}}, required=["count"]
    )
    with pytest.raises(ValueError, match="required and cannot have a default"):
        _validate_parameters(required_default)

    for default in (
        {"type": "integer", "default": True},
        {"type": "string", "enum": ["one"], "default": "two"},
        {"type": "integer", "minimum": 1, "default": 0},
        {"type": "array", "items": {"type": "string"}, "default": [1]},
    ):
        schema = _schema(properties={"value": default})
        with pytest.raises(ValueError, match="default"):
            _validate_parameters(schema)


def _step() -> dict[str, Any]:
    return {
        "id": "extract",
        "description": "Extract the supplied documents.",
        "tool": "documents.extract",
        "depends_on": [],
        "arguments": {"literal": {"nested": [True, None, 1.5]}},
        "outputs": [{"name": "result_file", "type": "file", "path": "/result"}],
    }


def _top_output() -> dict[str, Any]:
    return {
        "name": "result",
        "type": "file",
        "from_step": "extract",
        "from_output": "result_file",
        "required": True,
    }


def _manifest() -> dict[str, Any]:
    manifest = _envelope()
    manifest.update(
        {
            "parameters": _schema(),
            "inputs": [_input()],
            "tools": {
                "documents.extract": {
                    "input_schema": _schema(),
                    "output_schema": _schema(),
                }
            },
            "steps": [_step()],
            "outputs": [_top_output()],
        }
    )
    return manifest


def _encoded(manifest: dict[str, Any]) -> str:
    return json.dumps(manifest, separators=(",", ":"))


def test_minimal_well_formed_manifest_parses_without_io_or_imports(monkeypatch) -> None:
    expected = _manifest()

    def forbidden(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("manifest parsing attempted an external side effect")

    monkeypatch.setattr(builtins, "open", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(subprocess, "run", forbidden)
    monkeypatch.setattr(subprocess, "Popen", forbidden)
    monkeypatch.setattr(importlib, "import_module", forbidden)

    assert parse_manifest(_encoded(expected)) == expected
    assert parse_manifest(_encoded(expected).encode("utf-8")) == expected


def test_rejects_duplicate_keys_and_executable_members() -> None:
    duplicate = _encoded(_manifest()).replace(
        '"schema_version":"1"', '"schema_version":"1","schema_version":"1"', 1
    )
    with pytest.raises(ValueError, match="duplicate JSON key"):
        parse_manifest(duplicate)

    for number in ("NaN", "Infinity", "-Infinity", "1e999"):
        manifest = _manifest()
        manifest["parameters"]["default"] = number
        text = _encoded(manifest).replace(f'"default":"{number}"', f'"default":{number}')
        with pytest.raises(ValueError, match="non-finite JSON number"):
            parse_manifest(text)

    for path in ("unexpected", "package.unexpected", "trust.unexpected"):
        manifest = _manifest()
        _set_path(manifest, path, {})
        with pytest.raises(ValueError, match="unknown member"):
            parse_manifest(_encoded(manifest))

    executable_members = (
        "entrypoint",
        "command",
        "script",
        "shell",
        "install",
        "postinstall",
        "requirements",
        "dependencies",
        "build",
        "hooks",
        "callback",
        "code",
        "url",
        "environment",
        "environment_override",
    )
    for member in executable_members:
        manifest = _manifest()
        manifest["steps"][0]["arguments"]["literal"] = {"nested": [{member: "contributed"}]}
        with pytest.raises(ValueError, match=member):
            parse_manifest(_encoded(manifest))


@pytest.mark.parametrize(
    ("section", "value"),
    [
        ("steps", None),
        ("steps", {}),
        ("steps", [None]),
        ("steps", [{}]),
        ("steps", [{**_step(), "extra": True}]),
        ("steps", [{**_step(), "depends_on": {}}]),
        ("steps", [{**_step(), "depends_on": ["extract", 1]}]),
        ("steps", [{**_step(), "arguments": []}]),
        ("steps", [{**_step(), "outputs": {}}]),
        ("steps", [{**_step(), "outputs": [{}]}]),
        (
            "steps",
            [{**_step(), "outputs": [{"name": "result", "type": "file", "path": "relative"}]}],
        ),
        ("outputs", None),
        ("outputs", {}),
        ("outputs", [{}]),
        ("outputs", [{**_top_output(), "type": "file_list"}]),
        ("outputs", [{**_top_output(), "required": 1}]),
        ("parameters", _schema([])),
        (
            "tools",
            {
                "documents.extract": {
                    "input_schema": _schema([]),
                    "output_schema": _schema(),
                }
            },
        ),
    ],
    ids=[
        "steps-null",
        "steps-object",
        "step-null",
        "step-empty",
        "step-unknown",
        "dependencies-object",
        "dependency-number",
        "arguments-array",
        "step-outputs-object",
        "step-output-empty",
        "step-output-relative-pointer",
        "outputs-null",
        "outputs-object",
        "output-empty",
        "output-not-file",
        "output-required-number",
        "schema-type-array",
        "tool-schema-type-array",
    ],
)
def test_public_parser_rejects_malformed_structures(section: str, value: Any) -> None:
    manifest = _manifest()
    manifest[section] = value

    with pytest.raises(ValueError):
        parse_manifest(_encoded(manifest))


@pytest.mark.parametrize("section", ["parameters", "inputs", "tools", "steps", "outputs", "trust"])
def test_public_parser_rejects_missing_envelope_sections(section: str) -> None:
    manifest = _manifest()
    del manifest[section]

    with pytest.raises(ValueError, match="missing required member"):
        parse_manifest(_encoded(manifest))


def test_public_parser_converts_deep_json_recursion_to_value_error() -> None:
    deeply_nested = "[" * 2_000 + "]" * 2_000

    with pytest.raises(ValueError):
        parse_manifest(deeply_nested)


@pytest.mark.parametrize(
    "reference",
    [
        {"$step": "extract"},
        {"$step": "extract", "output": "result_file", "extra": None},
        {"$step": "extract", "output": 1},
        {"$param": "title", "extra": None},
        {"$param": 1},
        {"$input": "source_files", "extra": None},
        {"$input": 1},
    ],
    ids=[
        "step-missing-output",
        "step-sibling",
        "step-output-number",
        "param-sibling",
        "param-number",
        "input-sibling",
        "input-number",
    ],
)
def test_public_parser_rejects_malformed_argument_references(reference: Any) -> None:
    manifest = _manifest()
    manifest["steps"][0]["arguments"] = {"nested": [{"value": reference}]}

    with pytest.raises(ValueError):
        parse_manifest(_encoded(manifest))


def test_public_parser_leaves_graph_resolution_to_the_downstream_validator() -> None:
    manifest = _manifest()
    manifest["steps"][0]["depends_on"] = ["extract", "undeclared"]
    manifest["steps"][0]["arguments"]["previous"] = {
        "$step": "undeclared",
        "output": "result_file",
    }
    manifest["outputs"][0]["from_step"] = "undeclared"

    assert parse_manifest(_encoded(manifest)) == manifest
