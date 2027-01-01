"""JSON contracts for recipe setup failures and local execution results."""

import json
from argparse import ArgumentParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from r4._cli import recipe as recipe_cli
from r4.errors import R4Error


def _write_recipe(path: Path, contents: str = 'prompt: "Say hello"\n') -> None:
    path.write_text(f'version: "1.0.0"\ntitle: "JSON errors"\n{contents}', encoding="utf-8")


def _run_cli(path: Path, *options: str) -> int:
    parser = ArgumentParser()
    command = recipe_cli.RecipeCommand()
    command.register(parser.add_subparsers())
    args = parser.parse_args(["recipe", "run", str(path), *options])
    return command.handle(args)


def _block_local_runner(monkeypatch) -> Mock:
    local_runner = Mock(return_value=0)
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", local_runner)
    return local_runner


def _mock_local_companion(monkeypatch, companion: Mock) -> None:
    """Keep the real local runner while replacing model and host access."""
    monkeypatch.setattr(
        "r4.config.get_config", Mock(return_value=SimpleNamespace(model="test-model"))
    )
    monkeypatch.setattr("r4.client.Client", Mock())
    monkeypatch.setattr("r4.companion.ResearchCompanion", Mock(return_value=companion))
    monkeypatch.setattr("r4.companion.tools.get_builtin_tools", Mock(return_value=[]))
    monkeypatch.setattr(
        "r4._cli.sandbox_prompt.cli_agent_sandbox_and_web", Mock(return_value=Mock())
    )


def _assert_json_error(result: int, captured, expected_error: str) -> None:
    assert result == 1
    payload = json.loads(captured.out)
    assert payload == {"ok": False, "error": expected_error}
    assert captured.out == json.dumps(payload, indent=2) + "\n"
    assert captured.err == ""


def test_missing_file_emits_json(tmp_path, monkeypatch, capsys):
    path = tmp_path / "missing.yaml"
    local_runner = _block_local_runner(monkeypatch)

    result = _run_cli(path, "--json")

    local_runner.assert_not_called()
    _assert_json_error(result, capsys.readouterr(), f"File not found: {path}")


def test_malformed_param_emits_json_without_starting_local_runner(tmp_path, monkeypatch, capsys):
    path = tmp_path / "recipe.yaml"
    _write_recipe(path)
    local_runner = _block_local_runner(monkeypatch)

    result = _run_cli(path, "--param", "malformed", "--json")

    local_runner.assert_not_called()
    _assert_json_error(
        result,
        capsys.readouterr(),
        "Invalid --param 'malformed': expected KEY=VALUE with a non-empty key",
    )


