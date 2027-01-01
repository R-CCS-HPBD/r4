#!/usr/bin/env python3
"""Compare two agent OpenAPI JSON documents without generating artifacts.

Only ``info.x-generated-with`` is ignored.  Every other JSON value is
retained, including descriptions, titles, operations, and schemas.  The
command prints a deterministic JSON array of ``{"op", "path"}`` findings;
paths are RFC 6901 JSON Pointers.  It exits 0 for equality, 1 for a delta,
and 2 for an unreadable or invalid input document.
"""

from __future__ import annotations

import argparse
import json
import sys
from copy import deepcopy
from pathlib import Path
from typing import Any, NoReturn

Finding = dict[str, str]


def semantic_view(document: dict[str, Any]) -> dict[str, Any]:
    """Return a copy with only the generator-version marker removed."""
    if not isinstance(document, dict):
        raise ValueError("OpenAPI document root must be a JSON object")
    view = deepcopy(document)
    info = view.get("info")
    if isinstance(info, dict):
        info.pop("x-generated-with", None)
    return view


def _pointer(trail: tuple[str, ...]) -> str:
    """Encode a token trail as an RFC 6901 JSON Pointer."""
    escaped = [token.replace("~", "~0").replace("/", "~1") for token in trail]
    return "/" + "/".join(escaped) if escaped else ""


def _same_scalar(committed: Any, fresh: Any) -> bool:
    """Keep JSON booleans distinct from numbers while comparing numbers normally."""
    if isinstance(committed, bool) or isinstance(fresh, bool):
        return type(committed) is type(fresh) and committed == fresh
    return committed == fresh


def _same_value(committed: Any, fresh: Any) -> bool:
    """Compare nested JSON values without Python's bool/int equality shortcut."""
    if isinstance(committed, dict) and isinstance(fresh, dict):
        return committed.keys() == fresh.keys() and all(
            _same_value(committed[key], fresh[key]) for key in committed
        )
    if isinstance(committed, list) and isinstance(fresh, list):
        return len(committed) == len(fresh) and all(
            _same_value(old, new) for old, new in zip(committed, fresh, strict=True)
        )
    return _same_scalar(committed, fresh)


def _walk_mapping(
    committed: dict[str, Any],
    fresh: dict[str, Any],
    trail: tuple[str, ...],
    delta: list[Finding],
) -> None:
    for key in sorted(set(committed) | set(fresh)):
        if key not in committed:
            delta.append({"op": "add", "path": _pointer((*trail, key))})
        elif key not in fresh:
            delta.append({"op": "remove", "path": _pointer((*trail, key))})
        else:
            _walk(committed[key], fresh[key], (*trail, key), delta)


def _walk(committed: Any, fresh: Any, trail: tuple[str, ...], delta: list[Finding]) -> None:
    if isinstance(committed, dict) and isinstance(fresh, dict):
        _walk_mapping(committed, fresh, trail, delta)
        return
    if isinstance(committed, list) and isinstance(fresh, list):
        if not _same_value(committed, fresh):
            delta.append({"op": "replace", "path": _pointer(trail)})
        return
    if not _same_scalar(committed, fresh):
        delta.append({"op": "replace", "path": _pointer(trail)})


def semantic_delta(committed: dict[str, Any], fresh: dict[str, Any]) -> list[Finding]:
    """Return deterministic add/remove/replace findings between two documents."""
    delta: list[Finding] = []
    _walk(semantic_view(committed), semantic_view(fresh), (), delta)
    return sorted(delta, key=lambda finding: (finding["path"], finding["op"]))


def _load_document(path: Path) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"), parse_constant=_reject_constant)
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"{path}: malformed JSON: {exc.msg} (line {exc.lineno}, column {exc.colno})"
        ) from exc
    except ValueError as exc:
        raise ValueError(f"{path}: malformed JSON: {exc}") from exc
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"{path}: cannot read JSON document: {exc}") from exc
    if not isinstance(document, dict):
        raise ValueError(f"{path}: document root must be a JSON object")
    return document


def _reject_constant(constant: str) -> NoReturn:
    """Reject NaN and infinities, which are not JSON values."""
    raise ValueError(f"non-standard JSON constant {constant!r}")


def main(argv: list[str] | None = None) -> int:
    """Read two JSON files, print their semantic delta, and never modify them."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("committed", type=Path, help="baseline OpenAPI JSON document")
    parser.add_argument("fresh", type=Path, help="candidate OpenAPI JSON document")
    args = parser.parse_args(argv)
    try:
        committed = _load_document(args.committed)
        fresh = _load_document(args.fresh)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    delta = semantic_delta(committed, fresh)
    print(json.dumps(delta, indent=2, sort_keys=True))
    return 1 if delta else 0


if __name__ == "__main__":
    raise SystemExit(main())
