"""ADR-128 D-1: demo preparation identifies UMRS as the platform owner."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEMO_PREP_SKILL = _REPO_ROOT / "r4/src/r4/companion/builtin/demo_prep/SKILL.md"


def test_demo_prep_body_names_umrs_platform() -> None:
    skill = _DEMO_PREP_SKILL.read_text(encoding="utf-8")
    body = skill.split("---", 2)[2]
    first_body_sentence = body.strip().splitlines()[0]

    assert first_body_sentence == "You prepare UMRS platform demos end to end from chat."
    assert "R4 platform demos" not in body
