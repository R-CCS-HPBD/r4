"""Deterministic random sampling for local sweep bundle rendering."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from pathlib import Path

import pytest

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import sample_grid

_GRID = {
    "model": ["m0", "m1", "m2", "m3", "m4"],
    "suite": ["s0", "s1", "s2", "s3", "s4"],
}


def _json_jobs_with_manifest_script_names(payload: dict) -> list[dict]:
    return [{**job, "script": Path(job["script"]).name} for job in payload["jobs"]]


def _grid_params(entries: list[dict]) -> list[dict]:
    return [{key: entry["params"][key] for key in _GRID} for entry in entries]


def _full_product_is_forbidden(*_args):
    raise AssertionError("sampling must not expand the Cartesian product")


def test_sample_grid_is_deterministic_and_distinct():
    sampled = sample_grid(_GRID, 4, seed=23, max_jobs=4)

    assert sampled == sample_grid(_GRID, 4, seed=23, max_jobs=4)
    assert len({json.dumps(combo, sort_keys=True) for combo in sampled}) == 4


def test_sample_grid_handles_products_larger_than_sys_maxsize():
    grid = {f"axis_{index}": [0, 1] for index in range(100)}

    sampled = sample_grid(grid, 3, seed=19, max_jobs=3)

    assert sampled == sample_grid(grid, 3, seed=19, max_jobs=3)
    assert len({tuple(combo.values()) for combo in sampled}) == 3


def test_seeded_sampling_renders_without_expanding_full_grid(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr("r4.sweep_templates.product", _full_product_is_forbidden)

    expected = sample_grid(_GRID, 4, seed=23, max_jobs=4)
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "sweep",
            "render",
            "llm-bench",
            "--param",
            "model=m0,m1,m2,m3,m4",
            "--param",
            "suite=s0,s1,s2,s3,s4",
            "--sample",
            "4",
            "--seed",
            "23",
            "--max-jobs",
            "4",
            "--out",
            str(tmp_path),
            "--json",
        ]
    )

    assert command.handle(args) == 0

    captured = capsys.readouterr()
    assert captured.err == ""
    payload = json.loads(captured.out)
    manifest_path = tmp_path / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert (payload["manifest"], payload["job_count"]) == (str(manifest_path), 4)
    json_jobs = _json_jobs_with_manifest_script_names(payload)
    assert json_jobs == manifest["jobs"]
    selected = _grid_params(manifest["jobs"])
    assert selected == expected
    scripts = [tmp_path / "jobs" / entry["script"] for entry in manifest["jobs"]]
    assert all(path.is_file() for path in scripts)


def test_sample_grid_rejects_impossible_counts():
    with pytest.raises(ValueError, match="grid.*2"):
        sample_grid({"model": ["m0", "m1"]}, 3, seed=7, max_jobs=10)

    with pytest.raises(ValueError, match="max_jobs=2"):
        sample_grid(_GRID, 3, seed=7, max_jobs=2)

    with pytest.raises(ValueError, match="positive"):
        sample_grid(_GRID, 0, seed=7)


def test_sweep_render_rejects_sampling_with_explicit_combos(tmp_path, capsys):
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "sweep",
            "render",
            "llm-bench",
            "--combos",
            '[{"model": "m0"}]',
            "--sample",
            "1",
            "--out",
            str(tmp_path),
        ]
    )

    with pytest.raises(SystemExit) as exc_info:
        command.handle(args)

    assert exc_info.value.code == 1
    assert "--sample cannot be combined with --combos" in capsys.readouterr().err
    assert not (tmp_path / "manifest.json").exists()
