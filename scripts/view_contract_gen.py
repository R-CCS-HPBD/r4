#!/usr/bin/env python3
"""TypeScript and Python types for the console view contract (lane UX-C3).

Source: ``contracts/view/v1/view.schema.json``, written by hand. It is the
binding text of the contract (ADR-119): six nouns and the ops that build
them. This script reads it and writes

* ``packages/r4-console-core/src/view/types.gen.ts`` for the three console
  clients, and
* ``r4/src/r4/companion/ui/view_types.py`` for the server emitters.

Both files carry the SHA-256 of the schema file, so a test on either side
sees a schema that changed without a regeneration. Pass ``--py-out`` to write
the Python module somewhere else (a server that cannot import ``r4``).

Stdlib only. The schema uses a small part of JSON Schema 2020-12, and this
script refuses anything outside it:

* every object is a named ``$defs`` entry (no inline objects),
* a ``$ref`` names an entry defined above it (leaf first),
* ``x-const`` names the exported list of an enum's values,
* ``x-known`` lists the known values of an open string (a kind),
* ``x-keys-const`` names the exported list of an object's keys.

Modes:
  --write    regenerate both files
  --check    exit 1 when either file is stale (default; CI)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import textwrap
from collections.abc import Callable
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SCHEMA = REPO_ROOT / "contracts" / "view" / "v1" / "view.schema.json"
DEFAULT_TS_OUT = REPO_ROOT / "packages" / "r4-console-core" / "src" / "view" / "types.gen.ts"
DEFAULT_PY_OUT = REPO_ROOT / "r4" / "src" / "r4" / "companion" / "ui" / "view_types.py"

Schema = dict[str, Any]

_REGENERATE = "python scripts/view_contract_gen.py --write"
_SOURCE = "contracts/view/v1/view.schema.json"
_WIDTH = 96
_SCALAR_TS = {"string": "string", "integer": "number", "number": "number", "boolean": "boolean"}
_SCALAR_PY = {"string": "str", "integer": "int", "number": "float", "boolean": "bool"}


def digest_of(text: str) -> str:
    """The SHA-256 both generated files carry."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _ref_name(schema: Schema) -> str:
    return str(schema["$ref"]).removeprefix("#/$defs/")


def _refs(schema: Any) -> list[str]:
    """Every ``$defs`` name a schema fragment points at."""
    if isinstance(schema, list):
        return [name for item in schema for name in _refs(item)]
    if not isinstance(schema, dict):
        return []
    own = [_ref_name(schema)] if "$ref" in schema else []
    return own + [name for value in schema.values() for name in _refs(value)]


def _inline_objects(schema: Schema) -> list[str]:
    """Property names of an object whose schema is itself an inline object."""
    return [
        key
        for key, sub in schema.get("properties", {}).items()
        if "properties" in sub or "properties" in sub.get("items", {})
    ]


def check_shape(defs: dict[str, Schema]) -> None:
    """Refuse what the two renderers cannot express the same way."""
    seen: set[str] = set()
    for name, schema in defs.items():
        late = [ref for ref in _refs(schema) if ref not in seen]
        if late:
            raise ValueError(f"$defs/{name} points at {late} before they are defined")
        inline = _inline_objects(schema)
        if inline:
            raise ValueError(f"$defs/{name}: {inline} must be named $defs entries")
        seen.add(name)


def _is_enum(schema: Schema) -> bool:
    return "enum" in schema


def _is_open(schema: Schema) -> bool:
    return "x-known" in schema


def _is_union(schema: Schema) -> bool:
    return "oneOf" in schema


def _wrap(text: str, prefix: str) -> list[str]:
    return textwrap.wrap(
        text, _WIDTH - len(prefix), initial_indent=prefix, subsequent_indent=prefix
    )


def _op_names(defs: dict[str, Schema]) -> list[str]:
    return [
        str(defs[_ref_name(branch)]["properties"]["op"]["const"])
        for branch in defs["ViewOp"]["oneOf"]
    ]


