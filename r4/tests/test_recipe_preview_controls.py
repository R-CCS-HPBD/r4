"""Execution-control coverage for side-effect-free local recipe previews."""

import json
from argparse import Namespace
from unittest.mock import Mock

import pytest

from r4._cli import recipe as recipe_cli


def _write_recipe(path, controls=""):
    path.write_text(
        'version: "1.0.0"\n'
        'title: "Controlled preview"\n'
        'model: "preview-model"\n'
        'instructions: "Follow the plan."\n'
        f"{controls}"
        "tools:\n"
        "  - file_read\n"
        'prompt: "Inspect the input."\n',
        encoding="utf-8",
    )


def _preview_args(path, as_json):
    return Namespace(
        file=str(path),
        param=[],
        params_file=None,
        force=False,
        preview=True,
        as_json=as_json,
    )


def _execution_mocks(monkeypatch):
    mocks = SimpleExecutionMocks()
    monkeypatch.setattr(recipe_cli, "_run_local_recipe", mocks.local_runner)
    monkeypatch.setattr("r4.client.Client", mocks.client)
    monkeypatch.setattr("r4.companion.ResearchCompanion", mocks.companion)
    return mocks


class SimpleExecutionMocks:
    """Keep the three execution boundaries together for preview assertions."""

    def __init__(self):
        self.local_runner = Mock(return_value=0)
        self.client = Mock()
        self.companion = Mock()

    def assert_not_used(self):
        self.local_runner.assert_not_called()
        self.client.assert_not_called()
        self.companion.assert_not_called()


def test_json_preview_has_exact_non_default_execution_controls(tmp_path, monkeypatch, capsys):
    path = tmp_path / "controlled.recipe.yaml"
    _write_recipe(path, "max_iterations: 4\nyolo_mode: true\n")
    mocks = _execution_mocks(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_preview_args(path, as_json=True))

    captured = capsys.readouterr()
    expected = {
        "status": "preview",
        "title": "Controlled preview",
        "model": "preview-model",
        "max_iterations": 4,
        "yolo_mode": True,
        "instructions": "Follow the plan.",
        "tools": ["file_read"],
        "prompt": "Inspect the input.",
    }
    assert result == 0
    assert captured.out == json.dumps(expected) + "\n"
    assert isinstance(json.loads(captured.out)["max_iterations"], int)
    assert isinstance(json.loads(captured.out)["yolo_mode"], bool)
    assert captured.err == ""
    mocks.assert_not_used()


@pytest.mark.parametrize(
    ("controls", "max_iterations", "yolo_mode"),
    [("", 20, "false"), ("max_iterations: 4\nyolo_mode: true\n", 4, "true")],
    ids=["defaults", "non-defaults"],
)
def test_human_preview_shows_effective_execution_controls(
    tmp_path, monkeypatch, capsys, controls, max_iterations, yolo_mode
):
    path = tmp_path / "controlled.recipe.yaml"
    _write_recipe(path, controls)
    mocks = _execution_mocks(monkeypatch)

    result = recipe_cli.RecipeCommand()._run(_preview_args(path, as_json=False))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.out == (
        "Preview local recipe: Controlled preview\n"
        "  Model: preview-model\n"
        f"  Max iterations: {max_iterations}\n"
        f"  YOLO mode: {yolo_mode}\n"
        "  Instructions: Follow the plan.\n"
        "  Tools: file_read\n"
        "Resolved prompt:\n"
        "Inspect the input.\n"
    )
    assert captured.err == ""
    mocks.assert_not_used()
