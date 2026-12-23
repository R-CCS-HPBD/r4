"""Regression tests for typed recipe parameters loaded from JSON files."""

import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from unittest.mock import Mock

import pytest

from r4._cli import recipe as recipe_cli


def _write_recipe(path: Path) -> None:
    path.write_text(
        """version: "1.0.0"
title: "Typed parameters"
parameters:
  - key: count
    input_type: integer
  - key: ratio
    input_type: float
  - key: enabled
    input_type: boolean
  - key: cli_count
    input_type: integer
  - key: string_count
    input_type: integer
  - key: string_enabled
    input_type: boolean
  - key: defaulted
    input_type: float
    default: 2.5
prompt: >-
  count={{ count }} ratio={{ ratio }} enabled={{ enabled }}
  cli={{ cli_count }} string_count={{ string_count }}
  string_enabled={{ string_enabled }} defaulted={{ defaulted }}
""",
        encoding="utf-8",
    )


def _run_args(recipe_path: Path, params_path: Path | None, *extra: str) -> Namespace:
    parser = ArgumentParser()
    subparsers = parser.add_subparsers()
    recipe_cli.RecipeCommand().register(subparsers)
    argv = ["recipe", "run", str(recipe_path)]
    if params_path is not None:
        argv.extend(["--params-file", str(params_path)])
    argv.extend(extra)
    return parser.parse_args(argv)


def _mock_local_runner(monkeypatch: pytest.MonkeyPatch) -> Mock:
    runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", runner)
    return runner


def _capture_recipe_methods(monkeypatch: pytest.MonkeyPatch) -> tuple[list, list]:
    validated_params = []
    resolved_prompts = []
    validate_params = recipe_cli.RecipeDefinition.validate_params
    resolve_prompt = recipe_cli.RecipeDefinition.resolve_prompt

    def capture_validated_params(recipe, values):
        validated_params.append(values)
        return validate_params(recipe, values)

    def capture_resolved_params(recipe, values):
        prompt = resolve_prompt(recipe, values)
        resolved_prompts.append(prompt)
        return prompt

    monkeypatch.setattr(recipe_cli.RecipeDefinition, "validate_params", capture_validated_params)
    monkeypatch.setattr(recipe_cli.RecipeDefinition, "resolve_prompt", capture_resolved_params)
    return validated_params, resolved_prompts


def _assert_run_error(captured: object, as_json: bool, expected_text: str) -> None:
    if as_json:
        assert captured.err == ""
        payload = json.loads(captured.out)
        assert payload["ok"] is False
        assert expected_text in payload["error"]
    else:
        assert captured.out == ""
        assert captured.err.startswith("Error: ")
        assert expected_text in captured.err
    assert "Traceback" not in captured.out + captured.err


def test_run_merges_json_params_file_with_cli_overrides(tmp_path, monkeypatch):
    recipe_path = tmp_path / "typed.recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_text(
        json.dumps(
            {
                "count": 7,
                "ratio": 0.75,
                "enabled": False,
                "cli_count": 1,
                "string_count": "12",
                "string_enabled": "FALSE",
            }
        ),
        encoding="utf-8",
    )
    local_runner = _mock_local_runner(monkeypatch)
    validated_params, resolved_prompts = _capture_recipe_methods(monkeypatch)
    args = _run_args(recipe_path, params_path, "--param", "cli_count=9")

    result = recipe_cli.RecipeCommand()._run(args)

    expected = {
        "count": 7,
        "ratio": 0.75,
        "enabled": False,
        "cli_count": 9,
        "string_count": 12,
        "string_enabled": False,
    }
    assert (result, validated_params, len(resolved_prompts)) == (0, [expected], 1)
    local_runner.assert_called_once()
    assert [type(validated_params[0][key]) for key in ("count", "ratio", "enabled")] == [
        int,
        float,
        bool,
    ]
    prompt = local_runner.call_args.args[1]
    assert all(
        fragment in prompt
        for fragment in ("count=7", "ratio=0.75", "enabled=False", "cli=9", "defaulted=2.5")
    )


def test_run_preserves_string_coercion_for_file_values(tmp_path, monkeypatch):
    recipe_path = tmp_path / "typed.recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_text(
        json.dumps(
            {
                "count": "8",
                "ratio": "1.5",
                "enabled": "TRUE",
                "cli_count": "2",
                "string_count": "13",
                "string_enabled": "false",
            }
        ),
        encoding="utf-8",
    )
    local_runner = _mock_local_runner(monkeypatch)
    validated_params = []
    validate_params = recipe_cli.RecipeDefinition.validate_params

    def capture_validated_params(recipe, values):
        validated_params.append(values.copy())
        return validate_params(recipe, values)

    monkeypatch.setattr(recipe_cli.RecipeDefinition, "validate_params", capture_validated_params)

    assert recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path)) == 0

    local_runner.assert_called_once()
    assert validated_params[0]["count"] == 8
    assert validated_params[0]["ratio"] == 1.5
    assert validated_params[0]["enabled"] is True
    assert validated_params[0]["string_count"] == 13
    assert validated_params[0]["string_enabled"] is False


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_run_reports_missing_params_file_without_starting_a_runner(
    tmp_path, monkeypatch, capsys, as_json
):
    recipe_path = tmp_path / "recipe.yaml"
    missing_path = tmp_path / "missing.json"
    _write_recipe(recipe_path)
    local_runner = _mock_local_runner(monkeypatch)
    extra = ("--json",) if as_json else ()

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, missing_path, *extra))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), as_json, "not found")


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_run_reports_malformed_params_file_without_starting_a_runner(
    tmp_path, monkeypatch, capsys, as_json
):
    recipe_path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_text('{"count": ', encoding="utf-8")
    local_runner = _mock_local_runner(monkeypatch)
    extra = ("--json",) if as_json else ()

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path, *extra))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), as_json, "Invalid JSON")


def test_run_reports_unreadable_params_file_without_starting_a_runner(
    tmp_path, monkeypatch, capsys
):
    recipe_path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.mkdir()
    local_runner = _mock_local_runner(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), False, "Could not read parameters file")


def test_run_reports_invalid_utf8_params_file_without_starting_a_runner(
    tmp_path, monkeypatch, capsys
):
    recipe_path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_bytes(b"\xff")
    local_runner = _mock_local_runner(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), False, "Could not read parameters file")


@pytest.mark.parametrize("contents", ["[]", "null", '"text"', "1", "true"])
def test_run_rejects_params_file_that_is_not_a_json_object(tmp_path, monkeypatch, capsys, contents):
    recipe_path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_text(contents, encoding="utf-8")
    local_runner = _mock_local_runner(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), False, "JSON object")


@pytest.mark.parametrize(
    "contents",
    [
        '{"value": {}}',
        '{"value": []}',
        '{"value": null}',
        '{"value": NaN}',
        '{"value": Infinity}',
        '{"value": -Infinity}',
        '{"value": 1e400}',
    ],
    ids=["object", "array", "null", "nan", "infinity", "negative-infinity", "overflow"],
)
def test_run_rejects_non_scalar_or_non_finite_file_values(tmp_path, monkeypatch, capsys, contents):
    recipe_path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(recipe_path)
    params_path.write_text(contents, encoding="utf-8")
    local_runner = _mock_local_runner(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_run_args(recipe_path, params_path))

    assert result == 1
    local_runner.assert_not_called()
    _assert_run_error(capsys.readouterr(), False, "string, finite number, or boolean")