# ── TypeScript ──────────────────────────────────────────────────────────────


def _ts_any_of(schema: Schema) -> str:
    return " | ".join(ts_type(option) for option in schema["anyOf"])


def _ts_typed(schema: Schema) -> str:
    kind = schema["type"]
    if kind == "null":
        return "null"
    if kind == "array":
        item = ts_type(schema["items"])
        return f"Array<{item}>" if " " in item else f"{item}[]"
    return _SCALAR_TS[kind]


_TS_BUILDERS: list[tuple[str, Callable[[Schema], str]]] = [
    ("$ref", _ref_name),
    ("const", lambda schema: json.dumps(schema["const"])),
    ("anyOf", _ts_any_of),
    ("type", _ts_typed),
]


def ts_type(schema: Schema) -> str:
    """The TS type expression of one property schema."""
    for keyword, builder in _TS_BUILDERS:
        if keyword in schema:
            return builder(schema)
    raise ValueError(f"no TypeScript type for {schema}")


def _ts_doc(text: str, indent: str = "") -> list[str]:
    safe = text.replace("*/", "*\\/")
    if len(safe) + len(indent) + 7 <= _WIDTH:
        return [f"{indent}/** {safe} */"]
    return [f"{indent}/**", *_wrap(safe, f"{indent} * "), f"{indent} */"]


def _ts_list(name: str, values: list[Any], suffix: str = "") -> list[str]:
    items = [json.dumps(value) for value in values]
    one = f"export const {name} = [{', '.join(items)}] as const{suffix};"
    if len(one) <= _WIDTH:
        return [one]
    return [f"export const {name} = [", *[f"  {item}," for item in items], f"] as const{suffix};"]


def _ts_enum(name: str, schema: Schema) -> list[str]:
    const = schema["x-const"]
    return [
        *_ts_doc(schema["description"]),
        *_ts_list(const, schema["enum"]),
        f"export type {name} = (typeof {const})[number];",
    ]


def _ts_open(name: str, schema: Schema) -> list[str]:
    const = schema["x-const"]
    return [
        *_ts_list(const, schema["x-known"]),
        f"export type Known{name} = (typeof {const})[number];",
        *_ts_doc(schema["description"]),
        f"export type {name} = Known{name} | (string & {{}});",
    ]


def _ts_member(key: str, schema: Schema, required: set[str]) -> list[str]:
    doc = _ts_doc(schema["description"], "  ") if "description" in schema else []
    mark = "" if key in required else "?"
    return [*doc, f"  {key}{mark}: {ts_type(schema)};"]


def _ts_object(name: str, schema: Schema) -> list[str]:
    required = set(schema.get("required", []))
    lines = [*_ts_doc(schema["description"]), f"export interface {name} {{"]
    for key, sub in schema["properties"].items():
        lines += _ts_member(key, sub, required)
    lines.append("}")
    if "x-keys-const" in schema:
        lines += ["", *_ts_list(schema["x-keys-const"], list(schema["properties"]))]
    return lines


def _ts_union(name: str, schema: Schema) -> list[str]:
    branches = [f"  | {_ref_name(branch)}" for branch in schema["oneOf"]]
    branches[-1] += ";"
    return [*_ts_doc(schema["description"]), f"export type {name} =", *branches]


_KINDS: list[tuple[Callable[[Schema], bool], str]] = [
    (_is_enum, "enum"),
    (_is_open, "open"),
    (_is_union, "union"),
]


def _kind_of(schema: Schema) -> str:
    for test, kind in _KINDS:
        if test(schema):
            return kind
    return "object"


_TS_DEFS: dict[str, Callable[[str, Schema], list[str]]] = {
    "enum": _ts_enum,
    "open": _ts_open,
    "union": _ts_union,
    "object": _ts_object,
}


