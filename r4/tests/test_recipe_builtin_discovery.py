"""Packaged starter recipes are available outside a source checkout."""

from __future__ import annotations

import json
from argparse import ArgumentParser
from importlib import resources
from pathlib import Path
from unittest.mock import Mock

from r4._cli import recipe as recipe_cli
from r4.recipes import discover_recipes, load_recipe

_BUILTINS = {
    "Research Summary": ("research-summary.recipe.yaml", "source_path", "papers"),
    "Code Review": ("code-review.recipe.yaml", "target", "src"),
}


def _run_cli(*argv: str) -> int:
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    return command.handle(parser.parse_args(["recipe", *argv]))


def _packaged_path(filename: str) -> Path:
    resource = resources.files("r4.recipes").joinpath("builtin", filename)
    assert resource.is_file()
    return Path(str(resource)).resolve()


def _assert_valid_builtin(title: str, filename: str, required_key: str) -> None:
    recipe = load_recipe(_packaged_path(filename))
    assert recipe.title == title
    assert recipe.validate_references() == []
    parameter_types = {parameter.key: parameter.input_type for parameter in recipe.parameters}
    assert parameter_types[required_key] == "string"
    assert "integer" in parameter_types.values()
    assert "boolean" in parameter_types.values()


def _assert_builtin_preview(title: str, required_key: str, required_value: str, capsys) -> None:
    assert _run_cli("show", title, "--json") == 0
    shown = json.loads(capsys.readouterr().out)
    assert Path(shown["source_path"]).resolve() == _packaged_path(_BUILTINS[title][0])

    assert (
        _run_cli("run", title, "--preview", "--json", "--param", f"{required_key}={required_value}")
        == 0
    )
    preview = json.loads(capsys.readouterr().out)
    assert preview["status"] == "preview"
    assert preview["title"] == title
    assert required_value in preview["prompt"]
    assert "{{" not in preview["prompt"]


def _assert_duplicate_builtin_is_refused(tmp_path, capsys, local_runner) -> None:
    user_path = tmp_path / "research-summary.recipe.yaml"
    user_path.write_text(
        'version: "1.0.0"\ntitle: "Research Summary"\nprompt: "Use the user recipe."\n',
        encoding="utf-8",
    )
    assert _run_cli("show", "Research Summary", "--json") == 1
    error = json.loads(capsys.readouterr().out)
    assert error["ok"] is False
    assert str(user_path) in error["error"]
    assert str(_packaged_path("research-summary.recipe.yaml")) in error["error"]
    local_runner.assert_not_called()


def test_builtin_recipes_are_discovered_and_packaged(tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    assert _run_cli("list", "--json") == 0
    listed = {record["title"]: record for record in json.loads(capsys.readouterr().out)}
    assert set(_BUILTINS) <= set(listed)

    for title, (filename, required_key, required_value) in _BUILTINS.items():
        packaged_path = _packaged_path(filename)
        assert Path(listed[title]["source_path"]).resolve() == packaged_path
        _assert_valid_builtin(title, filename, required_key)
        _assert_builtin_preview(title, required_key, required_value, capsys)

    local_runner.assert_not_called()

    _assert_duplicate_builtin_is_refused(tmp_path, capsys, local_runner)


def test_builtin_recipes_are_not_duplicated_inside_a_checkout(tmp_path, monkeypatch) -> None:
    builtin = tmp_path / "src" / "r4" / "recipes" / "builtin"
    builtin.mkdir(parents=True)
    for filename, _, _ in _BUILTINS.values():
        builtin.joinpath(filename).write_text(_packaged_path(filename).read_text(encoding="utf-8"))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(recipe_cli, "builtin_recipe_dir", lambda: builtin)

    recipes = discover_recipes(recipe_cli._default_recipe_search_paths(None))

    assert set(recipes) == set(_BUILTINS)
