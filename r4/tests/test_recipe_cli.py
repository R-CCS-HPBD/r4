"""Regression tests for recipe CLI execution fallback and local listing."""

import json
from argparse import ArgumentParser, Namespace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import ANY, Mock

import pytest

from r4._cli import recipe as recipe_cli
from r4.errors import R4Error
from r4.recipes import RecipeDefinition, RecipeParameter


def _run_args(path: Path) -> Namespace:
    return Namespace(file=str(path), param=[], force=False)


def _write_recipe(path: Path, title: str, description: str = "") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f'version: "1.0.0"\ntitle: "{title}"\ndescription: "{description}"\nprompt: "Say hello"\n',
        encoding="utf-8",
    )


def _write_typed_recipe(path: Path) -> None:
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Typed preview"\n'
        'model: "preview-model"\n'
        "parameters:\n"
        "  - key: count\n"
        "    input_type: integer\n"
        "    requirement: required\n"
        "  - key: threshold\n"
        "    input_type: float\n"
        "    requirement: required\n"
        "  - key: enabled\n"
        "    input_type: boolean\n"
        "    requirement: required\n"
        'prompt: "Run {{ count }} jobs at {{ threshold }} with enabled={{ enabled }}."\n',
        encoding="utf-8",
    )


def test_run_rejects_recipe_without_local_implementation(tmp_path, monkeypatch, capsys):
    path = tmp_path / "invalid.recipe.yaml"
    _write_recipe(path, "Unsupported")
    local_runner = Mock(return_value=0)
    load_recipe = Mock(return_value=(None, -1))
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_load_recipe_for_run", load_recipe)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    load_recipe.assert_called_once_with(path)
    local_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err == (
        f"Error: unsupported recipe execution for {path}: "
        "no executable local implementation is available, and remote UMRS "
        "execution is not implemented; no local or remote implementation ran "
        "and nothing was submitted.\n"
    )


def test_run_reports_malformed_yaml_without_execution(tmp_path, monkeypatch, capsys):
    path = tmp_path / "malformed.recipe.yaml"
    path.write_text('version: "1.0.0"\ntitle: "Broken\nprompt: [\n', encoding="utf-8")
    local_runner = Mock(return_value=0)
    remote_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli.RecipeCommand, "_run_via_umrs", remote_runner, raising=False)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    remote_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err.startswith(f"Error: Invalid YAML in {path}:")
    assert "unsupported recipe execution" not in captured.err


def test_run_reports_recipe_schema_errors(tmp_path, monkeypatch, capsys):
    path = tmp_path / "schema-error.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Schema error"\nprompt: "Say hello"\ntools: not-a-list\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err == "Error: Recipe 'tools' must be a list of names, got str\n"
    assert "unsupported recipe execution" not in captured.err


def test_validate_accepts_local_prompt_recipe_without_executing(tmp_path, monkeypatch, capsys):
    path = tmp_path / "valid.recipe.yaml"
    _write_recipe(path, "Local prompt")
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.out == (
        "Recipe 'Local prompt' v1.0.0 is valid.\n  Prompt: 9 chars\n  Params: 0\n"
    )
    assert captured.err == ""
    local_runner.assert_not_called()


@pytest.mark.parametrize("field", ["prompt", "instructions"])
@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
def test_validate_rejects_undeclared_placeholders_in_prompt_and_instructions(
    tmp_path, capsys, field, as_json
):
    path = tmp_path / f"undeclared-{field}.recipe.yaml"
    fields = {"prompt": "Say hello", "instructions": "Follow the instructions."}
    fields[field] = "Use {{ undeclared_key }} here."
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Undeclared placeholder"\n'
        + "".join(f"{name}: {json.dumps(value)}\n" for name, value in fields.items()),
        encoding="utf-8",
    )

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path), as_json=as_json))

    captured = capsys.readouterr()
    assert result == 1
    _assert_undeclared_placeholder_output(captured, path, field, as_json)


def _assert_undeclared_placeholder_output(captured, path, field, as_json):
    expected_error = f"undeclared recipe {field} placeholder(s): undeclared_key"
    if as_json:
        assert json.loads(captured.out) == {
            "valid": False,
            "file": str(path),
            "error": expected_error,
            "warnings": [],
        }
        assert captured.err == ""
    else:
        assert captured.out == ""
        assert captured.err == f"Error: {expected_error}\n"


@pytest.mark.parametrize("field", ["prompt", "instructions"])
def test_validate_accepts_declared_placeholders_without_values(tmp_path, capsys, field):
    path = tmp_path / f"declared-{field}.recipe.yaml"
    fields = {"prompt": "Say hello", "instructions": "Follow the instructions."}
    fields[field] = "Write for {{ audience }} using {{audience}}."
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Declared placeholder"\n'
        + "".join(f"{name}: {json.dumps(value)}\n" for name, value in fields.items())
        + "parameters:\n"
        "  - key: audience\n"
        "    input_type: string\n"
        "    requirement: required\n",
        encoding="utf-8",
    )

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path), as_json=True))

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out) == {"valid": True, "file": str(path)}
    assert captured.err == ""


def test_validate_rejects_incompatible_min_r4_version(tmp_path, monkeypatch, capsys):
    path = tmp_path / "future.recipe.yaml"
    _write_recipe(path, "Future recipe")
    path.write_text(
        path.read_text(encoding="utf-8") + 'min_r4_version: "999.0.0"\n',
        encoding="utf-8",
    )
    monkeypatch.setattr("r4.__version__", "2.1.0rc1")

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == (
        "Error: Recipe requires R4 >= 999.0.0, but the running client is R4 2.1.0rc1\n"
    )


