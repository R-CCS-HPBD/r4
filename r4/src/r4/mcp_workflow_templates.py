"""Strict manifest parsing and deterministic DAG construction for ADR-136.

The validators do not resolve packages, verify signatures, lower graphs, or
execute content.  Native lowering and JSON-Schema type checking remain
downstream operations on the returned JSON data and graph.
"""

from __future__ import annotations

import heapq
import json
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, cast

from r4.workflow_lint import is_semver

__all__ = [
    "MCPWorkflowGraph",
    "MCPWorkflowReference",
    "MCPWorkflowStep",
    "build_graph",
    "parse_manifest",
]

_IDENTIFIER = re.compile(r"[a-z][a-z0-9_.-]{0,127}")
_RESERVED_REFERENCE_NAMES = frozenset({"project_id", "mcp_tools"})
_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
_URL = re.compile(r"(?:[A-Za-z][A-Za-z0-9+.-]*:|//)")
_EGRESS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_EGRESS_HOST = re.compile(rf"{_EGRESS_LABEL}(?:\.{_EGRESS_LABEL})*(?::[0-9]{{1,5}})?")
_IDENTITY_KEYS = frozenset({"schema_version", "kind", "template", "package", "description"})
_ENVELOPE_KEYS = frozenset({"parameters", "inputs", "tools", "steps", "outputs", "trust"})
_MANIFEST_KEYS = _IDENTITY_KEYS | _ENVELOPE_KEYS
_TEMPLATE_KEYS = frozenset({"name", "version", "digest"})
_PACKAGE_KEYS = frozenset({"name", "version", "digest", "manifest_digest", "verification"})
_SCHEMA_KEYS = frozenset(
    {
        "type",
        "description",
        "default",
        "enum",
        "minimum",
        "maximum",
        "minItems",
        "maxItems",
        "items",
        "properties",
        "required",
        "additionalProperties",
    }
)
_SCHEMA_TYPES = frozenset({"string", "integer", "number", "boolean", "array", "object"})
_TOOL_KEYS = frozenset({"input_schema", "output_schema"})
_SCHEMA_ROOT_KEYS = frozenset({"type", "properties", "required", "additionalProperties"})
_VERIFICATION_KEYS = frozenset({"method", "key_id", "signature"})
_TRUST_KEYS = frozenset(
    {"server_id", "sandbox_profile", "tools", "egress_allowlist", "mounts", "credentials"}
)
_INPUT_REQUIRED_KEYS = frozenset({"name", "type", "required"})
_INPUT_OPTIONAL_KEYS = frozenset({"media_type", "min_items", "max_items"})
_STEP_KEYS = frozenset({"id", "description", "tool", "depends_on", "arguments", "outputs"})
_STEP_OUTPUT_KEYS = frozenset({"name", "type", "path"})
_OUTPUT_KEYS = frozenset({"name", "type", "from_step", "from_output", "required"})
_OUTPUT_TYPES = frozenset({"string", "integer", "number", "boolean", "object", "array", "file"})
_EXECUTABLE_MEMBERS = frozenset(
    {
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
    }
)
_JSON_POINTER = re.compile(r"(?:/(?:[^~/]|~[01])*)*")


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _no_json_constant(name: str) -> Any:
    raise ValueError(f"non-finite JSON number {name!r} is not allowed")


def _finite_json_float(value: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"non-finite JSON number {value!r} is not allowed")
    return result


def _strict_json_loads(source: str | bytes) -> Any:
    """Decode JSON without duplicate keys or non-finite numbers."""
    if isinstance(source, bytes):
        try:
            text = source.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError("JSON input must be UTF-8") from exc
    elif isinstance(source, str):
        text = source
    else:
        raise ValueError("JSON input must be text or UTF-8 bytes")
    try:
        return json.loads(
            text,
            object_pairs_hook=_no_duplicate_keys,
            parse_constant=_no_json_constant,
            parse_float=_finite_json_float,
        )
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError(f"invalid strict JSON: {exc}") from exc


