"""Local, non-writing previews of rendered sweep jobs."""

from __future__ import annotations

import hashlib
import json
from argparse import ArgumentParser

import pytest

from r4._cli.sweep import SweepCommand
from r4.sweep_templates import SweepTemplate, render_plan, sample_grid


def _command() -> tuple[SweepCommand, ArgumentParser]:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    return command, parser


def _template() -> SweepTemplate:
    return SweepTemplate(
        name="demo",
        params={"model": {"required": True}, "suite": {"default": "unit"}},
        script="#!/bin/bash\necho {{model}} {{suite}}",
    )


def _expected_jobs(plan) -> list[dict]:
    return [
        {
            "name": job.job_name,
            "params": job.combo,
            "script": job.script,
            "digest": hashlib.sha256(job.script.encode("utf-8")).hexdigest(),
        }
        for job in plan
    ]


def test_preview_prints_jobs_without_writing_a_bundle(tmp_path, monkeypatch, capsys):
    template = _template()
    monkeypatch.setattr("r4._cli.sweep.load_template", lambda name: template)
    command, parser = _command()
    would_be_out = tmp_path / "bundle"

    args = parser.parse_args(
        [
            "sweep",
            "preview",
            "demo",
            "--param",
            "model=m1,m2",
            "--out",
            str(would_be_out),
            "--json",
        ]
    )
    assert command.handle(args) == 0

    captured = capsys.readouterr()
    assert captured.err == ""
    payload = json.loads(captured.out)
    expected = render_plan(template, [{"model": "m1"}, {"model": "m2"}])
    assert payload == {
        "template": "demo",
        "job_count": 2,
        "jobs": _expected_jobs(expected),
        "render": {
            "mode": "grid",
            "max_jobs": 256,
            "grid": {"model": ["m1", "m2"]},
        },
    }
    assert not would_be_out.exists()
    assert list(tmp_path.iterdir()) == []


def test_preview_supports_seeded_sampling_and_human_output(tmp_path, monkeypatch, capsys):
    template = _template()
    monkeypatch.setattr("r4._cli.sweep.load_template", lambda name: template)
    command, parser = _command()
    grid = {"model": ["m0", "m1", "m2", "m3"]}
    args = parser.parse_args(
        [
            "sweep",
            "preview",
            "demo",
            "--param",
            "model=m0,m1,m2,m3",
            "--sample",
            "2",
            "--seed",
            "17",
        ]
    )

    assert command.handle(args) == 0

    captured = capsys.readouterr()
    expected = render_plan(template, sample_grid(grid, 2, seed=17))
    assert "no files written" in captured.out
    for job in _expected_jobs(expected):
        assert job["name"] in captured.out
        assert job["script"] in captured.out
        assert job["digest"] in captured.out
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    ("options", "expected_render"),
    [
        (
            ["--param", "model=m0,m1,m2", "--sample", "2", "--seed", "17", "--max-jobs", "8"],
            {
                "mode": "sample",
                "sample": 2,
                "seed": 17,
                "max_jobs": 8,
                "grid": {"model": ["m0", "m1", "m2"]},
            },
        ),
        (
            ["--combos", '[{"model": "m1"}, {"model": "m2"}]', "--max-jobs", "4"],
            {
                "mode": "combos",
                "max_jobs": 4,
                "combos": [{"model": "m1"}, {"model": "m2"}],
            },
        ),
    ],
    ids=["sampled", "explicit-combinations"],
)
def test_preview_json_includes_render_metadata(
    tmp_path, monkeypatch, capsys, options, expected_render
):
    monkeypatch.setattr("r4._cli.sweep.load_template", lambda name: _template())
    command, parser = _command()
    would_be_out = tmp_path / "bundle"
    args = parser.parse_args(
        ["sweep", "preview", "demo", *options, "--out", str(would_be_out), "--json"]
    )

    assert command.handle(args) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["render"] == expected_render
    assert not would_be_out.exists()
    assert list(tmp_path.iterdir()) == []


def test_preview_rejects_invalid_expansion_without_writing(tmp_path, monkeypatch, capsys):
    template = _template()
    monkeypatch.setattr("r4._cli.sweep.load_template", lambda name: template)
    command, parser = _command()
    args = parser.parse_args(["sweep", "preview", "demo", "--combos", "[null]", "--json"])

    with pytest.raises(SystemExit) as exc_info:
        command.handle(args)

    assert exc_info.value.code == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "sweep.preview_invalid" in captured.err
    assert "--combos entry 0 must be a JSON object" in captured.err
    assert list(tmp_path.iterdir()) == []
