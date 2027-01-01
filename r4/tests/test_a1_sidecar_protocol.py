"""ADR-128 A1: attempt scratch is sidecar storage, not model-sandbox storage."""

from pathlib import Path

_PROTOCOL = (
    Path(__file__).resolve().parents[2]
    / "packages/r4-teamengine-spi/src/r4_teamengine_spi/sidecar/protocol.md"
)


def test_attempt_scratch_is_not_a_mini_rivault_mount() -> None:
    protocol = _PROTOCOL.read_text(encoding="utf-8")
    normalized = " ".join(protocol.split())

    assert "attempt scratch (mini-RiVault mount model)" not in normalized
    assert "attempt-scoped sidecar scratch storage" in normalized