def test_recipe_validate_json_version_requirement_error(tmp_path, monkeypatch, capsys):
    from argparse import ArgumentParser

    path = tmp_path / "incompatible.recipe.yaml"
    _write_recipe(path, "Incompatible")
    path.write_text(
        path.read_text(encoding="utf-8") + 'min_r4_version: "999.0.0"\n',
        encoding="utf-8",
    )
    monkeypatch.setattr("r4.__version__", "2.1.0rc1")
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())

    args = parser.parse_args(["recipe", "validate", str(path), "--json"])
    result = command.handle(args)

    captured = capsys.readouterr()
    assert result == 1
    payload = json.loads(captured.out)
    assert payload["valid"] is False
    assert payload["file"] == str(path)
    assert "999.0.0" in payload["error"]
    assert "2.1.0rc1" in payload["error"]
    assert captured.err == ""
    assert "Error:" not in captured.out
    assert "Traceback" not in captured.out


def test_validate_rejects_invalid_local_recipe_structure(tmp_path, capsys):
    path = tmp_path / "contract-only.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\nname: "Contract only"\n'
        'steps:\n  - type: prompt\n    prompt: "Say hello"\n',
        encoding="utf-8",
    )

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == "Error: Recipe must have a 'title' field\n"


def test_validate_reports_local_security_findings(tmp_path, monkeypatch, capsys):
    path = tmp_path / "unsafe.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Unsafe"\nprompt: "Use sudo to install"\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == (
        "⚠  1 security warning(s):\n   - Dangerous pattern in prompt (sudo usage): 'sudo\\s+'\n"
    )
    assert captured.err == ""
    local_runner.assert_not_called()


def test_validate_rejects_malformed_yaml_without_traceback(tmp_path, capsys):
    path = tmp_path / "malformed.recipe.yaml"
    path.write_text('version: "1.0.0"\ntitle: "Broken\nprompt: [\n', encoding="utf-8")

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err.startswith("Error: Invalid YAML in ")
    assert "Traceback" not in captured.err


def test_validate_rejects_missing_file_without_traceback(tmp_path, capsys):
    path = tmp_path / "missing.recipe.yaml"

    result = recipe_cli.RecipeCommand()._validate(Namespace(file=str(path)))

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == f"File not found: {path}\n"
    assert "Traceback" not in captured.err


def test_validate_json_reports_valid_and_invalid_recipes(tmp_path, monkeypatch, capsys):
    from argparse import ArgumentParser

    valid_path = tmp_path / "valid.recipe.yaml"
    invalid_path = tmp_path / "invalid.recipe.yaml"
    _write_recipe(valid_path, "Local prompt")
    invalid_path.write_text("- not\n- a recipe mapping\n", encoding="utf-8")
    local_runner = Mock(return_value=0)
    remote_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli.RecipeCommand, "_run_via_umrs", remote_runner, raising=False)
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())

    valid_args = parser.parse_args(["recipe", "validate", str(valid_path), "--json"])
    assert command.handle(valid_args) == 0
    valid_output = capsys.readouterr()
    assert json.loads(valid_output.out) == {"valid": True, "file": str(valid_path)}
    assert valid_output.err == ""

    invalid_args = parser.parse_args(["recipe", "validate", str(invalid_path), "--json"])
    assert command.handle(invalid_args) == 1
    invalid_output = capsys.readouterr()
    invalid_result = json.loads(invalid_output.out)
    assert invalid_result["valid"] is False
    assert invalid_result["file"] == str(invalid_path)
    assert invalid_result["error"]
    assert invalid_output.err == ""
    local_runner.assert_not_called()
    remote_runner.assert_not_called()


def test_validate_json_exposes_security_warnings_as_a_list(tmp_path, monkeypatch, capsys):
    path = tmp_path / "warnings.recipe.yaml"
    _write_recipe(path, "Warnings")
    warnings = ["Prompt contains shell execution", "Recipe requests network access"]
    monkeypatch.setattr("r4.recipes.scan_recipe", Mock(return_value=warnings))
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(["recipe", "validate", str(path), "--json"])

    result = command.handle(args)

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {
        "valid": False,
        "file": str(path),
        "error": "2 security warning(s): " + "; ".join(warnings),
        "warnings": warnings,
    }
    assert captured.err == ""


@pytest.mark.parametrize("malformed", ["missing-equals", "=value"], ids=["no-equals", "empty-key"])
def test_run_rejects_malformed_param_before_local_execution(
    tmp_path, monkeypatch, capsys, malformed
):
    path = tmp_path / "valid.recipe.yaml"
    _write_recipe(path, "Local recipe")
    args = _run_args(path)
    args.param = [malformed]
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_try_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err == (
        f"Error: Invalid --param {malformed!r}: expected KEY=VALUE with a non-empty key\n"
    )


def test_run_returns_local_recipe_runner_result(tmp_path, monkeypatch, capsys):
    path = tmp_path / "valid.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Local recipe"\nprompt: "Say hello"\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=7)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 7
    local_runner.assert_called_once()
    recipe, resolved_prompt, args = local_runner.call_args.args
    assert recipe.title == "Local recipe"
    assert resolved_prompt == "Say hello"
    assert args.file == str(path)
    assert "Running local recipe: Local recipe" in captured.out
    assert "Running recipe via UMRS" not in captured.out
    assert captured.err == ""


