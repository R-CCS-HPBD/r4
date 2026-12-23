"""ADR-128 D-1: workflow job types name mini-RiVault's model sandbox."""

from pathlib import Path

_MANUAL = Path(__file__).resolve().parents[2] / "docs/user-manual/09-workflows-jobs.md"


def test_workflow_job_names_model_sandbox() -> None:
    document = _MANUAL.read_text(encoding="utf-8")
    endpoint_provision_row = next(
        line for line in document.splitlines() if line.startswith("| `endpoint_provision` |")
    )

    assert endpoint_provision_row == (
        "| `endpoint_provision` | Provision a model endpoint in the mini-RiVault model sandbox |"
    )
