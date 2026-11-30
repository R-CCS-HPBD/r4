"""The documentation workflow must select the venv it just populated (2026-11-19).

Step-level ``env`` values do not expand ``$RUNNER_TEMP`` or ``$PATH`` in Bash.
Run 44523222862 therefore used a raw ``python3`` without ``markdown_it`` after a
successful install.  ``DOCS_VERCEL_WORKFLOW`` permits a read-only fail-before
run against an archived workflow; normal test runs always read the tracked file.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WORKFLOW = ROOT / ".github" / "workflows" / "docs-vercel.yaml"
WORKFLOW = Path(os.environ.get("DOCS_VERCEL_WORKFLOW", DEFAULT_WORKFLOW))
VENV_PYTHON = '"$RUNNER_TEMP/r4-manual-venv/bin/python3"'
DOC_COMMANDS = (
    "website/build_manual.py",
    'website/validate_manual.py "$output/static"',
    "website/slides/validate_r4_function_catalogue.py",
)
INSTALL = (
    '          "$RUNNER_TEMP/r4-manual-venv/bin/pip" install '
    "markdown-it-py==4.2.0 python-pptx==1.0.2"
)
SMOKE = (
    f"          {VENV_PYTHON} -c "
    "'import markdown_it, pptx; print(\"manual build dependency imports OK\")'"
)


def _text() -> str:
    return WORKFLOW.read_text(encoding="utf-8")


@pytest.mark.parametrize("command", DOC_COMMANDS)
def test_documentation_python_uses_explicit_venv(command: str) -> None:
    # `-B` (no bytecode, #925) is allowed; the interpreter must stay the venv's.
    text = _text()
    for flag in ("", "-B "):
        assert f"          python3 {flag}{command}" not in text
    assert any(f"          {VENV_PYTHON} {flag}{command}" in text for flag in ("", "-B "))


def test_dependency_install_smoke_uses_same_venv() -> None:
    lines = _text().splitlines()
    assert SMOKE in lines
    install_at = lines.index(INSTALL)
    smoke_at = lines.index(SMOKE)
    npm_at = lines.index(
        '          npm install --prefix "$RUNNER_TEMP/r4-slide-deps" pptxgenjs@4.0.1'
    )
    assert install_at < smoke_at < npm_at


def test_no_literal_venv_path_override() -> None:
    assert 'PATH: "$RUNNER_TEMP/r4-manual-venv/bin:$PATH"' not in _text()


def test_no_step_env_value_uses_runner_temp() -> None:
    # Run 44684305922: `NODE_PATH: "$RUNNER_TEMP/..."` in a step `env:` reached
    # node unexpanded, so `require("pptxgenjs")` failed. Any step env value that
    # names $RUNNER_TEMP is that bug; set it with `export` inside `run:`.
    for job in yaml.safe_load(_text())["jobs"].values():
        for step in job.get("steps", []):
            for key, value in (step.get("env") or {}).items():
                assert "$RUNNER_TEMP" not in str(value), f"{step.get('name')}: {key}"
    assert 'export NODE_PATH="$RUNNER_TEMP/r4-slide-deps/node_modules"' in _text()


def test_system_document_tools_are_preinstalled_on_self_hosted_runners() -> None:
    workflow = yaml.safe_load(_text())
    steps = workflow["jobs"]["build"]["steps"]
    apt = next(step for step in steps if "sudo apt-get" in step.get("run", ""))
    assert apt["if"] == "vars.CI_RUNS_ON == ''"
    check = next(
        step
        for step in steps
        if step.get("name") == "Check system document tools (self-hosted only)"
    )
    assert check["if"] == "vars.CI_RUNS_ON != ''"
    assert "command -v soffice" in check["run"]
    assert "command -v pdfinfo" in check["run"]


def test_yaml_parses_and_conditions_do_not_read_secrets() -> None:
    document = yaml.safe_load(_text())
    jobs = document["jobs"].values()
    conditions = [job.get("if", "") for job in jobs]
    conditions += [
        step.get("if", "") for job in document["jobs"].values() for step in job.get("steps", [])
    ]
    assert all("secrets." not in str(condition) for condition in conditions)
