from r4.companion.agent import COMPANION_SYSTEM_PROMPT


def test_companion_prompt_separates_r4_and_umrs() -> None:
    opening = COMPANION_SYSTEM_PROMPT.split("\n\n", 1)[0]

    assert "R4 is the optional agent client for UMRS" in opening
    assert "UMRS is the backbone" in opening
    assert "R4 Platform (RiVault)" not in COMPANION_SYSTEM_PROMPT
