"""ADR-128 D-1: the core runtime specification names the model sandbox."""

from pathlib import Path

_RUNTIME_SPEC = (
    Path(__file__).resolve().parents[2] / "docs/architecture/runtime/UMRS_CORE_RUNTIME_SPEC.md"
)


def test_runtime_spec_names_model_sandbox() -> None:
    specification = _RUNTIME_SPEC.read_text(encoding="utf-8")
    endpoint_provisioning_row = next(
        line
        for line in specification.splitlines()
        if line.startswith("| **Endpoint Provisioning** |")
    )

    assert (
        "mini-RiVault model sandbox lifecycle, container launch, readiness polling"
        in endpoint_provisioning_row
    )
