"""Focused tests for the pure ADR-136 MCP template DAG builder."""

from __future__ import annotations

import builtins
import copy
import json
import socket
import subprocess
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from r4.mcp_workflow_templates import build_graph, parse_manifest


def _schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {},
        "required": [],
        "additionalProperties": False,
    }


def _manifest() -> dict[str, Any]:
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
        "parameters": _schema(),
        "inputs": [],
        "tools": {
            "documents.extract": {"input_schema": _schema(), "output_schema": _schema()},
            "documents.summarise": {"input_schema": _schema(), "output_schema": _schema()},
        },
        "steps": [
            {
                "id": "extract",
                "description": "Extract text.",
                "tool": "documents.extract",
                "depends_on": [],
                "arguments": {"path": "literal-input"},
                "outputs": [{"name": "text", "type": "string", "path": "/text"}],
            },
            {
                "id": "summarise",
                "description": "Summarise text.",
                "tool": "documents.summarise",
                "depends_on": ["extract"],
                "arguments": {"text": {"$step": "extract", "output": "text"}},
                "outputs": [],
            },
        ],
        "outputs": [],
        "trust": {
            "server_id": "example-mcp",
            "sandbox_profile": "mcp-trusted",
            "tools": ["documents.extract", "documents.summarise"],
            "egress_allowlist": [],
            "mounts": [],
            "credentials": "none",
        },
    }


def _parsed() -> dict[str, Any]:
    return parse_manifest(json.dumps(_manifest(), separators=(",", ":")))


def test_valid_two_step_manifest_builds_immutable_deterministic_graph() -> None:
    parsed = _parsed()
    graph = build_graph(parsed)

    assert tuple(step.id for step in graph.steps) == ("extract", "summarise")
    assert graph.edges == (("extract", "summarise"),)
    assert graph.topological_order == ("extract", "summarise")
    assert graph.steps[1].depends_on == ("extract",)
    assert build_graph(json.dumps(_manifest())) == graph
    with pytest.raises(FrozenInstanceError):
        setattr(graph, "steps", ())
    with pytest.raises(FrozenInstanceError):
        setattr(graph.steps[0], "id", "changed")

    parsed["steps"][0]["id"] = "changed"
    assert graph.steps[0].id == "extract"


def test_graph_recursively_freezes_retained_manifest_data() -> None:
    manifest = _manifest()
    manifest["parameters"]["properties"]["language"] = {"type": "string"}
    manifest["inputs"] = [{"name": "source_files", "type": "file_list", "required": True}]
    manifest["steps"][0]["arguments"] = {
        "path": "literal-input",
        "language": {"$param": "language"},
        "nested": [{"value": "original"}],
    }
    manifest["steps"][0]["outputs"].append({"name": "text_file", "type": "file", "path": "/text"})
    manifest["outputs"] = [
        {
            "name": "text",
            "type": "file",
            "from_step": "extract",
            "from_output": "text_file",
            "required": True,
        }
    ]
    graph = build_graph(manifest)

    manifest["steps"][0]["arguments"]["path"] = "caller changed"
    manifest["steps"][0]["arguments"]["nested"].append({"value": "caller added"})
    manifest["steps"][0]["outputs"][0]["type"] = "file"
    manifest["parameters"]["properties"]["language"]["type"] = "integer"
    manifest["inputs"][0]["name"] = "caller_changed"
    manifest["outputs"][0]["from_output"] = "caller_changed"

    retained = (
        graph.steps[0].arguments["path"],
        len(graph.steps[0].arguments["nested"]),
        graph.steps[0].outputs[0]["type"],
        graph.steps[0].references[0].declaration["type"],
        graph.parameters["language"]["type"],
        graph.inputs[0]["name"],
        graph.outputs[0]["from_output"],
    )
    assert retained == (
        "literal-input",
        1,
        "string",
        "string",
        "string",
        "source_files",
        "text_file",
    )
    with pytest.raises(TypeError):
        graph.steps[0].arguments["path"] = "graph changed"
    with pytest.raises(TypeError):
        graph.parameters["language"]["type"] = "integer"
    with pytest.raises(TypeError):
        graph.steps[0].references[0].declaration["type"] = "integer"
    with pytest.raises(AttributeError):
        graph.steps[0].arguments["nested"].append({"value": "graph added"})
    with pytest.raises(TypeError):
        graph.steps[0].arguments["nested"][0]["value"] = "graph changed"