def test_malformed_params_file_emits_json_without_starting_local_runner(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "recipe.yaml"
    params_path = tmp_path / "params.json"
    _write_recipe(path)
    params_path.write_text("{not json", encoding="utf-8")
    local_runner = _block_local_runner(monkeypatch)

    result = _run_cli(path, "--params-file", str(params_path), "--json")

    local_runner.assert_not_called()
    captured = capsys.readouterr()
    assert result == 1
    payload = json.loads(captured.out)
    assert payload["ok"] is False
    assert payload["error"].startswith(f"Invalid JSON in parameters file {params_path}:")
    assert captured.out == json.dumps(payload, indent=2) + "\n"
    assert captured.err == ""


def test_unsupported_execution_emits_json_without_starting_local_runner(
    tmp_path, monkeypatch, capsys
):
    path = tmp_path / "unsupported.yaml"
    _write_recipe(path)
    local_runner = _block_local_runner(monkeypatch)
    monkeypatch.setattr(recipe_cli, "_load_recipe_for_run", Mock(return_value=(None, -1)))

    result = _run_cli(path, "--json")

    local_runner.assert_not_called()
    _assert_json_error(
        result,
        capsys.readouterr(),
        f"unsupported recipe execution for {path}: "
        "no executable local implementation is available, and remote UMRS "
        "execution is not implemented; no local or remote implementation ran "
        "and nothing was submitted.",
    )


def test_recipe_load_error_emits_json_without_starting_local_runner(tmp_path, monkeypatch, capsys):
    path = tmp_path / "malformed.yaml"
    _write_recipe(path)
    local_runner = _block_local_runner(monkeypatch)
    monkeypatch.setattr("r4.recipes.load_recipe", Mock(side_effect=ValueError("bad recipe")))

    result = _run_cli(path, "--json")

    local_runner.assert_not_called()
    _assert_json_error(result, capsys.readouterr(), "bad recipe")


@pytest.mark.parametrize("options", [(), ("--json",)])
@pytest.mark.parametrize(
    "load_error",
    [
        OSError("read failed"),
        UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte"),
    ],
)
def test_recipe_run_reports_read_failures_without_traceback(
    tmp_path, monkeypatch, capsys, options, load_error
):
    path = tmp_path / "unreadable.yaml"
    _write_recipe(path)
    local_runner = _block_local_runner(monkeypatch)
    monkeypatch.setattr("r4.recipes.load_recipe", Mock(side_effect=load_error))

    result = _run_cli(path, *options)

    captured = capsys.readouterr()
    local_runner.assert_not_called()
    assert result == 1
    assert "Traceback" not in captured.out + captured.err
    if options:
        _assert_json_error(result, captured, str(load_error))
    else:
        assert captured.out == ""
        assert captured.err == f"Error: {load_error}\n"


@pytest.mark.parametrize(
    ("contents", "options", "expected_error"),
    [
        (
            'prompt: "Say hello"\nmin_r4_version: "not-a-version"\n',
            (),
            "Invalid recipe min_r4_version 'not-a-version': expected a valid version",
        ),
        (
            'prompt: "Say hello"\nmin_r4_version: "99.0.0"\n',
            (),
            "Recipe requires R4 >= 99.0.0, but the running client is R4 2.1.0",
        ),
        (
            'parameters:\n  - key: count\n    input_type: integer\nprompt: "count={{ count }}"\n',
            ("--param", "count=invalid"),
            "Parameter errors: Parameter 'count' expected integer, got str",
        ),
        (
            'prompt: "Hello {{ missing }}"\n',
            (),
            "unresolved recipe prompt placeholder(s): missing",
        ),
    ],
    ids=["invalid-version", "incompatible-version", "invalid-parameter", "unresolved-prompt"],
)
def test_validation_failures_emit_json_without_starting_local_runner(
    tmp_path, monkeypatch, capsys, contents, options, expected_error
):
    path = tmp_path / "invalid.yaml"
    _write_recipe(path, contents)
    local_runner = _block_local_runner(monkeypatch)
    monkeypatch.setattr("r4.__version__", "2.1.0")

    result = _run_cli(path, *options, "--json")

    local_runner.assert_not_called()
    _assert_json_error(result, capsys.readouterr(), expected_error)


def test_security_warnings_emit_json_without_starting_local_runner(tmp_path, monkeypatch, capsys):
    path = tmp_path / "warning.yaml"
    _write_recipe(path)
    local_runner = _block_local_runner(monkeypatch)
    monkeypatch.setattr("r4.recipes.scan_recipe", Mock(return_value=["unsafe recipe"]))

    result = _run_cli(path, "--json")

    local_runner.assert_not_called()
    _assert_json_error(result, capsys.readouterr(), "1 security warning(s): unsafe recipe")


def test_recipe_run_json_reports_successful_run(tmp_path, monkeypatch, capsys):
    path = tmp_path / "successful.yaml"
    _write_recipe(path, 'model: "test-model"\nprompt: "Say hello"\n')
    companion = Mock()
    companion.send.return_value = "Companion result"
    _mock_local_companion(monkeypatch, companion)

    result = _run_cli(path, "--json")

    captured = capsys.readouterr()
    expected = {
        "status": "completed",
        "title": "JSON errors",
        "model": "test-model",
        "result": "Companion result",
    }
    assert result == 0
    assert captured.out == json.dumps(expected) + "\n"
    assert captured.err == ""
    companion.send.assert_called_once_with("Say hello", tools=[])


def test_recipe_run_json_reports_execution_error(tmp_path, monkeypatch, capsys):
    path = tmp_path / "execution-error.yaml"
    _write_recipe(path)
    companion = Mock()
    companion.send.side_effect = R4Error("companion unavailable")
    _mock_local_companion(monkeypatch, companion)

    result = _run_cli(path, "--json")

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {"ok": False, "error": "companion unavailable"}
    assert "completed" not in captured.out
    assert captured.err == ""
