"""ADR-128 D-1: the sandbox profile map names mini-RiVault's model sandbox."""

from __future__ import annotations

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_PROFILE_MAP = _REPO_ROOT / "docs/SANDBOX-PROFILES-MAP.md"


def test_model_server_row_names_model_sandbox() -> None:
    document = _PROFILE_MAP.read_text(encoding="utf-8")
    model_server_row = next(
        line for line in document.splitlines() if line.startswith("| **`model-server`** |")
    )

    assert "The endpoint containers in the mini-RiVault model sandbox" in model_server_row
    assert "mini-RiVault endpoint containers" not in document
