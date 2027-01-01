"""Read-only verification of rendered sweep bundles."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser
from pathlib import Path

import pytest

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import (
    SweepTemplate,
    expand_grid,
    render_plan,
    sample_grid,
    write_bundle,
)

_SAMPLE_GRID = {
    "model": ["m0", "m1", "m2", "m3", "m4"],
    "suite": ["s0", "s1", "s2", "s3", "s4"],
}
_REMOVE = object()


@pytest.fixture(autouse=True)
def _forbid_durable_submission(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("sweep verify must not construct Client or submit jobs")

    monkeypatch.setattr("r4._cli.sweep.Client", fail)
    monkeypatch.setattr("r4._cli.sweep._submit", fail)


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


def _verify(manifest_path: Path, capsys, *, as_json: bool = True):
    command, parser = _command()
    argv = ["sweep", "verify", str(manifest_path)]
    if as_json:
        argv.append("--json")
    code = command.handle(parser.parse_args(argv))
    captured = capsys.readouterr()
    payload = json.loads(captured.out) if as_json else None
    return code, payload, captured


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*") if path.is_file()
    }


def _assert_success_metadata(payload: dict, manifest_path: Path, entries: list[dict]) -> None:
    assert payload["manifest"] == str(manifest_path)
    assert payload["ok"] is True
    assert payload["job_count"] == len(entries)
    assert payload["failures"] == []
    assert payload["extra_scripts"] == []


def _assert_success_jobs(payload: dict, manifest_path: Path, entries: list[dict]) -> None:
    assert [job["job_name"] for job in payload["jobs"]] == [entry["job_name"] for entry in entries]
    assert all(job["ok"] for job in payload["jobs"])
    for result, entry in zip(payload["jobs"], entries):
        script = manifest_path.parent / "jobs" / entry["script"]
        digest = hashlib.sha256(script.read_bytes()).hexdigest()
        assert result["expected_sha256"] == entry["sha256"] == digest
        assert result["actual_sha256"] == digest


def test_verify_accepts_untouched_bundle_and_leaves_it_unchanged(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 0
    assert captured.err == ""
    _assert_success_metadata(payload, manifest_path, entries)
    _assert_success_jobs(payload, manifest_path, entries)
    assert _snapshot(tmp_path) == before


def _explicit_combo_manifest(
    out_dir: Path,
    combos: list[dict],
    *,
    defaults: dict | None = None,
    declarations: dict | None = None,
) -> Path:
    template = SweepTemplate(
        name="demo",
        defaults=defaults or {},
        params=declarations or {"model": {"required": True}},
        script="#!/bin/bash\n# {{model}}\n",
    )
    plan = render_plan(template, combos)
    return write_bundle(
        plan,
        out_dir,
        template=template,
        metadata={"mode": "combos", "combos": combos, "max_jobs": 8},
    )["manifest"]


def _grid_manifest(
    out_dir: Path,
    grid: dict[str, list],
    *,
    template: SweepTemplate | None = None,
    max_jobs: int = 8,
) -> Path:
    if template is None:
        template = SweepTemplate(
            name="demo",
            params={name: {"required": True} for name in grid},
            script="#!/bin/bash\n",
        )
    plan = render_plan(template, expand_grid(grid=grid, max_jobs=max_jobs))
    return write_bundle(
        plan,
        out_dir,
        template=template,
        metadata={"mode": "grid", "grid": grid, "max_jobs": max_jobs},
    )["manifest"]


def _sampled_manifest(out_dir: Path, *, sample: int = 4, seed: int = 23, max_jobs: int = 8) -> Path:
    template = SweepTemplate(
        name="demo",
        params={"model": {"required": True}, "suite": {"required": True}},
        script="#!/bin/bash\n# {{model}} {{suite}}\n",
    )
    combos = sample_grid(_SAMPLE_GRID, sample, seed=seed, max_jobs=max_jobs)
    plan = render_plan(template, combos)
    return write_bundle(
        plan,
        out_dir,
        template=template,
        metadata={
            "mode": "sample",
            "grid": _SAMPLE_GRID,
            "sample": sample,
            "seed": seed,
            "max_jobs": max_jobs,
        },
    )["manifest"]


def _assert_provenance_failure(code, payload, captured) -> None:
    assert code == 1
    assert payload["ok"] is False
    assert all(job["ok"] for job in payload["jobs"])
    assert payload["failures"][0]["code"] == "render_provenance_mismatch"
    assert "Traceback" not in captured.err


def _assert_provenance_difference(failure: dict) -> None:
    assert "missing parameter combinations" in failure["message"]
    assert '{"model":"m2"}' in failure["message"]
    assert "extra parameter combinations" in failure["message"]
    assert '{"model":"m3"}' in failure["message"]


def _assert_provenance_text_output(captured) -> None:
    assert "missing parameter combinations" in captured.out
    assert "extra parameter combinations" in captured.out
    assert '{"model":"m2"}' in captured.out
    assert '{"model":"m3"}' in captured.out
    assert "Traceback" not in captured.err


def test_verify_rejects_render_metadata_that_does_not_match_jobs(tmp_path, capsys):
    combos = [{"model": "m1"}, {"model": "m2"}]
    manifest_path = _explicit_combo_manifest(tmp_path, combos)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["combos"][1]["model"] = "m3"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    _assert_provenance_difference(payload["failures"][0])
    assert _snapshot(tmp_path) == before

    text_code, _, text_captured = _verify(manifest_path, capsys, as_json=False)
    assert text_code == 1
    _assert_provenance_text_output(text_captured)
    assert _snapshot(tmp_path) == before


def test_verify_rejects_grid_render_metadata_that_does_not_match_jobs(tmp_path, capsys):
    grid = {"model": ["m1", "m2"], "suite": ["s1", "s2"]}
    manifest_path = _grid_manifest(tmp_path, grid)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["grid"]["model"][1] = "m3"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    failure = payload["failures"][0]
    assert "missing parameter combinations" in failure["message"]
    assert "extra parameter combinations" in failure["message"]
    assert '{"model":"m2","suite":"s1"}' in failure["message"]
    assert '{"model":"m3","suite":"s1"}' in failure["message"]
    assert _snapshot(tmp_path) == before

    text_code, _, text_captured = _verify(manifest_path, capsys, as_json=False)
    assert text_code == 1
    assert "Render provenance mismatch" in text_captured.out
    assert "Traceback" not in text_captured.err


def test_verify_accepts_grid_with_template_defaults_and_expand_order(tmp_path, capsys):
    template = SweepTemplate(
        name="demo",
        defaults={"time": "01:00:00"},
        params={"model": {"required": True}, "suite": {"default": "unit"}},
        script="#!/bin/bash\n# {{model}} {{suite}} {{time}}\n",
    )
    grid = {"model": ["m2", "m1"]}
    manifest_path = _grid_manifest(tmp_path, grid, template=template)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert [job["params"] for job in manifest["jobs"]] == [
        {"model": "m2", "suite": "unit", "time": "01:00:00"},
        {"model": "m1", "suite": "unit", "time": "01:00:00"},
    ]

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True
    assert "Traceback" not in captured.err


def test_verify_grid_order_is_not_sorted(tmp_path, capsys):
    grid = {"suite": ["s2", "s1"], "model": ["m2", "m1"]}
    manifest_path = _grid_manifest(tmp_path, grid)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected = expand_grid(grid=grid, max_jobs=8)
    assert [job["params"] for job in manifest["jobs"]] == expected

    code, payload, _ = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True


def test_verify_rejects_sample_render_metadata_that_does_not_match_jobs(tmp_path, capsys):
    manifest_path = _sampled_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["seed"] = 24
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    _assert_provenance_failure(code, payload, captured)
    assert _snapshot(tmp_path) == before

    text_code, _, text_captured = _verify(manifest_path, capsys, as_json=False)
    assert text_code == 1
    assert "Render provenance mismatch" in text_captured.out
    assert "Traceback" not in text_captured.err


def test_verify_accepts_sampled_manifest_and_valid_max_jobs_cap_change(tmp_path, capsys):
    manifest_path = _sampled_manifest(tmp_path)

    code, payload, _ = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["max_jobs"] = 4
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, _ = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True
    assert _snapshot(tmp_path) == before


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("sample", 3),
        (
            "grid",
            {
                "model": ["x0", "x1", "x2", "x3", "x4"],
                "suite": ["y0", "y1", "y2", "y3", "y4"],
            },
        ),
    ],
)
def test_verify_rejects_sample_count_or_grid_tampering(tmp_path, capsys, field, value):
    manifest_path = _sampled_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"][field] = value
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    _assert_provenance_failure(code, payload, captured)
    assert _snapshot(tmp_path) == before


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("seed", _REMOVE),
        ("sample", _REMOVE),
        ("max_jobs", _REMOVE),
        ("seed", "23"),
        ("sample", "4"),
        ("grid", ["not", "an", "object"]),
        ("grid", {"model": "m0"}),
        ("grid", {"model": []}),
        ("max_jobs", 0),
        ("max_jobs", "8"),
        ("max_jobs", 3),
    ],
)
def test_verify_rejects_invalid_sample_render_metadata(tmp_path, capsys, field, value):
    manifest_path = _sampled_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if value is _REMOVE:
        del manifest["render"][field]
    else:
        manifest["render"][field] = value
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    _assert_provenance_failure(code, payload, captured)
    assert _snapshot(tmp_path) == before


@pytest.mark.parametrize(
    "render",
    [
        {"mode": "grid", "grid": ["not", "an", "object"], "max_jobs": 8},
        {"mode": "grid", "grid": {"model": "m1"}, "max_jobs": 8},
        {"mode": "grid", "grid": {"model": []}, "max_jobs": 8},
        {"mode": "grid", "grid": {"model": ["m1"]}, "max_jobs": 0},
        {"mode": "grid", "grid": {"model": ["m1"]}, "max_jobs": -1},
        {"mode": "grid", "grid": {"model": ["m1"]}, "max_jobs": 1.5},
        {"mode": "grid", "grid": {"model": ["m1"]}, "max_jobs": True},
    ],
)
def test_verify_malformed_grid_fails_without_traceback_or_bundle_changes(tmp_path, capsys, render):
    manifest_path = _grid_manifest(tmp_path, {"model": ["m1"]})
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"] = render
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    assert "could not be recomputed" in payload["failures"][0]["message"]
    assert _snapshot(tmp_path) == before


def test_verify_accepts_explicit_combos_with_render_plan_defaults(tmp_path, capsys):
    manifest_path = _explicit_combo_manifest(
        tmp_path,
        [{"model": "m1", "time": "02:00:00"}],
        defaults={"suite": "template", "time": "01:00:00"},
        declarations={
            "model": {"required": True},
            "suite": {"default": "declared"},
            "region": {"default": "us"},
        },
    )
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True
    assert payload["jobs"][0]["ok"] is True
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


def test_verify_render_provenance_rejects_reordered_combinations(tmp_path, capsys):
    combos = [{"model": "m1"}, {"model": "m2"}]
    manifest_path = _explicit_combo_manifest(tmp_path, combos)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["combos"].reverse()
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    assert "reordered" in payload["failures"][0]["message"]


@pytest.mark.parametrize("replacement", [1.0, True])
def test_verify_render_provenance_distinguishes_json_types(tmp_path, capsys, replacement):
    manifest_path = _explicit_combo_manifest(tmp_path, [{"model": 1}])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"]["combos"][0]["model"] = replacement
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    message = payload["failures"][0]["message"]
    assert '{"model":1}' in message
    assert _combination_json_for_test(replacement) in message


def _combination_json_for_test(value) -> str:
    return json.dumps({"model": value}, sort_keys=True, separators=(",", ":"))


@pytest.mark.parametrize(
    "render",
    [
        {"mode": "combos", "combos": [{"model": "m1"}, "bad"], "max_jobs": 8},
        {"mode": "combos", "combos": {"model": "m1"}, "max_jobs": 8},
        {"mode": "combos", "combos": [{"model": "m1"}], "max_jobs": 0},
    ],
)
def test_verify_malformed_explicit_combos_fail_without_traceback(tmp_path, capsys, render):
    manifest_path = _explicit_combo_manifest(tmp_path, [{"model": "m1"}])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"] = render
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    code, payload, captured = _verify(manifest_path, capsys)

    _assert_provenance_failure(code, payload, captured)
    assert "could not be recomputed" in payload["failures"][0]["message"]


@pytest.mark.parametrize(
    "render",
    [
        {"mode": ["grid"], "grid": "not-validated-in-this-step"},
        {"mode": {"name": "grid"}, "grid": "not-validated-in-this-step"},
        None,
        "legacy-render-metadata",
    ],
)
def test_verify_leaves_legacy_render_metadata_unchanged(tmp_path, capsys, render):
    manifest_path = _explicit_combo_manifest(tmp_path, [{"model": "m1"}])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["render"] = render
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 0
    assert payload["ok"] is True
    assert "Traceback" not in captured.err


def test_verify_reports_modified_script_without_repairing_it(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.write_text(script.read_text(encoding="utf-8") + "\necho changed\n", encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    assert payload["ok"] is False
    failure = payload["failures"][0]
    assert failure["code"] == "digest_mismatch"
    assert failure["job_name"] == entries[0]["job_name"]
    assert failure["script"] == entries[0]["script"]
    assert payload["jobs"][0]["actual_sha256"] == hashlib.sha256(script.read_bytes()).hexdigest()
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


def test_verify_reports_missing_script_and_names_job(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    (manifest_path.parent / "jobs" / entries[1]["script"]).unlink()
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    failure = payload["failures"][0]
    assert failure["code"] == "missing_script"
    assert failure["job_name"] == entries[1]["job_name"]
    assert payload["jobs"][1]["ok"] is False
    assert payload["jobs"][0]["ok"] is True
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


def test_verify_reports_incorrect_manifest_digest_without_rewriting(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["jobs"][0]["sha256"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    failure = payload["failures"][0]
    assert failure["code"] == "digest_mismatch"
    assert failure["job_name"] == entries[0]["job_name"]
    assert failure["message"].startswith("SHA-256 mismatch: expected " + "0" * 64)
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


@pytest.mark.parametrize(
    "script_name",
    ["../outside.sbatch", "/outside.sbatch", "nested/job.sbatch", "..\\outside.sbatch"],
)
def test_verify_rejects_script_paths_outside_jobs_directory(tmp_path, capsys, script_name):
    manifest_path, entries = _rendered_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["jobs"][0]["script"] = script_name
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    failure = payload["failures"][0]
    assert failure["code"] == "invalid_script_path"
    assert failure["job_name"] == entries[0]["job_name"]
    assert failure["script"] == script_name
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


def test_verify_rejects_non_file_script_entry(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.unlink()
    script.mkdir()
    before = manifest_path.read_bytes()

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    assert payload["failures"][0]["code"] == "not_a_file"
    assert payload["failures"][0]["job_name"] == entries[0]["job_name"]
    assert "Traceback" not in captured.err
    assert manifest_path.read_bytes() == before
    assert script.is_dir()


def test_verify_rejects_symlinked_script(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    outside = tmp_path / "outside.sbatch"
    outside.write_bytes(script.read_bytes())
    script.unlink()
    script.symlink_to(outside)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    assert payload["failures"][0]["code"] == "invalid_script_path"
    assert payload["failures"][0]["job_name"] == entries[0]["job_name"]
    assert "symbolic link" in payload["failures"][0]["message"]
    assert "Traceback" not in captured.err


def test_verify_rejects_symlinked_jobs_directory(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    jobs_dir = manifest_path.parent / "jobs"
    outside = tmp_path / "outside-jobs"
    jobs_dir.rename(outside)
    jobs_dir.symlink_to(outside, target_is_directory=True)

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    assert len(payload["failures"]) == len(entries)
    assert all(failure["code"] == "invalid_script_path" for failure in payload["failures"])
    assert payload["extra_scripts"] == []
    assert "Traceback" not in captured.err


def test_verify_rejects_duplicate_script_records(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    jobs_dir = manifest_path.parent / "jobs"
    shared_script = entries[0]["script"]
    (jobs_dir / entries[1]["script"]).unlink()
    entries[1]["script"] = shared_script
    entries[1]["sha256"] = hashlib.sha256((jobs_dir / shared_script).read_bytes()).hexdigest()
    manifest_path.write_text(json.dumps({**manifest, "jobs": entries}), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, captured = _verify(manifest_path, capsys)

    assert (code, payload["ok"]) == (1, False)
    assert entries[0]["job_name"] != entries[1]["job_name"]
    assert [job["ok"] for job in payload["jobs"]] == [True, True]
    assert payload["extra_scripts"] == []
    assert payload["failures"] == [
        {
            "code": "duplicate_script",
            "script": shared_script,
            "message": f"script is recorded by multiple jobs: {shared_script}",
        }
    ]
    assert "Traceback" not in captured.err
    assert _snapshot(tmp_path) == before


def test_verify_rejects_duplicate_job_names(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    duplicated_name = entries[0]["job_name"]
    entries[1]["job_name"] = duplicated_name
    manifest_path.write_text(json.dumps({**manifest, "jobs": entries}), encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, _ = _verify(manifest_path, capsys)
    text_code, _, captured = _verify(manifest_path, capsys, as_json=False)

    assert code == text_code == 1
    assert entries[0]["script"] != entries[1]["script"]
    _assert_duplicate_job_name_output(payload, captured, duplicated_name)
    assert _snapshot(tmp_path) == before


def _assert_duplicate_job_name_output(payload: dict, captured, duplicated_name: str) -> None:
    assert payload["ok"] is False
    assert [job["ok"] for job in payload["jobs"]] == [True, True]
    assert payload["extra_scripts"] == []
    assert payload["failures"] == [
        {
            "code": "duplicate_job_name",
            "job_name": duplicated_name,
            "message": f"job_name is recorded by multiple jobs: {duplicated_name}",
        }
    ]
    assert f"{duplicated_name}: job_name is recorded by multiple jobs" in captured.out
    assert "No jobs submitted; manifest and scripts unchanged." in captured.out
    assert "Traceback" not in captured.err


def test_verify_reports_extra_script_in_json_and_text(tmp_path, capsys):
    manifest_path, _ = _rendered_manifest(tmp_path)
    extra = manifest_path.parent / "jobs" / "unrecorded.sbatch"
    extra.write_text("#!/bin/bash\necho extra\n", encoding="utf-8")
    before = _snapshot(tmp_path)

    code, payload, _ = _verify(manifest_path, capsys)
    text_code, _, captured = _verify(manifest_path, capsys, as_json=False)

    assert code == text_code == 1
    _assert_extra_output(payload, captured, manifest_path, extra)
    assert _snapshot(tmp_path) == before


def _assert_extra_output(payload: dict, captured, manifest_path: Path, extra: Path) -> None:
    assert payload["extra_scripts"] == [extra.name]
    assert payload["failures"][0]["code"] == "extra_script"
    assert extra.name in payload["failures"][0]["message"]
    assert str(manifest_path) in captured.out
    assert extra.name in captured.out
    assert "extra script is not recorded" in captured.out
    assert "No jobs submitted; manifest and scripts unchanged." in captured.out
    assert "Traceback" not in captured.err


def test_verify_text_output_names_modified_job(tmp_path, capsys):
    manifest_path, entries = _rendered_manifest(tmp_path)
    script = manifest_path.parent / "jobs" / entries[0]["script"]
    script.write_text("changed\n", encoding="utf-8")

    code, _, captured = _verify(manifest_path, capsys, as_json=False)

    assert code == 1
    assert entries[0]["job_name"] in captured.out
    assert "SHA-256 mismatch" in captured.out
    assert str(manifest_path) in captured.out
    assert "Traceback" not in captured.err


def test_verify_invalid_manifest_is_machine_readable_without_traceback(tmp_path, capsys):
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text("{not json", encoding="utf-8")
    before = manifest_path.read_bytes()

    code, payload, captured = _verify(manifest_path, capsys)

    assert code == 1
    assert payload["manifest"] == str(manifest_path)
    assert payload["ok"] is False
    assert payload["failures"][0]["code"] == "invalid_manifest"
    assert "Traceback" not in captured.err
    assert manifest_path.read_bytes() == before
