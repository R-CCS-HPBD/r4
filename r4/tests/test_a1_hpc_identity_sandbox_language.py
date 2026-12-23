"""ADR-128 D-1: HPC identity delegation names the model sandbox."""

from pathlib import Path

_RUNBOOK = Path(__file__).resolve().parents[2] / "docs/admin/operations/PER_USER_SSH_DELEGATION.md"


def test_platform_model_serving_names_mini_rivault() -> None:
    document = _RUNBOOK.read_text(encoding="utf-8")
    normalized = " ".join(document.split())

    assert (
        "- the platform identity is reserved for platform/model-serving lanes, "
        "with model-serving lanes running in the mini-RiVault model sandbox;"
    ) in normalized
    assert (
        "Endpoint/serving, relay, tunnel, janitor and health lanes do not become "
        "user work. They retain their declared platform identity and never act "
        "as a personal account by accident."
    ) in normalized
