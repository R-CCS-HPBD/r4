"""Regression coverage for catalog import bundle parse failures (D-39)."""

from __future__ import annotations

import json
from argparse import Namespace

import pytest


def _run_malformed_import(tmp_path, monkeypatch, as_json):
    from r4._cli import catalog as catalog_cli

    path = tmp_path / "malformed-catalog.json"
    malformed = '{"catalog": '
    path.write_text(malformed, encoding="utf-8")
    monkeypatch.setattr("r4.client.Client", lambda: pytest.fail("Client must not be constructed"))

    status = catalog_cli.cmd_catalog(
        Namespace(
            catalog_command="import",
            bundle=str(path),
            project="proj-b",
            as_json=as_json,
        )
    )
    return status, path, malformed


def test_import_reports_malformed_json_without_traceback(tmp_path, monkeypatch, capsys):
    status, path, malformed = _run_malformed_import(tmp_path, monkeypatch, as_json=False)

    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert status == 1
    assert str(path) in output
    assert "Expecting value" in output
    assert "Traceback" not in output
    assert path.read_text(encoding="utf-8") == malformed
    assert captured.out == ""
    assert captured.err.startswith("Error: Invalid catalog bundle:")


def test_import_reports_malformed_json_as_json_without_traceback(tmp_path, monkeypatch, capsys):
    status, path, malformed = _run_malformed_import(tmp_path, monkeypatch, as_json=True)

    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert status == 1
    assert str(path) in output
    assert "Expecting value" in output
    assert "Traceback" not in output
    assert path.read_text(encoding="utf-8") == malformed
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["status"] == "error"
    assert str(path) in payload["error"]
