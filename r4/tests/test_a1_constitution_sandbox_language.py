"""ADR-094 INV-09: mini-RiVault is only the model-serving sandbox."""

from pathlib import Path

_ADR = (
    Path(__file__).resolve().parents[2]
    / "docs/adr/094-constitution-amendment-numbered-principles.md"
)


def test_invariant_separates_job_and_agent_sandboxes_from_model_sandbox() -> None:
    document = _ADR.read_text(encoding="utf-8")
    invariant = next(line for line in document.splitlines() if line.startswith("| INV-09 |"))

    assert (
        "| INV-09 | **Sandbox isolation.** Every job runs under "
        "scheduler-managed job isolation; every remote agent session runs in "
        "the frontend-venue agent sandbox; every model server runs inside "
        "mini-RiVault, the model-serving sandbox: a Podman sandbox with "
        "container isolation and egress control (`model-server` profile: "
        "ADR-061)."
    ) in invariant
    assert invariant.count("mini-RiVault") == 1
    assert "Every job, model server and remote agent session runs inside" not in invariant
    assert "ADR-013, ADR-006 amendment 2026-07-05" in invariant
