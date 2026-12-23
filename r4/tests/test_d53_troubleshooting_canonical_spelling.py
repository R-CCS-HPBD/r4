"""D-53: troubleshooting uses the canonical mini-RiVault spelling."""

from pathlib import Path

_TROUBLESHOOTING = (
    Path(__file__).resolve().parents[2] / "docs" / "getting-started" / "troubleshooting.md"
)


def test_troubleshooting_uses_canonical_mini_rivault() -> None:
    guide = _TROUBLESHOOTING.read_text(encoding="utf-8")

    assert "| mini-RiVault |" in guide
    assert "| Mini-RiVault |" not in guide