def test_the_tools_a_recipe_names_are_all_sent(monkeypatch):
    companion = Mock()
    companion.send.return_value = "done"
    tools = [{"name": "shell_exec"}, {"name": "file_edit"}, {"name": "web_fetch"}]
    monkeypatch.setattr("r4.config.get_config", Mock(return_value=SimpleNamespace(model="m")))
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr("r4.companion.tools.get_builtin_tools", Mock(return_value=tools))
    monkeypatch.setattr("r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock())
    recipe = SimpleNamespace(
        title="Fix", model=None, tools=["shell_exec", "file_edit"], instructions=""
    )

    assert recipe_cli._run_local_recipe(recipe, "Make the build pass") == 0

    assert companion.needed_tools == {"shell_exec", "file_edit"}


def test_run_json_emits_structured_result(tmp_path, monkeypatch, capsys):
    from argparse import ArgumentParser

    path = tmp_path / "valid.recipe.yaml"
    _write_recipe(path, "Local recipe")
    companion = Mock()
    companion.send.return_value = "Companion result"
    monkeypatch.setattr(
        "r4.config.get_config",
        Mock(return_value=SimpleNamespace(model="rivault-gpt-oss-static")),
    )
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr("r4.companion.tools.get_builtin_tools", Mock(return_value=[]))
    monkeypatch.setattr(
        "r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock(return_value=Mock())
    )

    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(["recipe", "run", str(path), "--json"])

    result = command.handle(args)

    captured = capsys.readouterr()
    expected = {
        "status": "completed",
        "title": "Local recipe",
        "model": "rivault-gpt-oss-static",
        "result": "Companion result",
    }
    assert result == 0
    assert captured.out == json.dumps(expected) + "\n"
    assert json.loads(captured.out) == expected
    assert "─" not in captured.out
    assert captured.err == ""
    companion.send.assert_called_once_with("Say hello", tools=[])


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_recipe_run_explicit_empty_tools_disables_all_tools(tmp_path, monkeypatch, capsys, as_json):
    path = tmp_path / "tool-less.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Tool-less"\nprompt: "Say hello"\ntools: []\n',
        encoding="utf-8",
    )
    companion = Mock()
    companion.send.return_value = "Companion result"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr("r4.config.get_config", Mock(return_value=SimpleNamespace(model=None)))
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", companion_class)
    monkeypatch.setattr(
        "r4.companion.tools.get_builtin_tools",
        Mock(return_value=[{"name": "file_read"}, {"name": "shell_exec"}]),
    )
    monkeypatch.setattr("r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock(return_value=None))

    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    command_args = ["recipe", "run", str(path)]
    if as_json:
        command_args.append("--json")
    result = command.handle(parser.parse_args(command_args))

    assert result == 0
    companion.send.assert_called_once_with("Say hello", tools=[])
    assert companion.needed_tools == frozenset()
    permission_manager = companion_class.call_args.kwargs["permission_manager"]
    assert permission_manager.session_approved_names == frozenset()
    captured = capsys.readouterr()
    assert captured.err == ""
    if as_json:
        assert json.loads(captured.out)["status"] == "completed"
    else:
        assert "Companion result" in captured.out


def test_recipe_tool_selection_distinguishes_omitted_empty_and_named_tools():
    all_tools = [{"name": "file_read"}, {"name": "shell_exec"}]
    omitted = RecipeDefinition(version="1.0.0", title="Omitted")
    explicit_empty = RecipeDefinition(version="1.0.0", title="Empty", tools=[], tools_declared=True)
    named = RecipeDefinition(
        version="1.0.0", title="Named", tools=["file_read"], tools_declared=True
    )

    assert recipe_cli._select_recipe_tools(omitted, all_tools, None) == all_tools
    assert recipe_cli._select_recipe_tools(explicit_empty, all_tools, None) == []
    assert recipe_cli._select_recipe_tools(named, all_tools, None) == [all_tools[0]]


@pytest.mark.parametrize("as_json", [False, True], ids=["human", "json"])
def test_recipe_preview_explicit_empty_tools_stays_structured(
    tmp_path, monkeypatch, capsys, as_json
):
    path = tmp_path / "tool-less-preview.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Tool-less preview"\nprompt: "Say hello"\ntools: []\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    command_args = ["recipe", "run", str(path), "--preview"]
    if as_json:
        command_args.append("--json")

    result = command.handle(parser.parse_args(command_args))

    assert result == 0
    local_runner.assert_not_called()
    captured = capsys.readouterr()
    assert captured.err == ""
    if as_json:
        payload = json.loads(captured.out)
        assert payload["status"] == "preview"
        assert payload["tools"] == []
    else:
        assert "  Tools: \n" in captured.out


def test_recipe_preview_renders_declared_parameters(tmp_path, monkeypatch, capsys):
    path = tmp_path / "typed.recipe.yaml"
    _write_typed_recipe(path)
    local_runner = Mock(return_value=0)
    client_class = Mock()
    companion_class = Mock()
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr("r4.client.Client", client_class)
    monkeypatch.setattr("r4.companion.ResearchCompanion", companion_class)

    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(
        [
            "recipe",
            "run",
            str(path),
            "--param",
            "count=03",
            "--param",
            "threshold=1.50",
            "--param",
            "enabled=true",
            "--preview",
        ]
    )

    result = command.handle(args)

    captured = capsys.readouterr()
    assert result == 0
    assert "Run 3 jobs at 1.5 with enabled=True." in captured.out
    assert "Resolved prompt:" in captured.out
    assert "Running local recipe" not in captured.out
    assert "─" not in captured.out
    assert captured.err == ""
    local_runner.assert_not_called()
    client_class.assert_not_called()
    companion_class.assert_not_called()


def test_recipe_preview_json_emits_resolved_metadata(tmp_path, monkeypatch, capsys):
    path = tmp_path / "typed.recipe.yaml"
    _write_typed_recipe(path)
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    args = Namespace(
        file=str(path),
        param=["count=03", "threshold=1.50", "enabled=true"],
        params_file=None,
        force=False,
        preview=True,
        as_json=True,
    )

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    expected = {
        "status": "preview",
        "title": "Typed preview",
        "model": "preview-model",
        "max_iterations": 20,
        "yolo_mode": False,
        "instructions": "",
        "tools": [],
        "prompt": "Run 3 jobs at 1.5 with enabled=True.",
    }
    assert result == 0
    assert json.loads(captured.out) == expected
    assert captured.err == ""
    local_runner.assert_not_called()


def test_preview_json_includes_resolved_instructions_and_declared_tools(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "resolved-preview.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Resolved preview"\n'
        'model: "preview-model"\n'
        'instructions: "Write for {{ audience }} using {{ count }} examples."\n'
        "parameters:\n"
        "  - key: count\n"
        "    input_type: integer\n"
        "    requirement: required\n"
        "  - key: audience\n"
        "    input_type: string\n"
        "    requirement: required\n"
        "tools:\n"
        "  - file_read\n"
        "  - shell_exec\n"
        'prompt: "Prepare {{ count }} summaries for {{ audience }}."\n',
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["count=2", "audience=reviewers"]
    args.preview = True
    args.as_json = True
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert result == 0
    assert json.loads(captured.out) == {
        "status": "preview",
        "title": "Resolved preview",
        "model": "preview-model",
        "max_iterations": 20,
        "yolo_mode": False,
        "instructions": "Write for reviewers using 2 examples.",
        "tools": ["file_read", "shell_exec"],
        "prompt": "Prepare 2 summaries for reviewers.",
    }
    assert captured.err == ""
    local_runner.assert_not_called()


def test_preview_text_includes_resolved_instructions_and_declared_tools(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "resolved-preview.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Resolved preview"\n'
        'model: "preview-model"\n'
        'instructions: "Write for {{ audience }} using {{ count }} examples."\n'
        "parameters:\n"
        "  - key: count\n"
        "    input_type: integer\n"
        "    requirement: required\n"
        "  - key: audience\n"
        "    input_type: string\n"
        "    requirement: required\n"
        "tools:\n"
        "  - file_read\n"
        "  - shell_exec\n"
        'prompt: "Prepare {{ count }} summaries for {{ audience }}."\n',
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["count=2", "audience=reviewers"]
    args.preview = True
    args.as_json = False
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert result == 0
    assert captured.out == (
        "Preview local recipe: Resolved preview\n"
        "  Model: preview-model\n"
        "  Max iterations: 20\n"
        "  YOLO mode: false\n"
        "  Instructions: Write for reviewers using 2 examples.\n"
        "  Tools: file_read, shell_exec\n"
        "Resolved prompt:\n"
        "Prepare 2 summaries for reviewers.\n"
    )
    assert captured.err == ""
    local_runner.assert_not_called()


def test_local_runner_json_reports_companion_r4_error(monkeypatch, capsys):
    companion = Mock()
    companion.send.side_effect = R4Error("companion unavailable")
    monkeypatch.setattr("r4.config.get_config", Mock(return_value=SimpleNamespace(model=None)))
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr("r4.companion.tools.get_builtin_tools", Mock(return_value=[]))
    monkeypatch.setattr(
        "r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock(return_value=Mock())
    )
    recipe = RecipeDefinition(version="1.0.0", title="Local recipe", model="", prompt="Say hello")

    result = recipe_cli._run_local_recipe(recipe, "Say hello", Namespace(as_json=True))

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {"ok": False, "error": "companion unavailable"}
    assert captured.err == ""


def test_run_rejects_recipe_requiring_newer_r4(tmp_path, monkeypatch, capsys):
    path = tmp_path / "future.recipe.yaml"
    _write_recipe(path, "Future recipe")
    path.write_text(
        path.read_text(encoding="utf-8") + 'min_r4_version: "999.0.0"\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    warning_check = Mock(return_value=[])
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_fail_on_recipe_warnings", warning_check)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    warning_check.assert_not_called()
    assert captured.out == ""
    assert "999.0.0" in captured.err
    assert "Traceback" not in captured.err


@pytest.mark.parametrize("minimum", [None, "2.0.0", "2.1.0rc1"])
def test_run_allows_compatible_r4_minimum(tmp_path, monkeypatch, capsys, minimum):
    path = tmp_path / "compatible.recipe.yaml"
    _write_recipe(path, "Compatible recipe")
    if minimum is not None:
        path.write_text(
            path.read_text(encoding="utf-8") + f'min_r4_version: "{minimum}"\n',
            encoding="utf-8",
        )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr("r4.__version__", "2.1.0rc1")

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 0
    local_runner.assert_called_once()
    assert captured.err == ""


def test_run_rejects_invalid_r4_minimum_without_traceback(tmp_path, monkeypatch, capsys):
    path = tmp_path / "invalid-version.recipe.yaml"
    _write_recipe(path, "Invalid version")
    path.write_text(
        path.read_text(encoding="utf-8") + 'min_r4_version: "not-a-version"\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    warning_check = Mock(return_value=[])
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_fail_on_recipe_warnings", warning_check)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    warning_check.assert_not_called()
    assert captured.out == ""
    assert "not-a-version" in captured.err
    assert "Traceback" not in captured.err


@pytest.mark.parametrize(
    ("prompt", "parameters", "key"),
    [
        (
            "Hello {{ optional }}",
            "parameters:\n  - key: optional\n    requirement: optional\n",
            "optional",
        ),
        ("Hello {{optional}}", "", "optional"),
        ("Hello {{  undeclared  }}", "", "undeclared"),
        ("Hello {{undeclared}}", "", "undeclared"),
    ],
    ids=["omitted-optional", "optional-no-spaces", "undeclared-spaces", "undeclared-no-spaces"],
)
def test_run_rejects_unresolved_prompt_placeholders_before_local_execution(
    tmp_path, monkeypatch, capsys, prompt, parameters, key
):
    path = tmp_path / "unresolved.recipe.yaml"
    path.write_text(
        f'version: "1.0.0"\ntitle: "Unresolved"\n{parameters}prompt: {json.dumps(prompt)}\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err == f"Error: unresolved recipe prompt placeholder(s): {key}\n"


def test_local_recipe_run_rejects_unresolved_instruction_parameters(tmp_path, monkeypatch, capsys):
    path = tmp_path / "unresolved-instructions.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Unresolved instructions"\n'
        'instructions: "Write for {{ audiance }}."\n'
        "parameters:\n"
        "  - key: audience\n"
        "    input_type: string\n"
        "    requirement: optional\n"
        "    default: reviewers\n"
        'prompt: "Say hello"\n',
        encoding="utf-8",
    )
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(_run_args(path))

    captured = capsys.readouterr()
    assert result == 1
    local_runner.assert_not_called()
    assert captured.out == ""
    assert captured.err == "Error: unresolved recipe instructions placeholder(s): audiance\n"


@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
def test_preview_renders_omitted_optional_instruction_parameter_empty(
    tmp_path, monkeypatch, capsys, as_json
):
    path = tmp_path / "missing-instruction-default.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Missing instruction default"\n'
        'instructions: "Before{{ audience }}After"\n'
        "parameters:\n"
        "  - key: audience\n"
        "    requirement: optional\n"
        'prompt: "Say hello"\n',
        encoding="utf-8",
    )
    args = _run_args(path)
    args.preview = True
    args.as_json = as_json
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert captured.err == ""
    assert "None" not in captured.out
    if as_json:
        assert json.loads(captured.out)["instructions"] == "BeforeAfter"
    else:
        assert "  Instructions: BeforeAfter\n" in captured.out

    args.preview = False
    assert (result, recipe_cli.RecipeCommand()._run(args)) == (0, 0)

    local_runner.assert_called_once()
    recipe, resolved_prompt, run_args = local_runner.call_args.args
    assert (recipe.instructions, resolved_prompt, run_args) == ("BeforeAfter", "Say hello", args)


@pytest.mark.parametrize(
    ("parameter", "values", "expected"),
    [
        (RecipeParameter("value", default="default"), {}, "default"),
        (RecipeParameter("value", input_type="boolean"), {"value": False}, "False"),
        (RecipeParameter("value", input_type="integer"), {"value": 0}, "0"),
        (RecipeParameter("value", input_type="float"), {"value": 0.0}, "0.0"),
        (RecipeParameter("value"), {"value": ""}, ""),
    ],
    ids=["default", "false", "zero", "zero-float", "empty-string"],
)
def test_instruction_parameters_render_like_prompt_parameters(parameter, values, expected):
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Instruction parameter parity",
        parameters=[parameter],
        instructions="Value: {{ value }}",
        prompt="Value: {{ value }}",
    )

    resolved_instructions = recipe_cli._resolve_recipe_instructions(recipe, values)

    assert resolved_instructions == recipe.resolve_prompt(values) == f"Value: {expected}"


def test_instruction_parameters_support_prompt_placeholder_keys():
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Instruction parameter key parity",
        parameters=[RecipeParameter("target-name")],
        instructions="Use {{ target-name }}",
        prompt="Use {{ target-name }}",
    )

    assert recipe_cli._resolve_recipe_instructions(recipe, {"target-name": "papers"}) == (
        recipe.resolve_prompt({"target-name": "papers"})
    )


def test_local_runner_rejects_unresolved_prompt_before_companion(monkeypatch, capsys):
    import r4.companion as companion_pkg

    companion = Mock()
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion)
    recipe = RecipeDefinition(version="1.0.0", title="Unresolved", prompt="Hello {{ missing }}")

    result = recipe_cli._run_local_recipe(recipe, "Hello {{ missing }}", Namespace())

    captured = capsys.readouterr()
    assert result == 1
    companion.assert_not_called()
    assert captured.out == ""
    assert captured.err == "Recipe execution failed: unresolved prompt placeholder(s): missing\n"


@pytest.mark.parametrize("as_json", [False, True], ids=["text", "json"])
@pytest.mark.parametrize("force", [False, True], ids=["default", "forced"])
def test_recipe_run_rejects_unknown_requested_tools(tmp_path, monkeypatch, capsys, as_json, force):
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    path = tmp_path / "unknown-tool.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Unknown tool"\nprompt: "Say hello"\n'
        "tools:\n  - file_read\n  - not_a_real_tool\n",
        encoding="utf-8",
    )
    companion = Mock()
    companion.send.return_value = "done"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr(client_module, "Client", Mock(return_value=Mock()))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion_class)
    monkeypatch.setattr(config_module, "get_config", lambda: SimpleNamespace(model=None))
    web_access = object()
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: web_access)
    get_tools = Mock(return_value=[{"name": "file_read"}])
    monkeypatch.setattr(tools_module, "get_builtin_tools", get_tools)
    # The existing security-warning gate has its own tests; isolate tool selection.
    monkeypatch.setattr(recipe_cli, "_fail_on_recipe_warnings_with_args", lambda *_args: False)

    result = recipe_cli._try_run_local_recipe(
        path, {}, force, Namespace(as_json=as_json, preview=False)
    )

    captured = capsys.readouterr()
    assert result == 1
    companion_class.assert_not_called()
    companion.send.assert_not_called()
    get_tools.assert_called_once_with(web_access=web_access)
    if as_json:
        assert json.loads(captured.out) == {
            "ok": False,
            "error": "Unknown tool: 'not_a_real_tool'",
        }
        assert captured.err == ""
    else:
        assert captured.out == (
            "Running local recipe: Unknown tool\n"
            "  Model: rivault-gpt-oss-static\n"
            "  Tools: file_read, not_a_real_tool\n"
        )
        assert captured.err == "Error: Unknown tool: 'not_a_real_tool'\n"


