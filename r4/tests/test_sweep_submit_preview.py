"""Non-mutating dry-run previews of durable sweep submission."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser
from pathlib import Path, PurePosixPath

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import SweepTemplate, render_plan, write_bundle


def _command() -> tuple[SweepCommand, ArgumentParser]:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    return command, parser


def _rendered_manifest(out_dir: Path) -> tuple[Path, list[dict]]:
    template = SweepTemplate(
        name="demo",
        params={"model": {"required": True}},
        script="#!/bin/bash\necho {{model}}",
    )
    plan = render_plan(template, [{"model": "m1"}, {"model": "m2"}])
    manifest_path = write_bundle(plan, out_dir)["manifest"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return manifest_path, manifest["jobs"]


def _expected_key(script_path: str, digest: str) -> str:
    normalized_path = str(PurePosixPath(script_path))
    digest = hashlib.sha256(f"{normalized_path}\0{digest}".encode("utf-8")).hexdigest()
    return f"sweep:{digest[:58]}"


def _assert_json_entry(entry: dict, planned: dict) -> None:
    script_path = str(PurePosixPath("/scratch/sweep") / entry["script"])
    assert planned["script"] == entry["script"]
    assert planned["script_path"] == script_path
    assert planned["params"] == entry["params"]
    assert planned["idempotency_key"] == _expected_key(script_path, entry["sha256"])
    assert "job_id" not in planned


def _assert_json_plan(payload: dict, manifest_path: Path, entries: list[dict]) -> None:
    assert payload["manifest"] == str(manifest_path)
    assert payload["dry_run"] is True
    assert payload["job_count"] == len(entries)
    assert len(payload["jobs"]) == len(entries)
    for entry, planned in zip(entries, payload["jobs"], strict=True):
        _assert_json_entry(entry, planned)


def _assert_human_entries(output: str, entries: list[dict]) -> None:
    for entry in entries:
        script_path = str(PurePosixPath("/scratch/sweep") / entry["script"])
        assert f"Script: {script_path}" in output
        assert f"Parameters: {json.dumps(entry['params'], sort_keys=True)}" in output
        assert _expected_key(script_path, entry["sha256"]) in output


def test_submit_preview_makes_no_client_or_jobs(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    before = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}

    def fail_client_construction():
        raise AssertionError("dry-run must not construct Client")

    monkeypatch.setattr("r4._cli.sweep.Client", fail_client_construction)
    monkeypatch.setattr(
        "r4._cli.sweep._write_text_atomic",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            AssertionError("dry-run must not write the manifest")
        ),
    )
    command, parser = _command()
    args = parser.parse_args(
        [
            "sweep",
            "submit",
            str(manifest_path),
            "--script-root",
            "/scratch/sweep",
            "--dry-run",
            "--json",
        ]
    )

    assert command.handle(args) == 0

    payload = json.loads(capsys.readouterr().out)
    _assert_json_plan(payload, manifest_path, entries)
    assert {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()} == before


def test_submit_preview_human_output_lists_plan(tmp_path, monkeypatch, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    before = manifest_path.read_bytes()
    monkeypatch.setattr(
        "r4._cli.sweep.Client",
        lambda: (_ for _ in ()).throw(AssertionError("dry-run must not construct Client")),
    )
    command, parser = _command()
    args = parser.parse_args(
        [
            "sweep",
            "submit",
            str(manifest_path),
            "--script-root",
            "/scratch/sweep",
            "--dry-run",
        ]
    )

    assert command.handle(args) == 0

    output = capsys.readouterr().out
    assert f"Dry run: {len(entries)} durable job(s) planned" in output
    assert f"Manifest: {manifest_path}" in output
    assert "No jobs created; manifest unchanged." in output
    _assert_human_entries(output, entries)
    assert manifest_path.read_bytes() == before
