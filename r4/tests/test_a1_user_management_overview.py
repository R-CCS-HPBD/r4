"""A1/D-12: user onboarding distinguishes platform registration from local setup."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_OVERVIEW = _REPO_ROOT / "docs" / "user-manual" / "user-management-overview.md"
_CLI_REFERENCE = _REPO_ROOT / "docs" / "user-manual" / "13-cli-reference.md"


def test_user_steps_register_platform_project() -> None:
    overview = _OVERVIEW.read_text(encoding="utf-8")
    cli_reference = _CLI_REFERENCE.read_text(encoding="utf-8")

    assert "`r4 project register PROJECT_ID --name NAME`" in overview
    assert "r4 project register PROJECT_ID [--name NAME]" in cli_reference
    for document in (overview, cli_reference):
        normalized = " ".join(document.split())
        assert "creates the project on the connected platform" in normalized
        assert "makes the signed-in user its owner" in normalized
        # `create` has no `--register` flag; the documents must not name one.
        assert "`r4 project create` only creates local client configuration" in normalized
        assert "without `--register`" not in normalized

    assert "[details](13-cli-reference.md#projects-r4-project)" in overview