def test_local_runner_preserves_valid_requested_tool_order(monkeypatch):
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    companion = Mock()
    companion.send.return_value = "done"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr(client_module, "Client", Mock(return_value=Mock()))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion_class)
    monkeypatch.setattr(config_module, "get_config", lambda: SimpleNamespace(model=None))
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: None)
    tools = [{"name": "file_write"}, {"name": "file_read"}, {"name": "shell_exec"}]
    monkeypatch.setattr(tools_module, "get_builtin_tools", Mock(return_value=tools))
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Restricted tools",
        model="",
        prompt="Say hello",
        tools=["file_read", "file_write"],
    )

    result = recipe_cli._run_local_recipe(recipe, "Say hello", Namespace())

    assert result == 0
    companion.send.assert_called_once_with("Say hello", tools=tools[:2])


def test_forced_unknown_tool_json_keeps_stdout_structured(tmp_path, monkeypatch, capsys):
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    path = tmp_path / "forced-unknown-tool.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\ntitle: "Unknown tool"\nprompt: "Say hello"\n'
        "tools:\n  - file_read\n  - not_a_real_tool\n",
        encoding="utf-8",
    )
    companion = Mock()
    monkeypatch.setattr(client_module, "Client", Mock(return_value=Mock()))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr(config_module, "get_config", lambda: SimpleNamespace(model=None))
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: None)
    monkeypatch.setattr(
        tools_module, "get_builtin_tools", Mock(return_value=[{"name": "file_read"}])
    )

    result = recipe_cli._try_run_local_recipe(
        path, {}, True, Namespace(as_json=True, preview=False)
    )

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {
        "ok": False,
        "error": "Unknown tool: 'not_a_real_tool'",
    }
    assert "Unknown tool: 'not_a_real_tool'" in captured.err
    companion.send.assert_not_called()


