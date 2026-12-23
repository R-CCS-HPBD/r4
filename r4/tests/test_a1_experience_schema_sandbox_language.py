"""ADR-128 D-1: the experience schema names mini-RiVault's model sandbox."""

from pathlib import Path

_REFERENCE = (
    Path(__file__).resolve().parents[2]
    / "r4/src/r4/companion/builtin/umrs/references/experience-schema.md"
)


def test_experience_schema_names_model_sandbox() -> None:
    document = _REFERENCE.read_text(encoding="utf-8")
    keep_endpoint_row = next(
        line for line in document.splitlines() if line.startswith("| keep_endpoint |")
    )

    assert (
        "Keep the endpoint in the mini-RiVault model sandbox warm after ingest" in keep_endpoint_row
    )
    assert "Keep the mini-RiVault endpoint warm after ingest" not in document
