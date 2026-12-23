"""Keep the native workflow result-manifest commands in the user manual."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CLI_REFERENCE = _REPO_ROOT / "docs" / "user-manual" / "13-cli-reference.md"
_WORKFLOW_MANUAL = _REPO_ROOT / "docs" / "user-manual" / "09-workflows-jobs.md"


def test_cli_reference_lists_native_result_manifest_commands() -> None:
    cli_reference = _CLI_REFERENCE.read_text(encoding="utf-8")
    workflow_manual = _WORKFLOW_MANUAL.read_text(encoding="utf-8")

    for command in (
        "r4 workflow manifest EXEC_ID [--json]",
        "r4 workflow outputs EXEC_ID [--json]",
        "r4 workflow results EXEC_ID [--json] [--download DIR]",
    ):
        assert command in cli_reference
        assert command in workflow_manual

    assert "server-built native-file" in workflow_manual
    assert "recorded `bucket` and `key`" in workflow_manual
    assert "results --download" in workflow_manual
    assert "downloads each listed output" in workflow_manual
