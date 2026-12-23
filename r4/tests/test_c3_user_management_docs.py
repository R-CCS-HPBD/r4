"""Keep the user-management submission status aligned with the R4 CLI."""

from pathlib import Path

_CHAPTER = Path(__file__).resolve().parents[2] / "docs" / "user-manual" / "20-user-management.md"


def test_user_management_describes_current_r4_assisted_submission() -> None:
    chapter = _CHAPTER.read_text(encoding="utf-8")
    ownership = chapter.split("## UMRS and R4 ownership", 1)[1].split("## Admin CLI", 1)[0]
    submission = " ".join(ownership.split())

    assert "until C3" not in submission
    assert "C3, which is not yet implemented" not in submission
    required = (
        "`user_account`",
        "`r4 workflow trigger`",
        "`--site SITE`",
        "signed run intent",
        "terminal confirmation",
        "`hpcaccess.signature_required`",
        "standalone `umrs workflow run`",
        "is not this R4-assisted",
        "does not yet submit through a person's own HPC account",
        "(09-workflows-jobs.md#triggering-a-workflow)",
        "(31-own-hpc-accounts.md#317-run-work)",
    )
    assert all(fragment in submission for fragment in required)
