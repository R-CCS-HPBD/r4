"""Strict, schema-aware coercion of model-sent tool arguments.

Models (small ones especially) send ``"false"`` for a boolean, ``"3"`` for an
integer, or a JSON-stringified list for an array. ``bool("false")`` is True, so
a loose read turns a "no" into a "yes" (worktree_exit discard, 2026-11-23 hunt).
These helpers parse such values strictly: a value that is neither a clear
boolean nor a clear integer is an error, never a guess.

``coerce_to_schema`` walks an argument dict against a tool's ``parameters``
JSON schema: it turns a JSON string into an object/array only where the schema
asks for one, and parses boolean and integer fields with the strict helpers.
A field the schema does not describe is left as sent.

Strictness applies to TOP-LEVEL boolean/integer arguments only (where a loose
read changed what a tool did). A nested value that does not parse is left as
sent, so the tool's own validation decides: todo_write items with ids like
``"t1"`` must still go through (2026-11-23 review).
"""

from __future__ import annotations

import json
from typing import Any

_TRUE_TEXT = frozenset({"true", "1"})
_FALSE_TEXT = frozenset({"false", "0"})
_CONTAINER_TYPES = frozenset({"object", "array"})


class ToolArgumentError(ValueError):
    """A tool argument whose value does not fit its declared type.

    ``argument`` names the offending argument (the ``name`` the parse
    helpers were given), so the agent can tell the model which one to fix.
    """

    def __init__(self, message: str, argument: str = "value") -> None:
        super().__init__(message)
        self.argument = argument


def parse_bool(value: Any, name: str = "value") -> bool:
    """``True``/``False`` from true/false, "true"/"false", 1/0 or "1"/"0".

    Anything else raises :class:`ToolArgumentError`.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        text = value.strip().lower()
        if text in _TRUE_TEXT:
            return True
        if text in _FALSE_TEXT:
            return False
    raise ToolArgumentError(f"{name} must be true or false, got {value!r}", name)


def parse_int(value: Any, name: str = "value") -> int:
    """An ``int`` from an int, an integral float or a numeric string."""
    if isinstance(value, bool):
        raise ToolArgumentError(f"{name} must be an integer, got {value!r}", name)
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            pass
    raise ToolArgumentError(f"{name} must be an integer, got {value!r}", name)


def parse_optional_int(value: Any, name: str = "value") -> int | None:
    """``None`` stays ``None``; anything else goes through :func:`parse_int`."""
    return None if value is None else parse_int(value, name)


def _schema_types(schema: dict[str, Any]) -> set[str]:
    """Every type a schema (or its anyOf/oneOf branches) allows."""
    declared = schema.get("type")
    types = {declared} if isinstance(declared, str) else set(declared or ())
    for key in ("anyOf", "oneOf"):
        for branch in schema.get(key) or ():
            if isinstance(branch, dict):
                types |= _schema_types(branch)
    return types


def _json_container(text: str) -> Any:
    """The object/array a JSON string holds, or the string unchanged."""
    stripped = text.strip()
    if not stripped.startswith(("{", "[")):
        return text
    try:
        parsed = json.loads(stripped)
    except (json.JSONDecodeError, ValueError):
        return text
    return parsed if isinstance(parsed, (dict, list)) else text


def _parse_typed(value: Any, types: set[str], name: str) -> Any:
    """A boolean or integer the schema asks for, parsed strictly."""
    if types == {"boolean"}:
        return parse_bool(value, name)
    if types == {"integer"}:
        return parse_int(value, name)
    return value


def _coerce_scalar(value: Any, types: set[str], name: str, strict: bool) -> Any:
    """Parse a string-borne container, boolean or integer the schema asks for.

    A boolean/integer that does not parse raises only when ``strict``;
    otherwise it is left as sent."""
    if isinstance(value, str) and types & _CONTAINER_TYPES:
        return _json_container(value)
    try:
        return _parse_typed(value, types, name)
    except ToolArgumentError:
        if strict:
            raise
        return value


def _coerce_dict(value: dict[str, Any], schema: dict[str, Any], name: str) -> dict[str, Any]:
    """Each field coerced to its property schema; strict at the top level only."""
    props = schema.get("properties")
    props = props if isinstance(props, dict) else {}
    return {
        key: coerce_value(item, props.get(key), f"{name}.{key}" if name else key, strict=not name)
        for key, item in value.items()
    }


def coerce_value(value: Any, schema: Any, name: str = "", *, strict: bool = False) -> Any:
    """``value`` coerced to ``schema``.

    With ``strict`` a boolean/integer that does not parse raises
    :class:`ToolArgumentError`; nested values are never strict."""
    if not isinstance(schema, dict) or value is None:
        return value
    value = _coerce_scalar(value, _schema_types(schema), name or "value", strict)
    if isinstance(value, dict):
        return _coerce_dict(value, schema, name or "value")
    if isinstance(value, list):
        items = schema.get("items")
        return [coerce_value(item, items, f"{name}[{i}]") for i, item in enumerate(value)]
    return value


def coerce_to_schema(args: dict[str, Any], schema: Any) -> dict[str, Any]:
    """Tool arguments coerced against the tool's ``parameters`` schema.

    Top-level boolean/integer arguments parse strictly (raises
    :class:`ToolArgumentError`); nested ones are best effort."""
    if not isinstance(schema, dict):
        return args
    return _coerce_dict(args, schema, "")
