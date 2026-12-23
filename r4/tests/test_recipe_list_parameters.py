"""Regression tests for parameter metadata in JSON recipe listings."""

import json
from argparse import Namespace

from r4._cli import recipe as recipe_cli


def test_json_list_includes_parameter_metadata(tmp_path, capsys):
    (tmp_path / "typed.recipe.yaml").write_text(
        """version: "1.0.0"
title: "Typed recipe"
description: "A recipe with declared inputs"
instructions: "Keep these instructions private"
prompt: "Use {{ input_dir }} and {{ max_papers }}"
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
  - key: include_appendix
    input_type: boolean
    requirement: optional
    default: false
    description: "Include the appendix"
tools:
  - file_read
yolo_mode: true
""",
        encoding="utf-8",
    )
    (tmp_path / "empty.recipe.yaml").write_text(
        """version: "1.0.0"
title: "Empty recipe"
description: "A recipe without declared inputs"
prompt: "Say hello"
""",
        encoding="utf-8",
    )

    result = recipe_cli.RecipeCommand()._list(Namespace(as_json=True, path=[str(tmp_path)]))

    captured = capsys.readouterr()
    assert result == 0
    assert captured.err == ""
    records = json.loads(captured.out)
    assert len(records) == 2
    by_title = {record["title"]: record for record in records}
    assert by_title["Empty recipe"]["parameters"] == []

    typed = by_title["Typed recipe"]
    assert set(typed) == {"title", "version", "description", "source_path", "parameters"}
    assert typed["parameters"] == [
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
            "key": "include_appendix",
            "input_type": "boolean",
            "requirement": "optional",
            "default": False,
            "description": "Include the appendix",
        },
    ]