def test_array_order_and_data_references_create_no_edges() -> None:
    manifest = _manifest()
    manifest["steps"].reverse()
    manifest["steps"][0]["depends_on"] = []
    manifest["steps"][0]["arguments"]["text"] = "literal text"

    graph = build_graph(parse_manifest(json.dumps(manifest)))

    assert graph.edges == ()
    assert tuple(step.id for step in graph.steps) == ("extract", "summarise")
    assert graph.topological_order == ("extract", "summarise")


def test_resolves_declared_references_and_dependencies() -> None:
    manifest = _manifest()
    manifest["parameters"]["properties"]["language"] = {"type": "string"}
    manifest["inputs"] = [{"name": "source_files", "type": "file_list", "required": True}]
    manifest["steps"][0]["arguments"] = {
        "files": {"$input": "source_files"},
        "language": {"$param": "language"},
    }

    graph = build_graph(manifest)

    extract, summarise = graph.steps
    assert [(item.kind, item.name, item.declaration["type"]) for item in extract.references] == [
        ("input", "source_files", "file_list"),
        ("param", "language", "string"),
    ]
    step_reference = summarise.references[0]
    assert (
        step_reference.kind,
        step_reference.step_id,
        step_reference.output,
        step_reference.declaration["type"],
    ) == ("step", "extract", "text", "string")
    assert graph.edges == (("extract", "summarise"),)


def test_resolves_nested_references_without_type_checking() -> None:
    manifest = _manifest()
    manifest["parameters"]["properties"]["language"] = {"type": "string"}
    manifest["inputs"] = [{"name": "source_files", "type": "file_list", "required": True}]
    manifest["steps"][0]["arguments"] = {
        "nested": [
            {"value": {"$input": "source_files"}},
            {"value": {"$param": "language"}},
        ]
    }

    graph = build_graph(manifest)

    assert [item.path for item in graph.steps[0].references] == [
        "$.steps.extract.arguments.nested[0].value",
        "$.steps.extract.arguments.nested[1].value",
    ]


@pytest.mark.parametrize("name", ["project_id", "mcp_tools"])
def test_rejects_reserved_declarations_and_references(name: str) -> None:
    parameter = _manifest()
    parameter["parameters"]["properties"][name] = {"type": "string"}
    with pytest.raises(ValueError, match="reserved workflow parameter"):
        build_graph(parameter)

    file_input = _manifest()
    file_input["inputs"] = [{"name": name, "type": "file_list", "required": True}]
    with pytest.raises(ValueError, match="reserved workflow input"):
        build_graph(file_input)

    reference = _manifest()
    reference["steps"][0]["arguments"]["path"] = {"$param": name}
    with pytest.raises(ValueError, match="reserved native name"):
        build_graph(reference)


@pytest.mark.parametrize("name", ["project_id", "mcp_tools"])
def test_rejects_reserved_step_reference_targets(name: str) -> None:
    manifest = _parsed()
    manifest["steps"][0]["id"] = name
    manifest["steps"][1]["depends_on"] = [name]
    manifest["steps"][1]["arguments"]["text"]["$step"] = name

    with pytest.raises(ValueError, match="reserved native name"):
        build_graph(manifest)


