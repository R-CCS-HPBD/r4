"""ADR-128 D-1: contributor onboarding names mini-RiVault's model sandbox."""

from __future__ import annotations

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CONTRIBUTOR_PATH = _REPO_ROOT / "docs/r4/contributor-path.md"


def test_contributor_path_names_model_sandbox() -> None:
    document = _CONTRIBUTOR_PATH.read_text(encoding="utf-8")

    assert "- **mini-RiVault** is the model sandbox provisioned by UMRS." in document
    assert "per-session" not in document
