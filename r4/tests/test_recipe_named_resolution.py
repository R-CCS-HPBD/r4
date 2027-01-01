"""Named recipe resolution through the same search paths as recipe list."""

import json
from argparse import ArgumentParser
from pathlib import Path
from unittest.mock import Mock

import pytest

from r4 import recipes as recipe_module
from r4._cli import recipe as recipe_cli


def _assert_json_error_shape(command_name, payload):
    if command_name == "validate":
        assert set(payload) == {"valid", "file", "error"}
        assert payload["valid"] is False
        assert payload["file"] == "Shared name"
    else:
        assert set(payload) == {"ok", "error"}
        assert payload["ok"] is False


def _assert_ambiguous_error(command_name, as_json, captured, first_path, second_path):
    if as_json:
        payload = json.loads(captured.out)
        assert captured.err == ""
        _assert_json_error_shape(command_name, payload)
        message = payload["error"]
    else:
        assert captured.out == ""
        message = captured.err
    assert "ambiguous" in message.lower()
    assert str(first_path) in message
    assert str(second_path) in message


def _write_recipe(path: Path, title: str, description: str = "") -> None:
    path.write_text(
        f"version: {json.dumps('1.0.0')}\n"
        f"title: {json.dumps(title)}\n"
        f"description: {json.dumps(description)}\n"
        'prompt: "Say hello"\n',
        encoding="utf-8",
    )


def _run_cli(command_name: str, recipe: str, *options: str) -> int:
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(["recipe", command_name, recipe, *options])
    return command.handle(args)


