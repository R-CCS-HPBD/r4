"""Project-local template directories for the sweep CLI."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from pathlib import Path

import pytest

from r4._cli.sweep import SweepCommand


def _command() -> tuple[SweepCommand, ArgumentParser]:
    parser = ArgumentParser()
    command = SweepCommand()
    command.register(parser.add_subparsers())
    return command, parser


def _write_project_template(template_dir: Path, suffix: str = ".yaml") -> Path:
    template_dir.mkdir()
    template = template_dir / f"project-only{suffix}"
    template.write_text(
        """name: project-only
description: Project-local sweep
defaults:
  time: "00:10:00"
params:
  model:
    required: true
  suite:
    default: smoke
script: |
  #!/bin/bash
  #SBATCH --job-name=r4sweep-{{template.name}}
  #SBATCH --time={{time}}
  echo "{{model}} {{suite}}"
""",
        encoding="utf-8",
    )
    return template


def _sweep_args(action: str, template_dir: Path, *extra: str) -> list[str]:
    argv = ["sweep", action]
    if action != "templates":
        argv.append("project-only")
    argv.extend(["--template-dir", str(template_dir)])
    if action in {"render", "preview"}:
        argv.extend(["--param", "model=alpha,beta"])
    argv.extend(extra)
    return argv


def _assert_custom_render(rendered: dict, bundle: Path) -> list[str]:
    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["template"]["name"] == "project-only"
    assert [job["params"] for job in manifest["jobs"]] == [
        {"model": "alpha", "suite": "smoke", "time": "00:10:00"},
        {"model": "beta", "suite": "smoke", "time": "00:10:00"},
    ]
    scripts = [
        (bundle / "jobs" / job["script"]).read_text(encoding="utf-8") for job in manifest["jobs"]
    ]
    assert len(rendered["jobs"]) == 2
    assert 'echo "alpha smoke"' in scripts[0]
    assert 'echo "beta smoke"' in scripts[1]
    return scripts


def test_render_and_preview_use_the_explicit_template_directory(tmp_path, capsys):
    template_dir = tmp_path / "sweep-templates"
    template_path = _write_project_template(template_dir)
    bundle = tmp_path / "bundle"
    command, parser = _command()
    render_args = parser.parse_args(
        _sweep_args("render", template_dir, "--out", str(bundle), "--json")
    )

    assert command.handle(render_args) == 0
    rendered = json.loads(capsys.readouterr().out)
    scripts = _assert_custom_render(rendered, bundle)

    preview_out = tmp_path / "preview-bundle"
    preview_args = parser.parse_args(
        _sweep_args("preview", template_dir, "--out", str(preview_out), "--json")
    )
    assert command.handle(preview_args) == 0
    previewed = json.loads(capsys.readouterr().out)
    assert previewed["template"] == "project-only"
    assert previewed["job_count"] == 2
    assert [job["script"] for job in previewed["jobs"]] == scripts
    assert not preview_out.exists()
    assert list(template_dir.iterdir()) == [template_path]


def _assert_custom_template_descriptions(templates: list[dict], shown: dict) -> None:
    project_template = next(item for item in templates if item["name"] == "project-only")
    assert project_template["description"] == "Project-local sweep"
    assert project_template["required_params"] == ["model"]
    assert shown["name"] == "project-only"
    assert shown["description"] == "Project-local sweep"
    assert shown["params"]["suite"] == {"default": "smoke"}
    assert 'echo "{{model}} {{suite}}"' in shown["script"]


def test_templates_and_show_describe_the_explicit_template_directory(tmp_path, capsys):
    template_dir = tmp_path / "sweep-templates"
    _write_project_template(template_dir)
    command, parser = _command()
    list_args = parser.parse_args(
        ["sweep", "templates", "--template-dir", str(template_dir), "--json"]
    )
    assert command.handle(list_args) == 0
    templates = json.loads(capsys.readouterr().out)

    show_args = parser.parse_args(_sweep_args("show", template_dir, "--json"))
    assert command.handle(show_args) == 0
    shown = json.loads(capsys.readouterr().out)
    _assert_custom_template_descriptions(templates, shown)


def _invalid_directory_args(action: str, invalid_dir: Path, bundle: Path) -> list[str]:
    argv = ["sweep", action]
    if action != "templates":
        argv.append("project-only")
    argv.extend(["--template-dir", str(invalid_dir)])
    if action == "render":
        argv.extend(["--out", str(bundle)])
    return argv


@pytest.mark.parametrize("action", ["templates", "show", "render", "preview"])
@pytest.mark.parametrize("path_kind", ["missing", "file"])
def test_explicit_template_directory_must_be_a_directory(tmp_path, capsys, action, path_kind):
    invalid_dir = tmp_path / path_kind
    if path_kind == "file":
        invalid_dir.write_text("not a directory", encoding="utf-8")
    command, parser = _command()
    bundle = tmp_path / "bundle"
    argv = _invalid_directory_args(action, invalid_dir, bundle)

    with pytest.raises(SystemExit) as exc_info:
        command.handle(parser.parse_args(argv))

    assert exc_info.value.code == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("Error [sweep.template_dir_invalid]: ")
    assert f"--template-dir is not a directory: {invalid_dir}" in captured.err
    assert "Traceback" not in captured.err
    assert not bundle.exists()


def test_omitting_template_directory_still_finds_the_builtin_pack(capsys):
    command, parser = _command()
    list_args = parser.parse_args(["sweep", "templates", "--json"])

    assert command.handle(list_args) == 0
    templates = json.loads(capsys.readouterr().out)
    assert {"llm-bench", "generic-mpi"} <= {item["name"] for item in templates}

    show_args = parser.parse_args(["sweep", "show", "llm-bench", "--json"])
    assert command.handle(show_args) == 0
    assert json.loads(capsys.readouterr().out)["name"] == "llm-bench"


def _json_result(command, parser, argv, capsys):
    assert command.handle(parser.parse_args(argv)) == 0
    return json.loads(capsys.readouterr().out)


def test_explicit_directory_retains_builtins_for_all_actions(tmp_path, capsys):
    template_dir = tmp_path / "templates"
    _write_project_template(template_dir)
    command, parser = _command()
    option = ["--template-dir", str(template_dir)]

    templates = _json_result(command, parser, ["sweep", "templates", *option, "--json"], capsys)
    assert {"project-only", "llm-bench", "generic-mpi"} <= {item["name"] for item in templates}
    shown = _json_result(command, parser, ["sweep", "show", "llm-bench", *option, "--json"], capsys)
    assert shown["name"] == "llm-bench"

    bundle = tmp_path / "builtin-bundle"
    rendered = _json_result(
        command,
        parser,
        [
            "sweep",
            "render",
            "llm-bench",
            *option,
            "--param",
            "model=demo",
            "--out",
            str(bundle),
            "--json",
        ],
        capsys,
    )
    assert rendered["template"] == "llm-bench"
    assert (bundle / "manifest.json").is_file()

    previewed = _json_result(
        command,
        parser,
        ["sweep", "preview", "llm-bench", *option, "--param", "model=demo", "--json"],
        capsys,
    )
    assert previewed["template"] == "llm-bench"


def test_yml_project_templates_work_for_all_actions(tmp_path, capsys):
    template_dir = tmp_path / "templates"
    _write_project_template(template_dir, suffix=".yml")
    command, parser = _command()
    option = ["--template-dir", str(template_dir)]

    templates = _json_result(command, parser, ["sweep", "templates", *option, "--json"], capsys)
    assert "project-only" in {item["name"] for item in templates}
    shown = _json_result(
        command, parser, ["sweep", "show", "project-only", *option, "--json"], capsys
    )
    assert shown["name"] == "project-only"

    bundle = tmp_path / "yml-bundle"
    rendered = _json_result(
        command,
        parser,
        [
            "sweep",
            "render",
            "project-only",
            *option,
            "--param",
            "model=demo",
            "--out",
            str(bundle),
            "--json",
        ],
        capsys,
    )
    assert rendered["template"] == "project-only"
    assert (bundle / "manifest.json").is_file()

    previewed = _json_result(
        command,
        parser,
        ["sweep", "preview", "project-only", *option, "--param", "model=demo", "--json"],
        capsys,
    )
    assert previewed["template"] == "project-only"
