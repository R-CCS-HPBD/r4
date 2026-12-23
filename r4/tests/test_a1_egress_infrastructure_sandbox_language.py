"""ADR-128 D-1: egress launch documentation names the model sandbox."""

from pathlib import Path

_GUIDE = Path(__file__).resolve().parents[2] / "docs/admin/security/EGRESS_INFRASTRUCTURE.md"


def test_launch_paths_name_model_sandbox() -> None:
    document = " ".join(_GUIDE.read_text(encoding="utf-8").split())

    assert (
        "All endpoint launch paths in the mini-RiVault model sandbox "
        "inject EgressGuard proxy environment variables:"
    ) in document
    assert "All mini-RiVault service launch paths" not in document
