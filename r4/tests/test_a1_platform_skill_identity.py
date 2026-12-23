"""ADR-128 D-1: built-in operations skills identify UMRS as the platform."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SKILLS = {
    "umrs": "UMRS is the platform and R4 is its client; you operate UMRS (always-on baseline).",
    "platform_ops": "UMRS is the platform and R4 is its client; you manage UMRS.",
}


def test_umrs_and_platform_ops_name_umrs_as_the_platform() -> None:
    for skill_name, expected_opening in _SKILLS.items():
        skill_path = _REPO_ROOT / f"r4/src/r4/companion/builtin/{skill_name}/SKILL.md"
        skill = skill_path.read_text(encoding="utf-8")
        body = skill.split("---", 2)[2]

        assert body.strip().splitlines()[0] == expected_opening
        assert "R4 Platform" not in body