def test_local_runner_preserves_fully_resolved_execution(monkeypatch, capsys):
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    config = SimpleNamespace(model=None)
    client = Mock()
    client_class = Mock(return_value=client)
    companion = Mock()
    companion.send.return_value = "done"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr(client_module, "Client", client_class)
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion_class)
    monkeypatch.setattr(config_module, "get_config", lambda: config)
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: None)
    monkeypatch.setattr(tools_module, "get_builtin_tools", lambda **_kwargs: [])
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Resolved",
        model="",
        instructions="",
        parameters=[RecipeParameter(key="name")],
        prompt="Hello {{ name }}",
    )

    result = recipe_cli._run_local_recipe(recipe, "Hello world", Namespace())

    captured = capsys.readouterr()
    assert result == 0
    client_class.assert_called_once_with(config=config)
    companion_class.assert_called_once_with(client, max_tool_rounds=20, permission_manager=ANY)
    companion.send.assert_called_once_with("Hello world", tools=[])
    assert "done" in captured.out
    assert captured.err == ""


def _local_recipe_permission_managers(monkeypatch) -> list:
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    managers = []

    def make_companion(_client, **kwargs):
        managers.append(kwargs["permission_manager"])
        companion = Mock()
        companion.send.return_value = "done"
        return companion

    monkeypatch.setattr(config_module, "get_config", lambda: SimpleNamespace(model=None))
    monkeypatch.setattr(client_module, "Client", Mock(return_value=Mock()))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", make_companion)
    monkeypatch.setattr(tools_module, "get_builtin_tools", lambda **_kwargs: [])
    monkeypatch.setattr(
        sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args, **_kwargs: Mock()
    )

    for yolo_mode in (True, False):
        recipe = RecipeDefinition(
            version="1.0.0",
            title="Permissioned",
            prompt="Say hello",
            yolo_mode=yolo_mode,
        )
        assert recipe_cli._run_local_recipe(recipe, "Say hello", Namespace()) == 0
    return managers


