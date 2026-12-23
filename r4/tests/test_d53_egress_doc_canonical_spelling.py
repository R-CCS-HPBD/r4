"""D-53: egress prose uses the canonical mini-RiVault spelling."""

from pathlib import Path

_GUIDE = Path(__file__).resolve().parents[2] / "docs/admin/security/EGRESS_INFRASTRUCTURE.md"


def test_egress_prose_uses_canonical_mini_rivault() -> None:
    guide = _GUIDE.read_text(encoding="utf-8")

    assert "All endpoint launch paths in the mini-RiVault model sandbox" in guide
    assert "K8s mini-RiVault job manifests" in guide
    assert "All mini-rivault service launch paths" not in guide
    assert "K8s mini-rivault job manifests" not in guide