def _ts_header(digest: str) -> list[str]:
    return [
        f"// GENERATED by scripts/view_contract_gen.py from {_SOURCE}.",
        f"// Do not edit. Change the schema, then run: {_REGENERATE}",
        f"// schema sha256: {digest}",
        "//",
        "// The wire types of the console view contract, v1. Times are epoch",
        "// milliseconds. A consumer ignores a field or an op it does not know.",
    ]


def _ts_footer(doc: Schema) -> list[str]:
    names = _op_names(doc["$defs"])
    return [
        f"export const VIEW_VERSION = {json.dumps(doc['x-view-version'])};",
        "",
        'export type OpName = ViewOp["op"];',
        *_ts_list("OP_NAMES", names, " satisfies readonly OpName[]"),
    ]


def render_ts(doc: Schema, digest: str) -> str:
    """The whole generated TS module."""
    check_shape(doc["$defs"])
    blocks = [_ts_header(digest)]
    blocks += [_TS_DEFS[_kind_of(schema)](name, schema) for name, schema in doc["$defs"].items()]
    blocks.append(_ts_footer(doc))
    return "\n\n".join("\n".join(block) for block in blocks) + "\n"


# ── Python ──────────────────────────────────────────────────────────────────


def _py_any_of(schema: Schema) -> str:
    return " | ".join(py_type(option) for option in schema["anyOf"])


def _py_typed(schema: Schema) -> str:
    kind = schema["type"]
    if kind == "null":
        return "None"
    if kind == "array":
        return f"list[{py_type(schema['items'])}]"
    return _SCALAR_PY[kind]


_PY_BUILDERS: list[tuple[str, Callable[[Schema], str]]] = [
    ("$ref", _ref_name),
    ("const", lambda schema: f"Literal[{json.dumps(schema['const'])}]"),
    ("anyOf", _py_any_of),
    ("type", _py_typed),
]


def py_type(schema: Schema) -> str:
    """The Python annotation of one property schema."""
    for keyword, builder in _PY_BUILDERS:
        if keyword in schema:
            return builder(schema)
    raise ValueError(f"no Python type for {schema}")


def _py_items(head: str, values: list[Any], tail: str) -> list[str]:
    """A bracketed list, one item per line (what ``ruff format`` keeps)."""
    return [head, *[f"    {json.dumps(value)}," for value in values], tail]


def _py_enum(name: str, schema: Schema) -> list[str]:
    values = schema["enum"]
    return [
        *_wrap(schema["description"], "# "),
        *_py_items(f"{schema['x-const']}: Final = (", values, ")"),
        *_py_items(f"{name} = Literal[", values, "]"),
    ]


def _py_open(name: str, schema: Schema) -> list[str]:
    return [
        *_wrap(schema["description"], "# "),
        *_py_items(f"{schema['x-const']}: Final = (", schema["x-known"], ")"),
        f"{name} = str",
    ]


def _py_fields(schema: Schema, keys: list[str]) -> list[str]:
    lines: list[str] = []
    for key in keys:
        sub = schema["properties"][key]
        lines += _wrap(sub.get("description", ""), "    # ")
        lines.append(f"    {key}: {py_type(sub)}")
    return lines


def _py_class(head: str, schema: Schema, keys: list[str]) -> list[str]:
    return [head, *_py_fields(schema, keys)]


def _py_object(name: str, schema: Schema) -> list[str]:
    """A TypedDict. Python 3.10 has no ``NotRequired``, so an object with both
    required and optional keys is two classes: ``_<Name>Required`` and
    ``<Name>(…, total=False)``."""
    required = list(schema.get("required", []))
    optional = [key for key in schema["properties"] if key not in required]
    doc = _wrap(schema["description"], "# ")
    if not optional:
        lines = [*doc, *_py_class(f"class {name}(TypedDict):", schema, required)]
    elif not required:
        lines = [*doc, *_py_class(f"class {name}(TypedDict, total=False):", schema, optional)]
    else:
        base = _py_class(f"class _{name}Required(TypedDict):", schema, required)
        head = f"class {name}(_{name}Required, total=False):"
        lines = [*base, "", "", *doc, *_py_class(head, schema, optional)]
    if "x-keys-const" in schema:
        keys = list(schema["properties"])
        lines += ["", "", *_py_items(f"{schema['x-keys-const']}: Final = (", keys, ")")]
    return lines


