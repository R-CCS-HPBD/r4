"""S-D39a (DEC-D39): ``r4 catalog show`` names an imported catalog's origin.

Task s-d39a-04 implements ``_origin_label`` and appends it to the human
``show`` line; ``--json`` already passes the row's origin fields through.
"""

from __future__ import annotations

import json
from argparse import Namespace

from r4._cli import catalog as catalog_cli

_FP = "inst-" + "a" * 32


def test_label_empty_for_a_local_catalog() -> None:
    assert catalog_cli._origin_label({}) == ""
    assert catalog_cli._origin_label({"origin_catalog_id": ""}) == ""
    assert catalog_cli._origin_label({"origin_catalog_id": None, "origin_fingerprint": _FP}) == ""


def test_label_with_and_without_fingerprint() -> None:
    assert catalog_cli._origin_label({"origin_catalog_id": "scat-src"}) == "origin=scat-src"
    row = {"origin_catalog_id": "scat-src", "origin_fingerprint": None}
    assert catalog_cli._origin_label(row) == "origin=scat-src"
    row = {"origin_catalog_id": "scat-src", "origin_fingerprint": _FP}
    assert catalog_cli._origin_label(row) == f"origin=scat-src from {_FP}"


class _Client:
    def __init__(self, row: dict) -> None:
        self.row = row

    def get_scientific_catalog(self, cid: str) -> dict:
        return {"catalog_id": cid, **self.row}


def _show(row: dict, capsys, as_json: bool = False) -> str:
    args = Namespace(catalog_id="scat-local", as_json=as_json)
    assert catalog_cli._show(_Client(row), args) == 0
    return capsys.readouterr().out


_IMPORTED = {
    "project_id": "proj-b",
    "name": "mof",
    "version": "0.2.0",
    "status": "active",
    "origin_catalog_id": "scat-src",
    "origin_fingerprint": _FP,
}


def test_show_prints_the_origin_of_an_imported_catalog(capsys) -> None:
    out = _show(_IMPORTED, capsys)
    assert out.strip() == (
        f"scat-local  proj-b/mof v0.2.0  status=active  origin=scat-src from {_FP}"
        "\nProvenance pins:\n  No provenance pins."
    )


def test_show_line_unchanged_for_a_local_catalog(capsys) -> None:
    row = {**_IMPORTED, "origin_catalog_id": "", "origin_fingerprint": ""}
    assert _show(row, capsys).strip() == (
        "scat-local  proj-b/mof v0.2.0  status=active\nProvenance pins:\n  No provenance pins."
    )


def test_show_json_passes_origin_fields_through(capsys) -> None:
    payload = json.loads(_show(_IMPORTED, capsys, as_json=True))
    assert payload["origin_catalog_id"] == "scat-src"
    assert payload["origin_fingerprint"] == _FP