def _object(value: Any, path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be a JSON object")
    return value


def _array(value: Any, path: str) -> list[Any]:
    if not isinstance(value, list):
        raise ValueError(f"{path} must be a JSON array")
    return value


def _text(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{path} must be a non-blank string")
    return value


def _identifier(value: Any, path: str) -> str:
    text = _text(value, path)
    if not _IDENTIFIER.fullmatch(text):
        raise ValueError(f"{path} must be an ASCII identifier of at most 128 characters")
    return text


def _version(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value.isascii() or not is_semver(value):
        raise ValueError(f"{path} must be an exact SemVer MAJOR.MINOR.PATCH[-prerelease] version")
    return value


def _digest(value: Any, path: str) -> str:
    if not isinstance(value, str) or not _DIGEST.fullmatch(value):
        raise ValueError(f"{path} must be sha256: followed by 64 lowercase hex digits")
    return value


def _closed_object(
    value: Any,
    required: frozenset[str],
    optional: frozenset[str],
    path: str,
) -> dict[str, Any]:
    """Return an object only when its members are exactly declared."""
    result = _object(value, path)
    if not all(isinstance(key, str) for key in result):
        raise ValueError(f"{path} member names must be strings")
    actual = set(result)
    missing = sorted(required - actual)
    unknown = sorted(actual - required - optional)
    if missing:
        raise ValueError(f"{path} is missing required member(s): {', '.join(missing)}")
    if unknown:
        raise ValueError(f"{path} has unknown member(s): {', '.join(unknown)}")
    return result


def _not_url(value: Any, path: str) -> str:
    text = _text(value, path)
    if _URL.match(text.strip()):
        raise ValueError(f"{path} must be a registry identity, not a URL")
    return text


def _validate_template(value: Any) -> dict[str, Any]:
    template = _closed_object(value, _TEMPLATE_KEYS, frozenset(), "$.template")
    _identifier(template["name"], "$.template.name")
    _version(template["version"], "$.template.version")
    _digest(template["digest"], "$.template.digest")
    return template


def _validate_package(value: Any) -> dict[str, Any]:
    package = _closed_object(value, _PACKAGE_KEYS, frozenset(), "$.package")
    name = _not_url(package["name"], "$.package.name")
    _identifier(name, "$.package.name")
    _version(package["version"], "$.package.version")
    _digest(package["digest"], "$.package.digest")
    _digest(package["manifest_digest"], "$.package.manifest_digest")
    verification = _closed_object(
        package["verification"], _VERIFICATION_KEYS, frozenset(), "$.package.verification"
    )
    if verification["method"] != "registry-ed25519":
        raise ValueError("$.package.verification.method must be 'registry-ed25519'")
    key_id = _not_url(verification["key_id"], "$.package.verification.key_id")
    _identifier(key_id, "$.package.verification.key_id")
    _text(verification["signature"], "$.package.verification.signature")
    return package


def _validate_identity(value: Any) -> dict[str, Any]:
    """Validate the closed identity envelope without assembling a manifest."""
    manifest = _closed_object(value, _IDENTITY_KEYS, _ENVELOPE_KEYS, "$")
    if manifest["schema_version"] != "1":
        raise ValueError("$.schema_version must be exactly '1'")
    if manifest["kind"] != "mcp_workflow_template":
        raise ValueError("$.kind must be exactly 'mcp_workflow_template'")
    _text(manifest["description"], "$.description")
    _validate_template(manifest["template"])
    _validate_package(manifest["package"])
    return manifest


def _validate_tool_allowlist(value: Any) -> list[Any]:
    tools = _array(value, "$.trust.tools")
    seen: set[str] = set()
    for index, tool in enumerate(tools):
        _identifier(tool, f"$.trust.tools[{index}]")
        if tool in seen:
            raise ValueError(f"$.trust.tools[{index}] duplicates an allowlisted tool")
        seen.add(tool)
    return tools


def _validate_egress(value: Any) -> list[Any]:
    entries = _array(value, "$.trust.egress_allowlist")
    seen: set[str] = set()
    for index, entry in enumerate(entries):
        path = f"$.trust.egress_allowlist[{index}]"
        text = _text(entry, path)
        if not _EGRESS_HOST.fullmatch(text):
            raise ValueError(f"{path} must be a lowercase DNS name with an optional port")
        host, separator, port = text.partition(":")
        if len(host) > 253 or (separator and not 0 < int(port) < 65536):
            raise ValueError(f"{path} has an out-of-range host name or port")
        if text in seen:
            raise ValueError(f"{path} duplicates an egress entry")
        seen.add(text)
    return entries


def _validate_trust(value: Any) -> dict[str, Any]:
    trust = _closed_object(value, _TRUST_KEYS, frozenset(), "$.trust")
    server_id = _not_url(trust["server_id"], "$.trust.server_id")
    _identifier(server_id, "$.trust.server_id")
    if trust["sandbox_profile"] != "mcp-trusted":
        raise ValueError("$.trust.sandbox_profile must be 'mcp-trusted'")
    _validate_tool_allowlist(trust["tools"])
    _validate_egress(trust["egress_allowlist"])
    if trust["mounts"] != []:
        raise ValueError("$.trust.mounts must be an empty array in schema version 1")
    if trust["credentials"] != "none":
        raise ValueError("$.trust.credentials must be 'none'")
    return trust


def _is_json_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return not isinstance(value, float) or math.isfinite(value)


def _schema_number(value: Any, path: str) -> int | float:
    if not _is_json_number(value):
        raise ValueError(f"{path} must be a finite JSON number")
    return cast(int | float, value)


def _schema_count(value: Any, path: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{path} must be a non-negative integer")
    return value


def _validate_schema_type(schema: dict[str, Any], path: str, *, root: bool) -> str | None:
    if "type" not in schema:
        return None
    schema_type = schema["type"]
    if not isinstance(schema_type, str):
        raise ValueError(f"{path}.type must be a string")
    if schema_type not in _SCHEMA_TYPES:
        raise ValueError(f"{path}.type is not supported by schema version 1")
    if root and schema_type != "object":
        raise ValueError(f"{path}.type must be 'object'")
    if (root or schema_type == "object") and schema.get("additionalProperties") is not False:
        raise ValueError(f"{path}.additionalProperties must be false")
    return schema_type


def _validate_numeric_bounds(schema: dict[str, Any], path: str) -> None:
    minimum = schema.get("minimum")
    maximum = schema.get("maximum")
    if "minimum" in schema:
        minimum = _schema_number(minimum, f"{path}.minimum")
    if "maximum" in schema:
        maximum = _schema_number(maximum, f"{path}.maximum")
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValueError(f"{path}.minimum must not exceed maximum")


def _validate_array_bounds(schema: dict[str, Any], path: str) -> None:
    minimum = schema.get("minItems")
    maximum = schema.get("maxItems")
    if "minItems" in schema:
        minimum = _schema_count(minimum, f"{path}.minItems")
    if "maxItems" in schema:
        maximum = _schema_count(maximum, f"{path}.maxItems")
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValueError(f"{path}.minItems must not exceed maxItems")


def _validate_schema_children(schema: dict[str, Any], path: str) -> None:
    if "properties" in schema:
        properties = _object(schema["properties"], f"{path}.properties")
        for name, child in properties.items():
            _validate_schema(child, f"{path}.properties.{name}")
    if "required" in schema:
        required = _array(schema["required"], f"{path}.required")
        if not all(isinstance(name, str) and name for name in required):
            raise ValueError(f"{path}.required must contain only non-empty strings")
    if "items" in schema:
        _validate_schema(schema["items"], f"{path}.items")


def _json_equal(left: Any, right: Any) -> bool:
    if _is_json_number(left) and _is_json_number(right):
        return bool(left == right)
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return _json_array_equal(left, right)
    if isinstance(left, dict):
        return _json_object_equal(left, right)
    return bool(left == right)


def _json_array_equal(left: list[Any], right: list[Any]) -> bool:
    return len(left) == len(right) and all(_json_equal(a, b) for a, b in zip(left, right))


def _json_object_equal(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return left.keys() == right.keys() and all(_json_equal(left[key], right[key]) for key in left)


def _json_value_has_type(value: Any, schema_type: str) -> bool:
    if schema_type == "string":
        return isinstance(value, str)
    if schema_type == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if schema_type == "number":
        return _is_json_number(value)
    if schema_type == "boolean":
        return isinstance(value, bool)
    if schema_type == "array":
        return isinstance(value, list)
    return isinstance(value, dict)


def _validate_object_default(value: dict[str, Any], schema: dict[str, Any], path: str) -> None:
    properties = schema.get("properties", {})
    missing = [name for name in schema.get("required", []) if name not in value]
    if missing:
        raise ValueError(f"{path} is missing required propertie(s): {', '.join(missing)}")
    if schema.get("additionalProperties") is False:
        unknown = sorted(set(value) - set(properties))
        if unknown:
            raise ValueError(f"{path} has additional propertie(s): {', '.join(unknown)}")
    for name, item in value.items():
        if name in properties:
            _validate_default(item, properties[name], f"{path}.{name}")


def _validate_default_bounds(value: Any, schema: dict[str, Any], path: str) -> None:
    _validate_numeric_default_bounds(value, schema, path)
    _validate_array_default_bounds(value, schema, path)


def _validate_numeric_default_bounds(value: Any, schema: dict[str, Any], path: str) -> None:
    if _is_json_number(value):
        if "minimum" in schema and value < schema["minimum"]:
            raise ValueError(f"{path} is below minimum")
        if "maximum" in schema and value > schema["maximum"]:
            raise ValueError(f"{path} is above maximum")


def _validate_array_default_bounds(value: Any, schema: dict[str, Any], path: str) -> None:
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            raise ValueError(f"{path} has fewer than minItems items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            raise ValueError(f"{path} has more than maxItems items")


def _validate_default_enum(value: Any, schema: dict[str, Any], path: str) -> None:
    if "enum" in schema and not any(_json_equal(value, item) for item in schema["enum"]):
        raise ValueError(f"{path} is not one of the declared enum values")


def _validate_default_items(value: Any, schema: dict[str, Any], path: str) -> None:
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            _validate_default(item, schema["items"], f"{path}[{index}]")


def _validate_default(value: Any, schema: dict[str, Any], path: str) -> None:
    schema_type = schema.get("type")
    if schema_type is not None and not _json_value_has_type(value, schema_type):
        raise ValueError(f"{path} does not match declared type {schema_type!r}")
    _validate_default_enum(value, schema, path)
    _validate_default_bounds(value, schema, path)
    _validate_default_items(value, schema, path)
    if isinstance(value, dict):
        _validate_object_default(value, schema, path)


def _validate_schema_root(schema: dict[str, Any], path: str) -> None:
    missing = sorted(_SCHEMA_ROOT_KEYS - set(schema))
    if missing:
        raise ValueError(f"{path} is missing required member(s): {', '.join(missing)}")


def _validate_schema_members(schema: dict[str, Any], path: str, *, root: bool) -> None:
    unknown = sorted(set(schema) - _SCHEMA_KEYS)
    if unknown:
        raise ValueError(f"{path} has unknown member(s): {', '.join(unknown)}")
    if root:
        _validate_schema_root(schema, path)
    _validate_schema_type(schema, path, root=root)
    if "description" in schema and not isinstance(schema["description"], str):
        raise ValueError(f"{path}.description must be a string")
    if "additionalProperties" in schema and schema["additionalProperties"] is not False:
        raise ValueError(f"{path}.additionalProperties must be false")


def _validate_schema(value: Any, path: str, *, root: bool = False) -> dict[str, Any]:
    schema = _object(value, path)
    _validate_schema_members(schema, path, root=root)
    _validate_numeric_bounds(schema, path)
    _validate_array_bounds(schema, path)
    _validate_schema_children(schema, path)
    if "enum" in schema:
        _array(schema["enum"], f"{path}.enum")
    if "default" in schema:
        _validate_default(schema["default"], schema, f"{path}.default")
    return schema


def _validate_parameters(value: Any) -> dict[str, Any]:
    try:
        schema = _validate_schema(value, "$.parameters", root=True)
        for name in schema["required"]:
            if name in schema["properties"] and "default" in schema["properties"][name]:
                raise ValueError(
                    f"$.parameters.properties.{name} is required and cannot have a default"
                )
        return schema
    except RecursionError:
        raise ValueError("parameter schema is too deeply nested") from None


def _validate_tools(value: Any) -> dict[str, Any]:
    try:
        tools = _object(value, "$.tools")
        for name, item in tools.items():
            path = f"$.tools.{name}"
            if not isinstance(name, str) or not _IDENTIFIER.fullmatch(name):
                raise ValueError(f"{path} must be a non-empty ASCII identifier")
            declaration = _closed_object(item, _TOOL_KEYS, frozenset(), path)
            _validate_schema(declaration["input_schema"], f"{path}.input_schema", root=True)
            _validate_schema(declaration["output_schema"], f"{path}.output_schema", root=True)
        return tools
    except RecursionError:
        raise ValueError("tool schema is too deeply nested") from None


def _validate_input_bound(value: Any, path: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{path} must be a non-negative integer")
    return value


def _validate_input(value: Any, index: int) -> dict[str, Any]:
    path = f"$.inputs[{index}]"
    declaration = _closed_object(value, _INPUT_REQUIRED_KEYS, _INPUT_OPTIONAL_KEYS, path)
    _identifier(declaration["name"], f"{path}.name")
    if declaration["type"] != "file_list":
        raise ValueError(f"{path}.type must be exactly 'file_list'")
    if not isinstance(declaration["required"], bool):
        raise ValueError(f"{path}.required must be a boolean")
    if "media_type" in declaration:
        _text(declaration["media_type"], f"{path}.media_type")
    minimum = declaration.get("min_items")
    maximum = declaration.get("max_items")
    if "min_items" in declaration:
        _validate_input_bound(minimum, f"{path}.min_items")
    if "max_items" in declaration:
        _validate_input_bound(maximum, f"{path}.max_items")
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValueError(f"{path}.min_items must not exceed max_items")
    return declaration


def _validate_inputs(value: Any) -> list[Any]:
    inputs = _array(value, "$.inputs")
    for index, declaration in enumerate(inputs):
        _validate_input(declaration, index)
    return inputs


# Descriptive alias for callers that handle only the file-input section.
_validate_file_inputs = _validate_inputs


def _reject_executable_members(value: Any) -> None:
    """Reject package-manager and executable members at every JSON depth."""
    pending = [("$", value)]
    while pending:
        path, item = pending.pop()
        if isinstance(item, dict):
            for key, child in item.items():
                child_path = f"{path}.{key}"
                if key.casefold() in _EXECUTABLE_MEMBERS:
                    raise ValueError(f"{child_path} is executable or package-manager content")
                pending.append((child_path, child))
        elif isinstance(item, list):
            for index, child in enumerate(item):
                pending.append((f"{path}[{index}]", child))


def _validate_reference(value: dict[str, Any], path: str) -> bool:
    """Validate a reference object, returning false for an ordinary literal."""
    if "$step" in value:
        _closed_object(value, frozenset({"$step", "output"}), frozenset(), path)
        _identifier(value["$step"], f"{path}.$step")
        _identifier(value["output"], f"{path}.output")
    elif "$param" in value or "$input" in value:
        if len(value) != 1:
            raise ValueError(f"{path} must be a closed one-key $param/$input reference")
        marker = next(iter(value))
        validator = _text if marker == "$param" else _identifier
        validator(value[marker], f"{path}.{marker}")
    else:
        return False
    return True


def _validate_arguments(value: Any, path: str) -> dict[str, Any]:
    arguments = _object(value, path)
    pending: list[tuple[str, Any]] = [(path, arguments)]
    while pending:
        item_path, item = pending.pop()
        if isinstance(item, dict):
            if _validate_reference(item, item_path):
                continue
            for key, child in item.items():
                pending.append((f"{item_path}.{key}", child))
        elif isinstance(item, list):
            for index, child in enumerate(item):
                pending.append((f"{item_path}[{index}]", child))
    return arguments


def _validate_step_outputs(value: Any, path: str) -> list[Any]:
    outputs = _array(value, path)
    for index, item in enumerate(outputs):
        item_path = f"{path}[{index}]"
        output = _closed_object(item, _STEP_OUTPUT_KEYS, frozenset(), item_path)
        _identifier(output["name"], f"{item_path}.name")
        output_type = _text(output["type"], f"{item_path}.type")
        if output_type not in _OUTPUT_TYPES:
            raise ValueError(f"{item_path}.type is not supported by schema version 1")
        pointer = output["path"]
        if not isinstance(pointer, str) or not _JSON_POINTER.fullmatch(pointer):
            raise ValueError(f"{item_path}.path must be a JSON Pointer")
    return outputs


def _validate_steps(value: Any) -> list[Any]:
    steps = _array(value, "$.steps")
    for index, item in enumerate(steps):
        path = f"$.steps[{index}]"
        step = _closed_object(item, _STEP_KEYS, frozenset(), path)
        _identifier(step["id"], f"{path}.id")
        _text(step["description"], f"{path}.description")
        _identifier(step["tool"], f"{path}.tool")
        dependencies = _array(step["depends_on"], f"{path}.depends_on")
        for dependency_index, dependency in enumerate(dependencies):
            _identifier(dependency, f"{path}.depends_on[{dependency_index}]")
        _validate_arguments(step["arguments"], f"{path}.arguments")
        _validate_step_outputs(step["outputs"], f"{path}.outputs")
    return steps


def _validate_outputs(value: Any) -> list[Any]:
    outputs = _array(value, "$.outputs")
    for index, item in enumerate(outputs):
        path = f"$.outputs[{index}]"
        output = _closed_object(item, _OUTPUT_KEYS, frozenset(), path)
        _identifier(output["name"], f"{path}.name")
        if output["type"] != "file":
            raise ValueError(f"{path}.type must be exactly 'file'")
        _identifier(output["from_step"], f"{path}.from_step")
        _identifier(output["from_output"], f"{path}.from_output")
        if not isinstance(output["required"], bool):
            raise ValueError(f"{path}.required must be a boolean")
    return outputs


def _validate_manifest(manifest: Any) -> dict[str, Any]:
    """Compose the envelope validators without resolving graph references."""
    complete = _closed_object(manifest, _MANIFEST_KEYS, frozenset(), "$")
    identity = _validate_identity(complete)
    _validate_parameters(identity["parameters"])
    _validate_inputs(identity["inputs"])
    _validate_tools(identity["tools"])
    _validate_steps(identity["steps"])
    _validate_outputs(identity["outputs"])
    _validate_trust(identity["trust"])
    return identity


def parse_manifest(text: str | bytes) -> dict[str, Any]:
    """Parse one supplied JSON manifest, raising ValueError on every rejection.

    The result is unmodified JSON data.  No package, registry, network,
    filesystem, subprocess, or native workflow operation is performed.
    """
    try:
        manifest = _strict_json_loads(text)
        _reject_executable_members(manifest)
        return _validate_manifest(manifest)
    except RecursionError:
        raise ValueError("manifest is too deeply nested") from None


@dataclass(frozen=True)
class MCPWorkflowReference:
    """A reference resolved only against declarations in the manifest."""

    path: str
    kind: str
    name: str
    declaration: Mapping[str, Any]
    step_id: str | None = None
    output: str | None = None


@dataclass(frozen=True)
class MCPWorkflowStep:
    """The immutable DAG identity of one declared MCP call."""

    id: str
    description: str
    tool: str
    server_id: str
    depends_on: tuple[str, ...]
    arguments: Mapping[str, Any]
    outputs: tuple[Mapping[str, Any], ...]
    references: tuple[MCPWorkflowReference, ...]


@dataclass(frozen=True)
class MCPWorkflowGraph:
    """An immutable graph projected from a validated manifest."""

    server_id: str
    steps: tuple[MCPWorkflowStep, ...]
    edges: tuple[tuple[str, str], ...]
    topological_order: tuple[str, ...]
    parameters: Mapping[str, Any]
    inputs: tuple[Mapping[str, Any], ...]
    outputs: tuple[Mapping[str, Any], ...]


def _freeze_graph_value(value: Any) -> Any:
    """Detach retained JSON data and recursively make it immutable."""
    if isinstance(value, dict):
        return MappingProxyType({key: _freeze_graph_value(child) for key, child in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze_graph_value(child) for child in value)
    return value


def _graph_declarations(
    manifest: dict[str, Any],
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    parameters = manifest["parameters"]["properties"]
    reserved_parameters = sorted(set(parameters) & _RESERVED_REFERENCE_NAMES)
    if reserved_parameters:
        raise ValueError(f"reserved workflow parameter: {reserved_parameters[0]}")
    inputs: dict[str, dict[str, Any]] = {}
    for declaration in manifest["inputs"]:
        name = declaration["name"]
        if name in inputs:
            raise ValueError(f"duplicate workflow input: {name}")
        if name in _RESERVED_REFERENCE_NAMES:
            raise ValueError(f"reserved workflow input: {name}")
        inputs[name] = declaration
    return parameters, inputs


def _graph_outputs(
    steps: dict[str, dict[str, Any]],
) -> dict[tuple[str, str], dict[str, Any]]:
    outputs: dict[tuple[str, str], dict[str, Any]] = {}
    for step_id, step in steps.items():
        for declaration in step["outputs"]:
            key = (step_id, declaration["name"])
            if key in outputs:
                raise ValueError(f"duplicate output {declaration['name']} on step {step_id}")
            outputs[key] = declaration
    return outputs


def _resolve_graph_reference(
    reference: dict[str, Any],
    path: str,
    parameters: dict[str, dict[str, Any]],
    inputs: dict[str, dict[str, Any]],
    outputs: dict[tuple[str, str], dict[str, Any]],
    steps: dict[str, dict[str, Any]],
) -> MCPWorkflowReference:
    if "$step" in reference:
        step_id = reference["$step"]
        output = reference["output"]
        if step_id not in steps:
            raise ValueError(f"{path} references undeclared step: {step_id}")
        declaration = outputs.get((step_id, output))
        if declaration is None:
            raise ValueError(f"{path} references undeclared step output: {step_id}.{output}")
        return MCPWorkflowReference(
            path, "step", step_id, _freeze_graph_value(declaration), step_id, output
        )
    kind = "param" if "$param" in reference else "input"
    name = reference[f"${kind}"]
    if name in _RESERVED_REFERENCE_NAMES:
        raise ValueError(f"{path} references reserved native name: {name}")
    declarations = parameters if kind == "param" else inputs
    declaration = declarations.get(name)
    if declaration is None:
        label = "parameter" if kind == "param" else "input"
        raise ValueError(f"{path} references undeclared {label}: {name}")
    return MCPWorkflowReference(path, kind, name, _freeze_graph_value(declaration))


def _resolve_graph_arguments(
    step_id: str,
    arguments: dict[str, Any],
    parameters: dict[str, dict[str, Any]],
    inputs: dict[str, dict[str, Any]],
    outputs: dict[tuple[str, str], dict[str, Any]],
    steps: dict[str, dict[str, Any]],
) -> tuple[MCPWorkflowReference, ...]:
    references: list[MCPWorkflowReference] = []
    pending: list[tuple[str, Any]] = [(f"$.steps.{step_id}.arguments", arguments)]
    while pending:
        path, value = pending.pop()
        if isinstance(value, dict):
            if any(marker in value for marker in ("$step", "$param", "$input")):
                references.append(
                    _resolve_graph_reference(value, path, parameters, inputs, outputs, steps)
                )
            else:
                pending.extend((f"{path}.{key}", child) for key, child in value.items())
        elif isinstance(value, list):
            pending.extend((f"{path}[{index}]", child) for index, child in enumerate(value))
    return tuple(sorted(references, key=lambda reference: reference.path))


def _validate_graph_references(
    manifest: dict[str, Any], steps: dict[str, dict[str, Any]]
) -> dict[str, tuple[MCPWorkflowReference, ...]]:
    parameters, inputs = _graph_declarations(manifest)
    outputs = _graph_outputs(steps)
    resolved: dict[str, tuple[MCPWorkflowReference, ...]] = {}
    for step_id, step in steps.items():
        references = _resolve_graph_arguments(
            step_id, step["arguments"], parameters, inputs, outputs, steps
        )
        dependencies = set(step["depends_on"])
        for reference in references:
            if reference.kind == "step" and reference.step_id not in dependencies:
                raise ValueError(
                    f"step {step_id} references {reference.step_id} without explicit depends_on"
                )
        resolved[step_id] = references
    return resolved


def _validate_graph_final_outputs(
    manifest: dict[str, Any],
    steps: dict[str, dict[str, Any]],
    outputs: dict[tuple[str, str], dict[str, Any]],
) -> None:
    for output in manifest["outputs"]:
        step_id = output["from_step"]
        if step_id not in steps:
            raise ValueError(f"final output {output['name']} references undeclared step: {step_id}")
        if (step_id, output["from_output"]) not in outputs:
            raise ValueError(f"final output {output['name']} references undeclared step output")


def _index_graph_steps(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    indexed: dict[str, dict[str, Any]] = {}
    server_id = manifest["trust"]["server_id"]
    for step in manifest["steps"]:
        step_id = step["id"]
        if step_id in _RESERVED_REFERENCE_NAMES:
            raise ValueError(f"step id uses reserved native name: {step_id}")
        if step_id in indexed:
            raise ValueError(f"duplicate step id: {step_id}")
        if "server_id" in step and step["server_id"] != server_id:
            raise ValueError(f"step {step_id} uses a different server_id")
        indexed[step_id] = step
    return indexed


def _validate_graph_tools(manifest: dict[str, Any], steps: dict[str, dict[str, Any]]) -> None:
    declared = set(manifest["tools"])
    trusted = set(manifest["trust"]["tools"])
    if declared != trusted:
        raise ValueError("$.tools must exactly match $.trust.tools")
    for step_id in sorted(steps):
        tool = steps[step_id]["tool"]
        if tool not in trusted:
            raise ValueError(f"step {step_id} references unknown or untrusted tool: {tool}")


def _validate_graph_dependencies(steps: dict[str, dict[str, Any]]) -> None:
    for step_id, step in steps.items():
        dependencies = step["depends_on"]
        if len(set(dependencies)) != len(dependencies):
            raise ValueError(f"step {step_id} has duplicate dependencies")
        for dependency in dependencies:
            if dependency == step_id:
                raise ValueError(f"step {step_id} cannot depend on itself")
            if dependency not in steps:
                raise ValueError(f"step {step_id} depends on unknown step: {dependency}")


def _graph_adjacency(
    steps: dict[str, dict[str, Any]],
) -> tuple[dict[str, list[str]], dict[str, int]]:
    dependents: dict[str, list[str]] = {step_id: [] for step_id in steps}
    indegree = {step_id: len(step["depends_on"]) for step_id, step in steps.items()}
    for step_id, step in steps.items():
        for dependency in step["depends_on"]:
            dependents[dependency].append(step_id)
    return dependents, indegree


def _stable_topological_order(steps: dict[str, dict[str, Any]]) -> tuple[str, ...]:
    dependents, indegree = _graph_adjacency(steps)
    ready = [step_id for step_id, degree in indegree.items() if degree == 0]
    heapq.heapify(ready)
    ordered: list[str] = []
    while ready:
        step_id = heapq.heappop(ready)
        ordered.append(step_id)
        for child in dependents[step_id]:
            indegree[child] -= 1
            if indegree[child] == 0:
                heapq.heappush(ready, child)
    if len(ordered) != len(steps):
        raise ValueError("workflow template steps contain a dependency cycle")
    return tuple(ordered)


def build_graph(manifest: str | bytes | dict[str, Any]) -> MCPWorkflowGraph:
    """Resolve declared references without inferring edges or performing I/O."""
    parsed = parse_manifest(manifest) if isinstance(manifest, (str, bytes)) else manifest
    steps = _index_graph_steps(parsed)
    _validate_graph_tools(parsed, steps)
    _validate_graph_dependencies(steps)
    references = _validate_graph_references(parsed, steps)
    _validate_graph_final_outputs(parsed, steps, _graph_outputs(steps))
    order = _stable_topological_order(steps)
    server_id = parsed["trust"]["server_id"]
    graph_steps = tuple(
        MCPWorkflowStep(
            id=step_id,
            description=steps[step_id]["description"],
            tool=steps[step_id]["tool"],
            server_id=server_id,
            depends_on=tuple(sorted(steps[step_id]["depends_on"])),
            arguments=_freeze_graph_value(steps[step_id]["arguments"]),
            outputs=tuple(_freeze_graph_value(output) for output in steps[step_id]["outputs"]),
            references=references[step_id],
        )
        for step_id in sorted(steps)
    )
    edges = tuple(
        sorted((dependency, step.id) for step in graph_steps for dependency in step.depends_on)
    )
    return MCPWorkflowGraph(
        server_id=server_id,
        steps=graph_steps,
        edges=edges,
        topological_order=order,
        parameters=_freeze_graph_value(parsed["parameters"]["properties"]),
        inputs=tuple(_freeze_graph_value(declaration) for declaration in parsed["inputs"]),
        outputs=tuple(_freeze_graph_value(output) for output in parsed["outputs"]),
    )
