"""D-12/A1: current user documentation assigns platform ownership to UMRS."""

from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_TOY_WORKFLOW = _ROOT / "docs" / "examples" / "toy-project-workflow.md"
_ENV_VARS = _ROOT / "docs" / "user-manual" / "appendix-b-env-vars.md"


def test_current_docs_name_umrs_as_the_platform() -> None:
    toy_workflow = _TOY_WORKFLOW.read_text(encoding="utf-8")
    introduction = toy_workflow.split("\n\n")[1]
    env_vars = _ENV_VARS.read_text(encoding="utf-8")
    prompt_hygiene_row = next(
        line
        for line in env_vars.splitlines()
        if line.startswith("| `R4_COMPANION_PROMPT_HYGIENE` |")
    )

    assert "R4's client workflow over the UMRS knowledge service" in introduction
    assert "server-side knowledge capability" in introduction
    assert "no UMRS platform is reachable" in prompt_hygiene_row
    assert "R4 knowledge platform" not in toy_workflow
    assert "no R4 platform is reachable" not in env_vars
