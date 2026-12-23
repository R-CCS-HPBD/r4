"""ADR-128 D-1: the trust model names mini-RiVault's model sandbox."""

from pathlib import Path

_TRUST_MODEL = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "admin"
    / "security"
    / "SYSTEM_AUTHORITY_TRUST_MODEL.md"
)


def test_trust_model_names_model_sandbox() -> None:
    document = _TRUST_MODEL.read_text(encoding="utf-8")
    allowlist_row = next(
        line
        for line in document.splitlines()
        if line.startswith("| EgressGuard domain allowlist per MCP manifest |")
    )

    assert allowlist_row == (
        "| EgressGuard domain allowlist per MCP manifest | "
        "Config-driven per endpoint in the mini-RiVault model sandbox |"
    )
    assert "per mini-RiVault instance" not in allowlist_row
