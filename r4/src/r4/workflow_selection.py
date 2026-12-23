"""Shared validation for ADR-115 workflow selection declarations."""

from __future__ import annotations

import re
from typing import Any, Mapping

_SELECTION_DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}\Z")
_SELECTION_ACCEPT_RE = re.compile(r"\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*\Z")
_SELECTION_MODES = frozenset({"one_run", "chunked"})


def validate_selection(selection: Mapping[str, Any]) -> None:
    """Validate a selection declaration without changing it.

    UMRS remains responsible for interpreting these controls and creating any
    chunked runs. Execution controls stay optional for existing one-run workflows.
    """
    if "mode" in selection:
        mode = selection["mode"]
        if not isinstance(mode, str) or mode not in _SELECTION_MODES:
            raise ValueError("selection.mode must be exactly 'one_run' or 'chunked'")

    if "chunk_items" in selection:
        chunk_items = selection["chunk_items"]
        if isinstance(chunk_items, bool) or not isinstance(chunk_items, int) or chunk_items < 1:
            raise ValueError("selection.chunk_items must be a positive, non-boolean integer")
        if selection.get("mode") != "chunked":
            raise ValueError(
                "selection.chunk_items requires selection.mode to be exactly 'chunked'"
            )

    _validate_identity(selection)
    _validate_accept(selection)
    _validate_limit(selection, "max_items")
    _validate_limit(selection, "max_concurrent_children")
    _validate_byte_limit(selection)
    _validate_selection_digest(selection)


def _validate_identity(selection: Mapping[str, Any]) -> None:
    param = selection.get("param")
    if not isinstance(param, str) or not param.strip():
        raise ValueError("selection.param must be a non-empty string")
    form = selection.get("form")
    if not isinstance(form, str) or form not in {"refs", "stems"}:
        raise ValueError("selection.form must be 'refs' or 'stems'")


def _validate_selection_digest(selection: Mapping[str, Any]) -> None:
    if "selection_digest" not in selection:
        return
    digest = selection["selection_digest"]
    if not isinstance(digest, str) or _SELECTION_DIGEST_RE.fullmatch(digest) is None:
        raise ValueError("selection.selection_digest must be sha256:<64 lowercase hex>")


def _validate_accept(selection: Mapping[str, Any]) -> None:
    accept = selection.get("accept", [])
    if not isinstance(accept, list) or any(
        not isinstance(ext, str) or _SELECTION_ACCEPT_RE.fullmatch(ext) is None for ext in accept
    ):
        raise ValueError("selection.accept must be a list of extensions such as '.mp4'")


def _validate_byte_limit(selection: Mapping[str, Any]) -> None:
    if "max_bytes" in selection and "max_total_bytes" in selection:
        raise ValueError(
            "selection must declare only one byte limit "
            "(selection.max_bytes and selection.max_total_bytes)"
        )
    key = "max_bytes" if "max_bytes" in selection else "max_total_bytes"
    _validate_limit(selection, key)


def _validate_limit(selection: Mapping[str, Any], key: str) -> None:
    value = selection.get(key)
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"selection.{key} must be a positive integer")
