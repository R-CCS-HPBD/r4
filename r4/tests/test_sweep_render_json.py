"""JSON and human output contracts for ``r4 sweep render``."""

from __future__ import annotations

import hashlib
import io
import json
from argparse import ArgumentParser
from pathlib import Path

import pytest

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import sample_grid


def _render(command, parser, out_dir: Path, *, as_json: bool = False) -> None:
    argv = [
        "sweep",
        "render",
        "llm-bench",
        "--param",
        "model=m1,m2",
        "--out",
        str(out_dir),
    ]
    if as_json:
        argv.append("--json")
    assert command.handle(parser.parse_args(argv)) == 0


def _assert_json_payload(payload: dict, json_dir: Path) -> None:
    manifest_path = Path(payload["manifest"])
    assert manifest_path == json_dir / "manifest.json"
    assert manifest_path.is_file()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    names = ["r4sweep-llm-bench-001", "r4sweep-llm-bench-002"]
    expected_jobs = [
        {
            "index": index,
            "job_name": job_name,
            "params": manifest["jobs"][index]["params"],
            "script": str(json_dir / "jobs" / f"{job_name}.sbatch"),
            "sha256": manifest["jobs"][index]["sha256"],
        }
        for index, job_name in enumerate(names)
    ]
    assert payload == {
        "template": "llm-bench",
        "job_count": 2,
        "jobs": expected_jobs,
        "manifest": str(manifest_path),
        "jobs_dir": str(json_dir / "jobs"),
    }
    assert [entry["params"]["model"] for entry in payload["jobs"]] == ["m1", "m2"]
    assert all(Path(entry["script"]).is_file() for entry in payload["jobs"])


def test_render_json_includes_script_sha256(tmp_path, capsys) -> None:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    out_dir = tmp_path / "json"

    _render(command, parser, out_dir, as_json=True)
    rendered = capsys.readouterr()
    assert rendered.err == ""
    payload = json.loads(rendered.out)
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert len(payload["jobs"]) == 2
    for job, manifest_job in zip(payload["jobs"], manifest["jobs"], strict=True):
        script_sha256 = hashlib.sha256(Path(job["script"]).read_bytes()).hexdigest()
        assert job["sha256"] == manifest_job["sha256"] == script_sha256


def _bundle_files(root: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*") if path.is_file()
    }


def test_render_json_reports_bundle(tmp_path, capsys):
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())

    human_dir = tmp_path / "human"
    _render(command, parser, human_dir)
    human = capsys.readouterr()
    assert human.err == ""
    assert human.out == (
        f"✓ 2 job script(s) rendered → {human_dir}/jobs\n"
        f"  manifest: {human_dir}/manifest.json\n"
        "  - r4sweep-llm-bench-001.sbatch\n"
        "  - r4sweep-llm-bench-002.sbatch\n"
        "\n"
        "  Next: submit the rendered jobs through the durable UMRS job path.\n"
    )

    json_dir = tmp_path / "json"
    _render(command, parser, json_dir, as_json=True)
    rendered = capsys.readouterr()
    assert rendered.err == ""
    payload = json.loads(rendered.out)
    assert rendered.out == json.dumps(payload) + "\n"
    assert all(
        text not in rendered.out
        for text in ("job script(s) rendered", "Next:", "durable UMRS job path")
    )
    _assert_json_payload(payload, json_dir)
    assert _bundle_files(json_dir) == _bundle_files(human_dir)


def test_sweep_render_reports_bundle_write_failure(tmp_path, monkeypatch, capsys):
    def fail_write_bundle(*args, **kwargs):
        raise OSError("simulated bundle write failure")

    monkeypatch.setattr("r4._cli.sweep.write_bundle", fail_write_bundle)
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())

    with pytest.raises(SystemExit) as exc_info:
        _render(command, parser, tmp_path / "bundle", as_json=True)

    assert exc_info.value.code == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("Error [sweep.render_write] ")
    assert "simulated bundle write failure" in captured.err
    assert "Traceback" not in captured.err


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_sweep_render_reports_invalid_bundle_destination(tmp_path, capsys, as_json):
    out_dir = tmp_path / "bundle"
    outside = tmp_path / "outside"
    out_dir.mkdir()
    outside.mkdir()
    (out_dir / "jobs").symlink_to(outside, target_is_directory=True)
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())

    with pytest.raises(SystemExit) as exc_info:
        _render(command, parser, out_dir, as_json=as_json)

    assert exc_info.value.code == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("Error [sweep.render_write] ")
    assert "jobs destination must not be a symbolic link" in captured.err
    assert "Traceback" not in captured.err
    assert list(outside.iterdir()) == []


def test_sweep_render_manifest_records_sampling_provenance(tmp_path):
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    grid = {
        "model": ["m0", "m1", "m2", "m3"],
        "suite": ["s0", "s1", "s2"],
    }
    args = parser.parse_args(
        [
            "sweep",
            "render",
            "llm-bench",
            "--param",
            "model=m0,m1,m2,m3",
            "--param",
            "suite=s0,s1,s2",
            "--sample",
            "4",
            "--seed",
            "23",
            "--max-jobs",
            "8",
            "--out",
            str(tmp_path),
        ]
    )

    assert command.handle(args) == 0

    manifest = json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8"))
    render = manifest["render"]
    assert render == {
        "mode": "sample",
        "seed": 23,
        "sample": 4,
        "max_jobs": 8,
        "grid": grid,
    }
    sampled = sample_grid(
        render["grid"],
        render["sample"],
        seed=render["seed"],
        max_jobs=render["max_jobs"],
    )
    assert [{key: job["params"][key] for key in grid} for job in manifest["jobs"]] == sampled


def test_sweep_render_manifest_records_combinations_from_stdin(tmp_path, monkeypatch):
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    combos = [{"model": "m1"}, {"model": "m2", "suite": "s1"}]
    monkeypatch.setattr("r4._cli.sweep.sys.stdin", io.StringIO(json.dumps(combos)))
    args = parser.parse_args(
        [
            "sweep",
            "render",
            "llm-bench",
            "--combos",
            "-",
            "--max-jobs",
            "8",
            "--out",
            str(tmp_path),
        ]
    )

    assert command.handle(args) == 0

    manifest = json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["render"] == {
        "mode": "combos",
        "max_jobs": 8,
        "combos": combos,
    }