def _py_union(name: str, schema: Schema) -> list[str]:
    branches = [
        f"    {'| ' if index else ''}{_ref_name(branch)}"
        for index, branch in enumerate(schema["oneOf"])
    ]
    return [*_wrap(schema["description"], "# "), f"{name} = (", *branches, ")"]


_PY_DEFS: dict[str, Callable[[str, Schema], list[str]]] = {
    "enum": _py_enum,
    "open": _py_open,
    "union": _py_union,
    "object": _py_object,
}


def _py_header(digest: str) -> list[str]:
    return [
        f'"""Wire types of the console view contract, v1 (GENERATED from {_SOURCE}).',
        "",
        f"Do not edit. Change the schema, then run: {_REGENERATE}",
        "",
        "One TypedDict per noun and per op, for the emitters of ``view_op`` lines (the",
        "companion bridge, the session event stream). Keys are the wire's own names,",
        "so a dict of these types is the JSON an emitter sends. Times are epoch",
        "milliseconds.",
        '"""',
        "",
        "from __future__ import annotations",
        "",
        "from typing import Final, Literal, TypedDict",
        "",
        f'SCHEMA_SHA256: Final = "{digest}"',
    ]


def _py_footer(doc: Schema) -> list[str]:
    return [
        f"VIEW_VERSION: Final = {json.dumps(doc['x-view-version'])}",
        *_py_items("OP_NAMES: Final = (", _op_names(doc["$defs"]), ")"),
    ]


def render_py(doc: Schema, digest: str) -> str:
    """The whole generated Python module."""
    check_shape(doc["$defs"])
    blocks = [_py_header(digest)]
    blocks += [_PY_DEFS[_kind_of(schema)](name, schema) for name, schema in doc["$defs"].items()]
    blocks.append(_py_footer(doc))
    return "\n\n\n".join("\n".join(block) for block in blocks) + "\n"


# ── CLI ─────────────────────────────────────────────────────────────────────


def render_all(schema_path: Path, ts_out: Path, py_out: Path) -> dict[Path, str]:
    """Each generated file's path → the content the schema gives it."""
    text = schema_path.read_text(encoding="utf-8")
    doc = json.loads(text)
    digest = digest_of(text)
    return {ts_out: render_ts(doc, digest), py_out: render_py(doc, digest)}


def drifted(rendered: dict[Path, str]) -> list[Path]:
    """The generated files that are missing or differ from the schema."""
    return [
        path
        for path, content in rendered.items()
        if not path.exists() or path.read_text(encoding="utf-8") != content
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    parser.add_argument("--schema", type=Path, default=DEFAULT_SCHEMA)
    parser.add_argument("--ts-out", type=Path, default=DEFAULT_TS_OUT)
    parser.add_argument("--py-out", type=Path, default=DEFAULT_PY_OUT)
    args = parser.parse_args(argv)
    rendered = render_all(args.schema, args.ts_out, args.py_out)
    if args.write:
        for path, content in rendered.items():
            path.write_text(content, encoding="utf-8")
            print(f"Wrote {path}")
        return 0
    stale = drifted(rendered)
    for path in stale:
        print(f"DRIFT: {path} is stale. Run: {_REGENERATE}")
    if not stale:
        print(f"OK: generated view types in sync with {_SOURCE}")
    return 1 if stale else 0


if __name__ == "__main__":
    sys.exit(main())