def _reference_rejections() -> list[tuple[dict[str, Any], str]]:
    cases: list[tuple[dict[str, Any], str]] = []
    for kind in ("param", "input"):
        for name, match in (("missing", f"undeclared {kind}"), ("project_id", "reserved")):
            manifest = _parsed()
            manifest["steps"][0]["arguments"] = {"value": {f"${kind}": name}}
            cases.append((manifest, match))
        manifest = _parsed()
        manifest["steps"][0]["arguments"] = {"value": {f"${kind}": "mcp_tools"}}
        cases.append((manifest, "reserved native name"))
    missing_step = _parsed()
    missing_step["steps"][1]["arguments"]["text"]["$step"] = "missing"
    cases.append((missing_step, "undeclared step"))
    missing_output = _parsed()
    missing_output["steps"][1]["arguments"]["text"]["output"] = "missing"
    cases.append((missing_output, "undeclared step output"))
    duplicate_input = _parsed()
    duplicate_input["inputs"] = [
        {"name": "source_files", "type": "file_list", "required": True},
        {"name": "source_files", "type": "file_list", "required": False},
    ]
    cases.append((duplicate_input, "duplicate workflow input"))
    return cases


def test_rejects_undeclared_and_reserved_references() -> None:
    for manifest, match in _reference_rejections():
        with pytest.raises(ValueError, match=match):
            build_graph(manifest)


def test_step_references_require_explicit_edges_but_edges_need_no_reference() -> None:
    later = _parsed()
    later["steps"].reverse()
    later["steps"][0]["depends_on"] = []
    with pytest.raises(ValueError, match="without explicit depends_on"):
        build_graph(later)

    no_reference = _parsed()
    no_reference["steps"][1]["arguments"]["text"] = "literal text"
    graph = build_graph(no_reference)
    assert graph.edges == (("extract", "summarise"),)
    assert graph.steps[1].references == ()


def test_topological_order_follows_edges_not_lexical_step_order() -> None:
    manifest = _parsed()
    extract, summarise = manifest["steps"]
    extract["id"] = "z_extract"
    summarise["id"] = "a_summarise"
    summarise["depends_on"] = ["z_extract"]
    summarise["arguments"]["text"]["$step"] = "z_extract"

    graph = build_graph(manifest)

    assert tuple(step.id for step in graph.steps) == ("a_summarise", "z_extract")
    assert graph.topological_order == ("z_extract", "a_summarise")
    assert graph.edges == (("z_extract", "a_summarise"),)


def test_rejects_cycles_and_cross_server_references() -> None:
    cases: list[tuple[str, dict[str, Any], str]] = []
    cycle = _parsed()
    cycle["steps"][0]["depends_on"] = ["summarise"]
    cases.append(("cycle", cycle, "cycle"))
    duplicate = _parsed()
    duplicate["steps"].append(copy.deepcopy(duplicate["steps"][0]))
    cases.append(("duplicate", duplicate, "duplicate step id"))
    unknown = _parsed()
    unknown["steps"][1]["depends_on"] = ["missing"]
    cases.append(("unknown", unknown, "unknown step"))
    self_dependency = _parsed()
    self_dependency["steps"][0]["depends_on"] = ["extract"]
    cases.append(("self", self_dependency, "itself"))
    cross_server = _parsed()
    cross_server["steps"][1]["server_id"] = "another-mcp"
    cases.append(("cross-server", cross_server, "different server_id"))

    for _name, manifest, match in cases:
        with pytest.raises(ValueError, match=match):
            build_graph(manifest)

    with pytest.raises(ValueError, match="unknown member"):
        parse_manifest(json.dumps(cross_server))


def test_rejects_duplicate_dependencies() -> None:
    manifest = _parsed()
    manifest["steps"][1]["depends_on"] = ["extract", "extract"]

    with pytest.raises(ValueError, match="duplicate dependencies"):
        build_graph(manifest)


def test_tool_trust_checks_fail_closed_without_io(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("graph construction attempted I/O")

    monkeypatch.setattr(builtins, "open", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(subprocess, "run", forbidden)
    monkeypatch.setattr(subprocess, "Popen", forbidden)

    unknown = _parsed()
    unknown["steps"][1]["tool"] = "documents.unknown"
    with pytest.raises(ValueError, match="unknown or untrusted tool"):
        build_graph(unknown)

    mismatch = _parsed()
    mismatch["trust"]["tools"] = ["documents.extract"]
    with pytest.raises(ValueError, match="exactly match"):
        build_graph(mismatch)