def test_local_recipe_wires_declared_permission_mode(monkeypatch):
    from r4.companion.permissions import PermissionManager, PermissionMode

    trusted, interactive = _local_recipe_permission_managers(monkeypatch)
    assert isinstance(trusted, PermissionManager)
    assert trusted.mode is PermissionMode.TRUST
    protected = trusted.decide("research_loop_decide", {})
    assert (protected.behavior, protected.source) == ("ask", "never_auto")

    assert isinstance(interactive, PermissionManager)
    assert interactive.mode is PermissionMode.ASK_ALWAYS
    answers = iter(("yes", "no"))
    monkeypatch.setattr("builtins.input", lambda _prompt: next(answers))
    assert interactive.check("file_read", {}) is True
    assert interactive.check("file_read", {}) is False


def test_local_recipe_run_passes_recipe_instructions_as_system_context(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "instructed.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Instructed"\n'
        'instructions: "Cite every source."\n'
        "parameters:\n"
        "  - key: name\n"
        "    input_type: string\n"
        "    requirement: required\n"
        'prompt: "Hello {{ name }}"\n',
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["name=world"]
    companion = Mock()
    companion.send.return_value = "done"
    monkeypatch.setattr("r4.config.get_config", Mock(return_value=SimpleNamespace(model=None)))
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr("r4.companion.tools.get_builtin_tools", Mock(return_value=[]))
    monkeypatch.setattr("r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock(return_value=None))
    monkeypatch.setattr(recipe_cli, "_fail_on_recipe_warnings", Mock(return_value=False))

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert result == 0
    companion.send.assert_called_once_with(
        "Hello world", tools=[], extra_system="Cite every source."
    )
    assert "done" in captured.out
    assert captured.err == ""


def test_local_recipe_run_resolves_instruction_parameters(tmp_path, monkeypatch):
    path = tmp_path / "parameterized-instructions.recipe.yaml"
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Parameterized instructions"\n'
        'instructions: "For {{audience}}, preserve citations; write for {{ audience }}."\n'
        "parameters:\n"
        "  - key: audience\n"
        "    input_type: string\n"
        "    requirement: required\n"
        'prompt: "Greet {{ audience }}."\n',
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["audience=reviewers"]
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    assert result == 0
    local_runner.assert_called_once()
    recipe, resolved_prompt, run_args = local_runner.call_args.args
    assert recipe.instructions == "For reviewers, preserve citations; write for reviewers."
    assert resolved_prompt == "Greet reviewers."
    assert run_args is args


def test_local_runner_uses_recipe_max_iterations_as_tool_round_limit(monkeypatch):
    import r4._cli.sandbox_prompt as sandbox_prompt
    import r4.client as client_module
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module

    client = Mock()
    companion = Mock()
    companion.send.return_value = "done"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr(client_module, "Client", Mock(return_value=client))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion_class)
    monkeypatch.setattr(config_module, "get_config", lambda: SimpleNamespace(model=None))
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: None)
    monkeypatch.setattr(tools_module, "get_builtin_tools", lambda **_kwargs: [])
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Limited",
        model="",
        prompt="Say hello",
        max_iterations=7,
    )

    result = recipe_cli._run_local_recipe(recipe, "Say hello", Namespace())

    assert result == 0
    companion_class.assert_called_once_with(client, max_tool_rounds=7, permission_manager=ANY)


