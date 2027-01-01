"""Stdlib-only pins for the read-only agent OpenAPI semantic delta helper."""

from __future__ import annotations

import json
import subprocess
import sys
from copy import deepcopy
from pathlib import Path

import pytest

from tools import umrs_agent_manifest_semantic as semantic


def _doc(
    props: dict | None = None, *, description: str = "run", versions: dict | None = None
) -> dict:
    return {
        "openapi": "3.1.0",
        "info": {"title": "t", "x-generated-with": versions or {"fastapi": "0"}},
        "paths": {"/x": {"post": {"operationId": "x_run", "description": description}}},
        "components": {
            "schemas": {
                "Body": {
                    "type": "object",
                    "properties": props if props is not None else {"a": {}},
                    "required": ["a"],
                }
            }
        },
    }


def _property_path(name: str) -> str:
    return "/components/schemas/Body/properties/" + name


def test_identical_documents_have_no_delta():
    assert semantic.semantic_delta(_doc(), _doc()) == []


def test_byte_format_and_key_order_do_not_create_a_delta(tmp_path, capsys):
    committed = _doc()
    fresh = deepcopy(committed)
    fresh["info"] = dict(reversed(list(fresh["info"].items())))
    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    old_path.write_text(json.dumps(committed, indent=2), encoding="utf-8")
    new_path.write_text(json.dumps(fresh, separators=(",", ":")), encoding="utf-8")

    assert semantic.main([str(old_path), str(new_path)]) == 0
    assert json.loads(capsys.readouterr().out) == []


def test_generator_version_marker_is_the_only_ignored_value():
    old = _doc(versions={"fastapi": "0"})
    new = _doc(versions={"fastapi": "1", "pydantic": "1"})
    original = deepcopy(old)
    assert semantic.semantic_delta(old, new) == []
    assert old == original

    new["info"]["title"] = "changed"
    assert semantic.semantic_delta(old, new) == [{"op": "replace", "path": "/info/title"}]


def test_added_and_removed_properties_have_distinct_pointers():
    old = _doc({"a": {}})
    added = _doc({"a": {}, "grant_id": {"type": "string"}})
    assert semantic.semantic_delta(old, added) == [
        {"op": "add", "path": _property_path("grant_id")}
    ]
    assert semantic.semantic_delta(added, old) == [
        {"op": "remove", "path": _property_path("grant_id")}
    ]


def test_operation_description_and_schema_changes_are_retained():
    old = _doc()
    changed = _doc(description="changed")
    assert semantic.semantic_delta(old, changed) == [
        {"op": "replace", "path": "/paths/~1x/post/description"}
    ]

    changed = _doc()
    changed["components"]["schemas"]["Body"]["properties"]["a"]["description"] = "field"
    assert semantic.semantic_delta(old, changed) == [
        {"op": "add", "path": _property_path("a") + "/description"}
    ]


def test_operation_and_other_info_changes_are_not_normalized_away():
    old = _doc()
    changed = _doc()
    changed["paths"]["/x"]["post"]["summary"] = "new summary"
    changed["info"]["description"] = "new info"
    assert semantic.semantic_delta(old, changed) == [
        {"op": "add", "path": "/info/description"},
        {"op": "add", "path": "/paths/~1x/post/summary"},
    ]

    changed = _doc()
    changed["paths"]["/x"]["get"] = changed["paths"]["/x"].pop("post")
    assert semantic.semantic_delta(old, changed) == [
        {"op": "add", "path": "/paths/~1x/get"},
        {"op": "remove", "path": "/paths/~1x/post"},
    ]


def test_lists_are_compared_as_values_and_boolean_is_not_an_integer():
    old = _doc()
    changed = _doc()
    changed["components"]["schemas"]["Body"]["required"] = ["a", "b"]
    assert semantic.semantic_delta(old, changed) == [
        {"op": "replace", "path": "/components/schemas/Body/required"}
    ]

    assert semantic.semantic_delta({"value": True}, {"value": 1}) == [
        {"op": "replace", "path": "/value"}
    ]
    assert semantic.semantic_delta({"value": [True]}, {"value": [1]}) == [
        {"op": "replace", "path": "/value"}
    ]
    assert semantic.semantic_delta({"value": [{"flag": True}]}, {"value": [{"flag": 1}]}) == [
        {"op": "replace", "path": "/value"}
    ]


def test_json_pointer_escapes_property_names_and_output_is_sorted():
    old = _doc()
    new = _doc()
    new["components"]["schemas"]["Body"]["properties"]["a/b~c"] = {}
    new["info"]["title"] = "new"
    assert semantic.semantic_delta(old, new) == [
        {"op": "add", "path": _property_path("a~1b~0c")},
        {"op": "replace", "path": "/info/title"},
    ]


def test_cli_emits_machine_readable_delta_without_writing_inputs(tmp_path, capsys):
    old_path = tmp_path / "committed.json"
    new_path = tmp_path / "fresh.json"
    old_path.write_text(json.dumps(_doc()), encoding="utf-8")
    new_path.write_text(json.dumps(_doc(description="changed")), encoding="utf-8")
    before = (old_path.read_bytes(), new_path.read_bytes())

    assert semantic.main([str(old_path), str(new_path)]) == 1
    output = capsys.readouterr()
    assert json.loads(output.out) == [{"op": "replace", "path": "/paths/~1x/post/description"}]
    assert output.err == ""
    assert (old_path.read_bytes(), new_path.read_bytes()) == before


def test_cli_script_returns_one_for_a_delta(tmp_path):
    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    old_path.write_text(json.dumps(_doc()), encoding="utf-8")
    new_path.write_text(json.dumps(_doc(description="changed")), encoding="utf-8")
    script = Path(semantic.__file__)
    result = subprocess.run(
        [sys.executable, str(script), str(old_path), str(new_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1
    assert json.loads(result.stdout)[0]["path"] == "/paths/~1x/post/description"


def test_cli_ignores_generator_version_and_preserves_input_bytes(tmp_path, capsys):
    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    old_path.write_text(json.dumps(_doc(), separators=(",", ":")), encoding="utf-8")
    new_path.write_text(
        json.dumps(_doc(versions={"fastapi": "1"}), indent=4, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    before = (old_path.read_bytes(), new_path.read_bytes())

    assert semantic.main([str(old_path), str(new_path)]) == 0
    assert json.loads(capsys.readouterr().out) == []
    assert (old_path.read_bytes(), new_path.read_bytes()) == before


@pytest.mark.parametrize(
    "contents",
    [
        "{not json",
        "[]",
        "null",
        '"text"',
        "1",
        '{"value": NaN}',
        '{"value": Infinity}',
        '{"value": -Infinity}',
    ],
)
def test_cli_rejects_malformed_json_and_non_object_roots(tmp_path, capsys, contents):
    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    old_path.write_text(contents, encoding="utf-8")
    new_path.write_text(json.dumps(_doc()), encoding="utf-8")

    assert semantic.main([str(old_path), str(new_path)]) == 2
    output = capsys.readouterr()
    assert output.out == ""
    assert "error:" in output.err
    assert str(old_path) in output.err
    assert "JSON" in output.err


def test_cli_rejects_a_non_object_fresh_root(tmp_path, capsys):
    old_path = tmp_path / "old.json"
    new_path = tmp_path / "new.json"
    old_path.write_text(json.dumps(_doc()), encoding="utf-8")
    new_path.write_text("[]", encoding="utf-8")
    assert semantic.main([str(old_path), str(new_path)]) == 2
    assert "document root must be a JSON object" in capsys.readouterr().err
