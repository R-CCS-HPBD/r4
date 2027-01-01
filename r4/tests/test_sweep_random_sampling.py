"""Deterministic random sampling for local sweep bundle rendering."""

from __future__ import annotations

import json
import random
from argparse import ArgumentParser
from pathlib import Path

import pytest

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import (
    SweepTemplate,
    _sample_indices,
    expand_grid,
    render_plan,
    sample_grid,
    write_bundle,
)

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


def _assert_structured_sample(grid, sampled):
    assert sampled == sample_grid(grid, len(sampled), seed=23, max_jobs=len(sampled))
    assert len({json.dumps(combo, sort_keys=True) for combo in sampled}) == len(sampled)
    for combo in sampled:
        for key, value in combo.items():
            assert any(value is candidate for candidate in grid[key])


def test_sample_grid_is_deterministic_and_distinct():
    sampled = sample_grid(_GRID, 4, seed=23, max_jobs=4)

    assert sampled == sample_grid(_GRID, 4, seed=23, max_jobs=4)
    assert len({json.dumps(combo, sort_keys=True) for combo in sampled}) == 4


def test_sample_grid_preserves_structured_axis_values(tmp_path):
    payloads = [
        {"name": "alpha", "values": [1, 2]},
        {"name": "beta", "values": [3]},
    ]
    options = [["read", "write"], ["read"]]
    grid = {
        "payload": [payloads[0], payloads[1], payloads[0]],
        "options": [options[0], options[1], options[0]],
    }

    sampled = sample_grid(grid, 4, seed=23, max_jobs=4)

    _assert_structured_sample(grid, sampled)

    template = SweepTemplate(name="structured", script="run {{payload}} {{options}}\n")
    plan = render_plan(template, sampled)
    assert [job.combo for job in plan] == sampled
    manifest_path = write_bundle(plan, tmp_path, template=template)["manifest"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert [job["params"] for job in manifest["jobs"]] == sampled


def test_structured_axis_values_render_as_json(tmp_path):
    payload = {"name": "alpha", "values": [1, 2]}
    options = ["read", "write"]
    sampled = sample_grid({"payload": [payload], "options": [options]}, 1, seed=23, max_jobs=1)
    template = SweepTemplate(name="structured", script="payload={{payload}}\noptions={{options}}\n")

    plan = render_plan(template, sampled)

    assert plan[0].script == (f"payload={json.dumps(payload)}\noptions={json.dumps(options)}\n")
    rendered_payload, rendered_options = plan[0].script.splitlines()
    assert json.loads(rendered_payload.partition("=")[2]) == payload
    assert json.loads(rendered_options.partition("=")[2]) == options
    assert render_plan(template, sampled)[0].script == plan[0].script

    manifest_path = write_bundle(plan, tmp_path, template=template)["manifest"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["jobs"][0]["params"] == sampled[0]


@pytest.mark.parametrize(
    "grid",
    [
        {"model": ["m0", "m1"], "suite": ["s0", "s1", "s2"]},
        {"model": ["m0", "m1", "m2"], "suite": ["s0", "s1"]},
    ],
    ids=["shorter-first-axis", "longer-first-axis"],
)
def test_sampled_combinations_match_cartesian_indices(grid):
    seed = 23
    total = len(grid["model"]) * len(grid["suite"])
    indices = _sample_indices(total, total, random.Random(seed))
    cartesian = expand_grid(grid, max_jobs=total)

    sampled = sample_grid(grid, total, seed=seed, max_jobs=total)

    assert sampled == [cartesian[index] for index in indices]


def test_sample_grid_deduplicates_repeated_axis_values():
    grid = {"model": ["m0", "m0", "m1", "m1"], "suite": ["s0", "s0", "s1"]}

    sampled = sample_grid(grid, 4, seed=7, max_jobs=4)

    assert sampled == sample_grid(grid, 4, seed=7, max_jobs=4)
    assert len({json.dumps(combo, sort_keys=True) for combo in sampled}) == 4
    with pytest.raises(ValueError, match="cannot sample 5 combinations from a grid containing 4"):
        sample_grid(grid, 5, seed=7, max_jobs=5)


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