def test_local_recipe_run_uses_the_recipe_model(monkeypatch):
    import r4.companion as companion_pkg
    import r4.companion.tools as tools_module
    import r4.config as config_module
    from r4._cli import sandbox_prompt
    from r4.client import Client

    client = Mock(spec=Client)
    companion = Mock()
    companion.send.return_value = "done"
    companion_class = Mock(return_value=companion)
    monkeypatch.setattr("r4.client.Client", Mock(return_value=client))
    monkeypatch.setattr(companion_pkg, "ResearchCompanion", companion_class)
    monkeypatch.setattr(
        config_module, "get_config", lambda: SimpleNamespace(model="client-default")
    )
    monkeypatch.setattr(sandbox_prompt, "cli_agent_sandbox_and_web", lambda *_args: None)
    monkeypatch.setattr(tools_module, "get_builtin_tools", lambda **_kwargs: [])
    recipe = RecipeDefinition(
        version="1.0.0",
        title="Modelled",
        model="recipe-model",
        prompt="Say hello",
        max_iterations=7,
    )

    result = recipe_cli._run_local_recipe(recipe, "Say hello", Namespace())

    assert result == 0
    companion_class.assert_called_once_with(
        client, max_tool_rounds=7, model="recipe-model", permission_manager=ANY
    )


