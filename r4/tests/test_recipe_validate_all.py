"""Focused tests for validating every locally discovered recipe."""

import json
from argparse import ArgumentParser
from pathlib import Path
from unittest.mock import Mock

import pytest

from r4._cli import recipe as recipe_cli


def _write_recipe(path: Path, title: str, prompt: str = "Say hello", extra: str = "") -> None:
    path.write_text(
        f"version: {json.dumps('1.0.0')}\n"
        f"title: {json.dumps(title)}\n"
        f"prompt: {json.dumps(prompt)}\n"
        f"{extra}",
        encoding="utf-8",
    )


def _parse(*argv: str):
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    return command, parser.parse_args(["recipe", *argv])


def _run(*argv: str) -> int:
    command, args = _parse(*argv)
    return command.handle(args)


def _assert_valid_result(result, path: Path) -> None:
    assert result == {"path": str(path), "valid": True, "errors": [], "warnings": []}


def _assert_invalid_result(result, path: Path) -> None:
    assert result["path"] == str(path)
    assert result["valid"] is False
    assert result["warnings"] == []
    assert len(result["errors"]) == 1
    assert "title" in result["errors"][0]


def test_validate_all_json_aggregates_invalid_and_later_recipes(tmp_path, capsys):
    search_path = tmp_path / "recipes"
    search_path.mkdir()
    first = search_path / "a.recipe.yaml"
    invalid = search_path / "b.recipe.yaml"
    last = search_path / "c.recipe.yaml"
    _write_recipe(first, "First")
    invalid.write_text('version: "1.0.0"\nprompt: "Missing title"\n', encoding="utf-8")
    _write_recipe(last, "Last")

    result = _run("validate", "--all", "--path", str(search_path), "--json")

    captured = capsys.readouterr()
    payload = json.loads(captured.out)
    assert result == 1
    assert payload["valid"] is False
    assert [item["path"] for item in payload["results"]] == [
        str(first),
        str(invalid),
        str(last),
    ]
    _assert_valid_result(payload["results"][0], first)
    _assert_invalid_result(payload["results"][1], invalid)
    _assert_valid_result(payload["results"][2], last)
    assert "Traceback" not in captured.err


def test_validate_all_accepts_repeatable_paths_and_reports_warnings(tmp_path, capsys):
    first_path = tmp_path / "first"
    second_path = tmp_path / "second"
    first_path.mkdir()
    second_path.mkdir()
    first = first_path / "first.recipe.yaml"
    second = second_path / "second.recipe.yaml"
    _write_recipe(first, "First")
    _write_recipe(second, "Second", prompt="Run sudo now")

    result = _run(
        "validate",
        "--all",
        "--path",
        str(first_path),
        "--path",
        str(second_path),
        "--json",
    )

    payload = json.loads(capsys.readouterr().out)
    assert result == 1
    assert {item["path"] for item in payload["results"]} == {str(first), str(second)}
    warning_result = next(item for item in payload["results"] if item["path"] == str(second))
    assert warning_result["warnings"]
    assert warning_result["errors"]


def test_validate_all_reuses_placeholder_and_version_checks(tmp_path, capsys):
    path = tmp_path / "invalid.recipe.yaml"
    _write_recipe(
        path,
        "Invalid",
        prompt="{{ missing }}",
        extra='min_r4_version: "not-a-version"\n',
    )

    result = _run("validate", "--all", "--path", str(tmp_path), "--json")

    item = json.loads(capsys.readouterr().out)["results"][0]
    assert result == 1
    assert any("placeholder" in error for error in item["errors"])
    assert any("min_r4_version" in error for error in item["errors"])


def test_validate_all_human_names_invalid_recipe_and_returns_nonzero(tmp_path, capsys):
    invalid = tmp_path / "broken.recipe.yaml"
    valid = tmp_path / "valid.recipe.yaml"
    invalid.write_text("title: 42\n", encoding="utf-8")
    _write_recipe(valid, "Valid")

    result = _run("validate", "--all", "--path", str(tmp_path))

    captured = capsys.readouterr()
    assert result == 1
    assert str(invalid) in captured.out
    assert "invalid" in captured.out
    assert str(valid) in captured.out
    assert "Traceback" not in captured.err


def test_validate_all_empty_discovery_is_a_normal_result(tmp_path, capsys):
    result = _run("validate", "--all", "--path", str(tmp_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out) == {"valid": True, "results": []}
    assert "Traceback" not in captured.err

    result = _run("validate", "--all", "--path", str(tmp_path))
    captured = capsys.readouterr()
    assert result == 0
    assert "No recipes found." in captured.out
    assert "Traceback" not in captured.err


@pytest.mark.parametrize("argv", [("validate", "named", "--all"), ("validate", "--all", "named")])
def test_validate_name_and_all_are_rejected(argv):
    with pytest.raises(SystemExit) as exc_info:
        _parse(*argv)
    assert exc_info.value.code == 2


def test_validate_all_does_not_invoke_recipe_runner_or_client(tmp_path, monkeypatch, capsys):
    path = tmp_path / "valid.recipe.yaml"
    _write_recipe(path, "Local only")
    local_runner = Mock(return_value=0)
    run_local = Mock(return_value=0)
    client = Mock()
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_try_run_local_recipe", run_local)
    monkeypatch.setattr("r4.client.Client", client)

    result = _run("validate", "--all", "--path", str(tmp_path), "--json")

    assert result == 0
    assert json.loads(capsys.readouterr().out)["valid"] is True
    local_runner.assert_not_called()
    run_local.assert_not_called()
    client.assert_not_called()


def test_single_recipe_validation_remains_available(tmp_path, monkeypatch, capsys):
    path = tmp_path / "single.recipe.yaml"
    _write_recipe(path, "Single")
    runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", runner)

    result = _run("validate", str(path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out) == {"valid": True, "file": str(path)}
    runner.assert_not_called()