def test_show_resolves_a_recipe_name_from_search_paths(tmp_path, capsys):
    search_path = tmp_path / "recipes"
    search_path.mkdir()
    recipe_path = search_path / "named.recipe.yaml"
    _write_recipe(recipe_path, "Named recipe", "Found by title")

    result = _run_cli("show", "Named recipe", "--path", str(search_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    payload = json.loads(captured.out)
    assert payload["title"] == "Named recipe"
    assert payload["description"] == "Found by title"
    assert payload["source_path"] == str(recipe_path)


def test_validate_resolves_a_recipe_name_without_constructing_a_client(
    tmp_path, monkeypatch, capsys
):
    empty_path = tmp_path / "empty"
    search_path = tmp_path / "recipes"
    empty_path.mkdir()
    search_path.mkdir()
    recipe_path = search_path / "named.recipe.yaml"
    _write_recipe(recipe_path, "Named recipe")
    client = Mock()
    monkeypatch.setattr("r4.client.Client", client)

    result = _run_cli(
        "validate",
        "Named recipe",
        "--path",
        str(empty_path),
        "--path",
        str(search_path),
        "--json",
    )

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == {"valid": True, "file": str(recipe_path)}
    client.assert_not_called()


def test_run_resolves_a_recipe_name_before_the_existing_loading_pipeline(tmp_path, monkeypatch):
    search_path = tmp_path / "recipes"
    search_path.mkdir()
    recipe_path = search_path / "named.recipe.yaml"
    _write_recipe(recipe_path, "Named recipe")
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = _run_cli("run", "Named recipe", "--path", str(search_path))

    assert result == 0
    local_runner.assert_called_once()
    recipe, resolved_prompt, _ = local_runner.call_args.args
    assert recipe.source_path == recipe_path
    assert resolved_prompt == "Say hello"


def test_show_uses_the_default_search_path_for_a_recipe_name(tmp_path, monkeypatch, capsys):
    recipe_path = tmp_path / "named.recipe.yaml"
    _write_recipe(recipe_path, "Named recipe")
    monkeypatch.chdir(tmp_path)

    result = _run_cli("show", "Named recipe", "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out)["source_path"] == str(recipe_path)


def test_an_existing_explicit_path_takes_precedence_over_a_discovered_name(
    tmp_path, monkeypatch, capsys
):
    search_path = tmp_path / "recipes"
    search_path.mkdir()
    explicit_path = tmp_path / "Shared name"
    discovered_path = search_path / "discovered.recipe.yaml"
    _write_recipe(explicit_path, "Explicit recipe")
    _write_recipe(discovered_path, "Shared name", "Discovered recipe")
    monkeypatch.chdir(tmp_path)

    result = _run_cli("show", "Shared name", "--path", str(search_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    payload = json.loads(captured.out)
    assert payload["title"] == "Explicit recipe"
    assert payload["source_path"] == "Shared name"


@pytest.mark.parametrize("command_name", ["show", "run", "validate"])
@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
@pytest.mark.parametrize(
    "use_default_paths", [False, True], ids=["explicit-paths", "default-paths"]
)
def test_ambiguous_recipe_name_requires_an_explicit_path(
    command_name, as_json, use_default_paths, tmp_path, monkeypatch, capsys
):
    workdir = tmp_path / "workdir"
    workdir.mkdir()
    search_path = workdir / "recipes"
    search_path.mkdir()
    first_path = search_path / "first.recipe.yaml"
    second_path = search_path / "second.recipe.yaml"
    if use_default_paths:
        packaged_path = tmp_path / "packaged"
        packaged_path.mkdir()
        second_path = packaged_path / "second.recipe.yaml"
        monkeypatch.chdir(workdir)
        monkeypatch.setattr(recipe_cli, "builtin_recipe_dir", lambda: packaged_path)
    _write_recipe(first_path, "Shared name", "First recipe")
    _write_recipe(second_path, "Shared name", "Second recipe")
    local_runner = Mock(return_value=0)
    local_entry = Mock(return_value=0)
    remote_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_try_run_local_recipe", local_entry)
    monkeypatch.setattr(recipe_cli.RecipeCommand, "_run_via_umrs", remote_runner, raising=False)
    load_calls = []
    original_load = recipe_module.load_recipe

    def track_load(path: Path):
        load_calls.append(Path(path))
        return original_load(path)

    monkeypatch.setattr(recipe_module, "load_recipe", track_load)
    options = ("--json",) if as_json else ()
    if not use_default_paths:
        options += ("--path", str(search_path))

    result = _run_cli(command_name, "Shared name", *options)

    captured = capsys.readouterr()
    assert result == 1
    _assert_ambiguous_error(command_name, as_json, captured, first_path, second_path)
    assert sorted(load_calls) == sorted([first_path, second_path])
    local_runner.assert_not_called()
    local_entry.assert_not_called()
    remote_runner.assert_not_called()


def test_repeated_search_roots_do_not_make_one_recipe_ambiguous(tmp_path, capsys):
    recipe_path = tmp_path / "named.recipe.yaml"
    _write_recipe(recipe_path, "Named recipe")

    result = _run_cli(
        "show",
        "Named recipe",
        "--path",
        str(tmp_path),
        "--path",
        str(tmp_path),
        "--json",
    )

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out)["source_path"] == str(recipe_path)


def _assert_duplicate_list_json(tmp_path, capsys, discovered):
    result = _run_cli("list", "--path", str(tmp_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    records = json.loads(captured.out)
    expected = {str(recipe.source_path): name for name, recipe in discovered.items()}
    actual = {record["source_path"]: record["title"] for record in records}
    assert len(records) == len(discovered)
    assert actual == expected


def _assert_duplicate_list_text(tmp_path, capsys):
    result = _run_cli("list", "--path", str(tmp_path))

    captured = capsys.readouterr()
    assert result == 0
    assert "  Same (v1.0.0)" in captured.out.splitlines()
    assert "  Same (2) (v1.0.0)" in captured.out.splitlines()


def _assert_suffixed_commands(tmp_path, monkeypatch, capsys, second_source):
    result = _run_cli("show", "Same (2)", "--path", str(tmp_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out)["source_path"] == str(second_source)

    local_entry = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_try_run_local_recipe", local_entry)
    result = _run_cli("run", "Same (2)", "--path", str(tmp_path))

    assert result == 0
    assert local_entry.call_args.args[0] == second_source
    capsys.readouterr()

    result = _run_cli("validate", "Same (2)", "--path", str(tmp_path), "--json")

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out) == {"valid": True, "file": str(second_source)}


def test_list_exposes_duplicate_title_disambiguation(tmp_path, monkeypatch, capsys):
    first_path = tmp_path / "first.recipe.yaml"
    second_path = tmp_path / "second.recipe.yaml"
    _write_recipe(first_path, "Same")
    _write_recipe(second_path, "Same")

    discovered = recipe_module.discover_recipes([tmp_path])
    assert set(discovered) == {"Same", "Same (2)"}
    assert {recipe.source_path for recipe in discovered.values()} == {first_path, second_path}
    assert all(recipe.title == "Same" for recipe in discovered.values())

    _assert_duplicate_list_json(tmp_path, capsys, discovered)
    _assert_duplicate_list_text(tmp_path, capsys)
    _assert_suffixed_commands(tmp_path, monkeypatch, capsys, discovered["Same (2)"].source_path)


@pytest.mark.parametrize(
    ("command_name", "error_prefix"),
    [("show", "Error: "), ("run", "File not found: "), ("validate", "File not found: ")],
)
def test_a_missing_recipe_name_is_a_normal_cli_error(command_name, error_prefix, tmp_path, capsys):
    result = _run_cli(command_name, "Missing recipe", "--path", str(tmp_path))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err.startswith(error_prefix)
    assert "Missing recipe" in captured.err
    assert "Traceback" not in captured.err