def test_run_coerces_typed_params_before_validation_and_prompt_resolution(tmp_path, monkeypatch):
    path = tmp_path / "typed.recipe.yaml"
    path.write_text(
        """version: "1.0.0"
title: "Typed recipe"
parameters:
  - key: count
    input_type: integer
    requirement: required
  - key: ratio
    input_type: float
    requirement: required
  - key: enabled
    input_type: boolean
    requirement: required
  - key: label
    input_type: string
    requirement: required
  - key: empty
    input_type: string
    requirement: optional
prompt: "count={{ count }} ratio={{ ratio }} enabled={{ enabled }} label={{ label }}"
""",
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["count=3", "ratio=2.5", "enabled=false", "label=hello=world", "empty="]
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    validated_values = {}
    original_validate_params = RecipeDefinition.validate_params

    def capture_validate_params(recipe, values):
        validated_values.update(values)
        return original_validate_params(recipe, values)

    monkeypatch.setattr(RecipeDefinition, "validate_params", capture_validate_params)

    result = recipe_cli.RecipeCommand()._run(args)

    assert result == 0
    assert validated_values == {
        "count": 3,
        "ratio": 2.5,
        "enabled": False,
        "label": "hello=world",
        "empty": "",
    }
    assert type(validated_values["count"]) is int
    assert type(validated_values["ratio"]) is float
    assert type(validated_values["enabled"]) is bool
    assert type(validated_values["label"]) is str
    local_runner.assert_called_once()
    assert local_runner.call_args.args[1] == ("count=3 ratio=2.5 enabled=False label=hello=world")


def test_run_invalid_typed_param_keeps_parameter_error_and_skips_runner(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "invalid-typed.recipe.yaml"
    path.write_text(
        """version: "1.0.0"
title: "Invalid typed recipe"
parameters:
  - key: count
    input_type: integer
    requirement: required
prompt: "count={{ count }}"
""",
        encoding="utf-8",
    )
    args = _run_args(path)
    args.param = ["count=not-an-integer"]
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)

    result = recipe_cli.RecipeCommand()._run(args)

    captured = capsys.readouterr()
    assert result == 1
    assert "Parameter errors:\n  - Parameter 'count' expected integer, got str\n" in captured.out
    assert captured.err == ""
    local_runner.assert_not_called()


def _write_inspection_recipe(path: Path) -> None:
    path.write_text(
        """version: "1.2.3"
title: "Inspection recipe"
description: "Inspect papers without running the recipe"
instructions: |-
  Follow every step.
  Keep the full instructions.
prompt: |-
  Inspect {{ input_dir }}.
  Use at most {{ max_papers }} papers.
model: "example-model"
min_r4_version: "0.5.0"
max_iterations: 7
yolo_mode: true
tools:
  - file_read
  - file_write
parameters:
  - key: input_dir
    input_type: string
    requirement: required
    description: "Directory containing papers"
  - key: max_papers
    input_type: integer
    requirement: optional
    default: 10
    description: "Maximum number of papers"
  - key: threshold
    input_type: float
    requirement: optional
    default: 0.75
    description: "Minimum acceptance score"
  - key: include_appendix
    input_type: boolean
    requirement: optional
    default: false
    description: "Include the appendix"
""",
        encoding="utf-8",
    )


def _expected_inspection_record(path: Path) -> dict:
    return {
        "version": "1.2.3",
        "title": "Inspection recipe",
        "description": "Inspect papers without running the recipe",
        "instructions": "Follow every step.\nKeep the full instructions.",
        "model": "example-model",
        "parameters": [
            {
                "key": "input_dir",
                "input_type": "string",
                "requirement": "required",
                "default": None,
                "description": "Directory containing papers",
            },
            {
                "key": "max_papers",
                "input_type": "integer",
                "requirement": "optional",
                "default": 10,
                "description": "Maximum number of papers",
            },
            {
                "key": "threshold",
                "input_type": "float",
                "requirement": "optional",
                "default": 0.75,
                "description": "Minimum acceptance score",
            },
            {
                "key": "include_appendix",
                "input_type": "boolean",
                "requirement": "optional",
                "default": False,
                "description": "Include the appendix",
            },
        ],
        "tools": ["file_read", "file_write"],
        "prompt": "Inspect {{ input_dir }}.\nUse at most {{ max_papers }} papers.",
        "min_r4_version": "0.5.0",
        "max_iterations": 7,
        "yolo_mode": True,
        "source_path": str(path),
    }


def _assert_inspection_text(output: str, path: Path) -> None:
    expected_fragments = (
        "Title: Inspection recipe\n",
        f"Source path: {path}\n",
        "Model: example-model\n",
        "Minimum R4 version: 0.5.0\n",
        "Max iterations: 7\n",
        "YOLO mode: true\n",
        "  - file_read\n  - file_write\n",
        "Type: integer\n    Requirement: optional\n    Default: 10\n",
        "Type: boolean\n    Requirement: optional\n    Default: false\n",
        "Description: Directory containing papers\n",
        "Instructions:\nFollow every step.\nKeep the full instructions.\n"
        "Prompt:\nInspect {{ input_dir }}.\nUse at most {{ max_papers }} papers.\n",
    )
    assert all(fragment in output for fragment in expected_fragments)


def test_show_displays_one_local_recipe_as_json(tmp_path, monkeypatch, capsys):
    path = tmp_path / "inspection.recipe.yaml"
    _write_inspection_recipe(path)
    local_runner = Mock(return_value=0)
    local_runner_entry = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    monkeypatch.setattr(recipe_cli, "_try_run_local_recipe", local_runner_entry)
    command = recipe_cli.RecipeCommand()
    parser = ArgumentParser()
    command.register(parser.add_subparsers())

    result = command.handle(parser.parse_args(["recipe", "show", str(path), "--json"]))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    assert json.loads(captured.out) == _expected_inspection_record(path)

    text_result = command.handle(parser.parse_args(["recipe", "show", str(path)]))

    text = capsys.readouterr()
    assert text_result == 0
    assert text.err == ""
    _assert_inspection_text(text.out, path)
    local_runner.assert_not_called()
    local_runner_entry.assert_not_called()


def test_list_discovers_valid_local_recipes_below_current_directory(tmp_path, monkeypatch, capsys):
    recipe_path = tmp_path / "nested" / "valid.recipe.yaml"
    _write_recipe(recipe_path, "Nested recipe", "A local recipe")
    (tmp_path / "invalid.recipe.yaml").write_text("- not\n- a mapping\n", encoding="utf-8")
    _write_recipe(tmp_path / "ignored.yaml", "Ignored recipe")
    monkeypatch.chdir(tmp_path)

    result = recipe_cli.RecipeCommand()._list(Namespace(as_json=False, path=None))

    captured = capsys.readouterr()
    assert (result, captured.err) == (0, "")
    assert "Local recipes:" in captured.out
    assert "Nested recipe (v1.0.0)" in captured.out
    assert str(recipe_path) in captured.out
    assert "A local recipe" in captured.out
    assert "Ignored recipe" not in captured.out
    assert "invalid.recipe.yaml" not in captured.out
    assert "UMRS" not in captured.out


def test_list_repeatable_path_options_select_explicit_roots(tmp_path, monkeypatch, capsys):
    from argparse import ArgumentParser

    first = tmp_path / "first"
    second = tmp_path / "second"
    first_recipe = first / "first.recipe.yaml"
    second_recipe = second / "second.recipe.yaml"
    _write_recipe(first_recipe, "First recipe")
    _write_recipe(second_recipe, "Second recipe")
    _write_recipe(tmp_path / "current.recipe.yaml", "Current directory recipe")
    monkeypatch.chdir(tmp_path)
    parser = ArgumentParser()
    recipe_cli.RecipeCommand().register(parser.add_subparsers())
    args = parser.parse_args(["recipe", "list", "--path", str(second), "--path", str(first)])

    result = recipe_cli.RecipeCommand().handle(args)

    captured = capsys.readouterr()
    assert result == 0
    assert str(first_recipe) in captured.out
    assert str(second_recipe) in captured.out
    assert "Current directory recipe" not in captured.out
    assert captured.out.index("First recipe") < captured.out.index("Second recipe")


def test_list_json_emits_deterministic_local_recipe_records(tmp_path, monkeypatch, capsys):
    zulu = tmp_path / "z.recipe.yaml"
    alpha = tmp_path / "nested" / "a.recipe.yaml"
    _write_recipe(zulu, "Zulu", "Last by title")
    _write_recipe(alpha, "Alpha", "First by title")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(recipe_cli, "builtin_recipe_dir", lambda: tmp_path / "no-builtins")
    expected = [
        {
            "title": "Alpha",
            "version": "1.0.0",
            "description": "First by title",
            "source_path": str(alpha),
            "parameters": [],
        },
        {
            "title": "Zulu",
            "version": "1.0.0",
            "description": "Last by title",
            "source_path": str(zulu),
            "parameters": [],
        },
    ]

    result = recipe_cli.RecipeCommand()._list(Namespace(as_json=True, path=None))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.out == json.dumps(expected, indent=2) + "\n"
    assert json.loads(captured.out) == expected
    assert captured.err == ""


def test_list_reports_empty_local_result_in_text_and_json(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(recipe_cli, "builtin_recipe_dir", lambda: tmp_path / "no-builtins")
    command = recipe_cli.RecipeCommand()

    assert command._list(Namespace(as_json=False, path=None)) == 0
    text = capsys.readouterr()
    assert text.out == "No local recipes found.\n"
    assert "UMRS" not in text.out
    assert text.err == ""

    assert command._list(Namespace(as_json=True, path=None)) == 0
    empty_json = capsys.readouterr()
    assert empty_json.out == "[]\n"
    assert empty_json.err == ""
