"""ADR-092 D-12: team-plan agents use the frontend venue, not the model sandbox."""

from pathlib import Path

_ADR_092 = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "adr"
    / "092-team-plans-declarative-orchestration.md"
)


def test_agent_steps_use_frontend_venue_not_model_sandbox() -> None:
    adr = _ADR_092.read_text(encoding="utf-8")
    slice_8 = adr.split("**Slice 8: server venue**", 1)[1].split("**Slice 9:", 1)[0]
    normalized = " ".join(slice_8.split())

    stale_sentence = "Agent steps run in a tool-executing agent session inside mini-RiVault."
    assert stale_sentence not in normalized
    assert (
        "Agent steps run in tool-executing agent sessions in the ADR-046 frontend venue, "
        "not inside mini-RiVault; mini-RiVault is the model-serving sandbox."
    ) in normalized
