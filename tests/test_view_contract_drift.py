"""Drift gate for the console view contract, v1 (UI overhaul plan, lane UX-C3).

``contracts/view/v1/view.schema.json`` is the binding text of the contract.
This file fails when either generated file
(``packages/r4-console-core/src/view/types.gen.ts``,
``r4/src/r4/companion/ui/view_types.py``) is not what
``scripts/view_contract_gen.py`` makes of the schema, and it checks the
fixtures in ``contracts/view/v1/fixtures/`` with the ``jsonschema`` package.
The TypeScript side (``packages/r4-console-core/tests/view/contract-v1.test.ts``)
checks the same fixtures with its own validator and folds them through the
reducer.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from r4.companion.ui import view_types
from scripts import view_contract_gen as gen

REPO_ROOT = Path(__file__).resolve().parents[1]
FIXTURES = gen.DEFAULT_SCHEMA.parent / "fixtures"
SCHEMA_TEXT = gen.DEFAULT_SCHEMA.read_text(encoding="utf-8")
SCHEMA: dict[str, Any] = json.loads(SCHEMA_TEXT)
VALIDATOR = Draft202012Validator(SCHEMA)
VALID_FIXTURES = sorted(path.name for path in FIXTURES.glob("*.ops.jsonl"))
# Fields whose values a deployment names. The contract must not list them.
DEPLOYMENT_NAMED = {
    "Session": ["project", "venue", "model"],
    "TaskExternal": ["jobId", "venue", "partition", "runId"],
    "Artifact": ["ref"],
}


def _lines(name: str) -> list[dict[str, Any]]:
    text = (FIXTURES / name).read_text(encoding="utf-8")
    return [json.loads(raw) for raw in text.splitlines() if raw.strip()]


def test_generated_files_are_in_sync_with_the_schema() -> None:
    rendered = gen.render_all(gen.DEFAULT_SCHEMA, gen.DEFAULT_TS_OUT, gen.DEFAULT_PY_OUT)
    stale = [str(path.relative_to(REPO_ROOT)) for path in gen.drifted(rendered)]
    assert stale == [], "run: python scripts/view_contract_gen.py --write"


@pytest.mark.parametrize("which", ["ts", "py"])
def test_check_fails_when_one_generated_file_was_edited(tmp_path: Path, which: str) -> None:
    outs = {"ts": tmp_path / "types.gen.ts", "py": tmp_path / "view_types.py"}
    args = ["--ts-out", str(outs["ts"]), "--py-out", str(outs["py"])]
    assert gen.main(["--check", *args]) == 1  # nothing written yet
    assert gen.main(["--write", *args]) == 0
    assert gen.main(["--check", *args]) == 0
    with outs[which].open("a", encoding="utf-8") as handle:
        handle.write("\n")
    assert gen.main(["--check", *args]) == 1


def test_check_fails_when_the_schema_changed(tmp_path: Path) -> None:
    schema = tmp_path / "view.schema.json"
    outs = ["--ts-out", str(tmp_path / "types.gen.ts"), "--py-out", str(tmp_path / "view_types.py")]
    schema.write_text(SCHEMA_TEXT, encoding="utf-8")
    assert gen.main(["--write", "--schema", str(schema), *outs]) == 0
    changed = copy.deepcopy(SCHEMA)
    changed["$defs"]["Session"]["properties"]["pinned"] = {"type": "boolean"}
    schema.write_text(json.dumps(changed, indent=2) + "\n", encoding="utf-8")
    assert gen.main(["--check", "--schema", str(schema), *outs]) == 1
    assert gen.main(["--write", "--schema", str(schema), *outs]) == 0
    assert "  pinned?: boolean;" in (tmp_path / "types.gen.ts").read_text(encoding="utf-8")
    assert "    pinned: bool" in (tmp_path / "view_types.py").read_text(encoding="utf-8")


def test_both_generated_files_carry_the_schema_digest() -> None:
    digest = gen.digest_of(SCHEMA_TEXT)
    assert f"// schema sha256: {digest}\n" in gen.DEFAULT_TS_OUT.read_text(encoding="utf-8")
    assert digest == view_types.SCHEMA_SHA256


def test_generated_python_names_the_schema_ops_and_version() -> None:
    defs = SCHEMA["$defs"]
    ops = [ref["$ref"].removeprefix("#/$defs/") for ref in defs["ViewOp"]["oneOf"]]
    assert list(view_types.OP_NAMES) == [defs[name]["properties"]["op"]["const"] for name in ops]
    assert view_types.VIEW_VERSION == SCHEMA["x-view-version"] == 1


def test_generated_python_names_the_schema_lists_and_keys() -> None:
    defs = SCHEMA["$defs"]
    assert list(view_types.BLOCK_KINDS) == defs["BlockKind"]["x-known"]
    assert list(view_types.TASK_STATES) == defs["TaskState"]["enum"]
    assert list(view_types.SESSION_PATCH_KEYS) == list(defs["SessionPatch"]["properties"])
    assert set(view_types.Session.__optional_keys__) == {"liveTok"}
    assert {"id", "kind", "options"} <= set(view_types.AskOpen.__required_keys__)


def test_the_schema_is_a_valid_2020_12_schema_with_six_nouns_and_eleven_ops() -> None:
    Draft202012Validator.check_schema(SCHEMA)
    defs = SCHEMA["$defs"]
    assert {"Session", "Turn", "Block", "Task", "Ask", "Artifact"} <= set(defs)
    assert len(defs["ViewOp"]["oneOf"]) == 11


def test_the_fields_added_at_the_freeze_are_optional() -> None:
    added = {
        "Session": ["liveTok"],
        "Block": ["runAt"],
        "TurnUsage": ["ttftMs", "rounds"],
        "Turn": ["attachments"],
        "Ask": ["openedAt"],
    }
    for noun, fields in added.items():
        schema = SCHEMA["$defs"][noun]
        for field in fields:
            assert field in schema["properties"], f"{noun}.{field}"
            assert field not in schema["required"], f"{noun}.{field} must stay optional"


def test_no_deployment_value_is_in_the_contract() -> None:
    """A self-hosted deployment names its own venues, models, partitions and
    projects: those fields are plain strings, with no list and no pattern."""
    for noun, fields in DEPLOYMENT_NAMED.items():
        for field in fields:
            schema = SCHEMA["$defs"][noun]["properties"][field]
            assert set(schema) <= {"type", "description"}, f"{noun}.{field}: {schema}"
            assert schema["type"] == "string"


@pytest.mark.parametrize("name", VALID_FIXTURES)
def test_every_fixture_op_is_valid(name: str) -> None:
    ops = _lines(name)
    assert ops, name
    errors = [
        f"seq {op.get('seq')} {op.get('op')}: {error.message}"
        for op in ops
        for error in VALIDATOR.iter_errors(op)
    ]
    assert errors == []


def test_the_fixtures_hold_the_recordings_and_the_additions() -> None:
    assert VALID_FIXTURES == [
        "fx-fail.ops.jsonl",
        "fx-quota.ops.jsonl",
        "fx-rich.ops.jsonl",
        "fx-work.ops.jsonl",
        "v1-additions.ops.jsonl",
    ]
    seen = {op["op"] for name in VALID_FIXTURES for op in _lines(name)}
    assert seen == set(view_types.OP_NAMES)


@pytest.mark.parametrize("case", _lines("invalid.jsonl"), ids=lambda case: case["why"][:60])
def test_the_schema_refuses_a_wrong_op(case: dict[str, Any]) -> None:
    assert not VALIDATOR.is_valid(case["op"]), case["why"]


def test_the_generator_refuses_a_schema_it_cannot_render_twice() -> None:
    late = {"A": {"type": "object", "properties": {"b": {"$ref": "#/$defs/B"}}}, "B": {}}
    with pytest.raises(ValueError, match="before they are defined"):
        gen.check_shape(late)
    inline = {"A": {"type": "object", "properties": {"b": {"type": "object", "properties": {}}}}}
    with pytest.raises(ValueError, match="must be named"):
        gen.check_shape(inline)
