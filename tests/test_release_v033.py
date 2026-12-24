"""Historical acceptance pins for the published v0.3.3 release train.

Current package, floor, documentation and default-image contracts live in
``test_release_v034.py``; this file keeps only the v0.3.3 receipts.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Built from parent e0ba2cc5 (UMRS 7aa01759) and inspected 2026-12-23; see the sign-off.
FULL_INDEX = "sha256:1a75d1fb838254f978b0109b01ffaafb91fbdd3f04859cbe6c40b87cd22c848b"
MINIMAL_INDEX = "sha256:e5558cc4907add435264b08fa675492e2cc50cb4ad73d27df417afa23a84c416"
ACCEPTED_MANIFESTS = (
    "sha256:f69a820aa3e53901f5ad9ebf7cf201f92e91e7e03e141dc02926ca68e1ead21e",
    "sha256:7f6082ae85750166c0b4db99cb7dba14504384c89786b4cb2f3ec4c650a0b817",
    "sha256:7b9f069951640d2bfb1da6c05c25fa8fe81c1fba33ba11b76ee86d01f1125f8f",
    "sha256:a895164427fb4cabfa2a7a6d75330566bf924940b13d354ae2cc8ccf055f8719",
)


def test_v033_acceptance_requires_inspected_images_and_offline_runtime():
    evidence = "\n".join(
        (ROOT / relative).read_text(encoding="utf-8")
        for relative in (
            "docs/development/release-plan-v0.3.3-2026-12-23.md",
            "docs/development/release-owner-runbook-v0.3.3.md",
            "docs/verification/release/v0.3.3-signoff.md",
        )
    )
    for required in (
        "profile=minimal",
        "linux/amd64,linux/arm64",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "packaged versions",
        "umrs/docker/Dockerfile.server-r4",
        "offline runtime/model smoke",
    ):
        assert required in evidence


def test_v033_image_inspection_expects_the_actual_standalone_inventory():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.3.md").read_text(
        encoding="utf-8"
    )
    dockerfile = (ROOT / "umrs/docker/Dockerfile.server-r4").read_text(encoding="utf-8")
    assert "ARG UMRS_R4_MCP=0" in dockerfile
    assert 'names = ("r4-contracts", "umrs", "umrs-protocol", "umrs-r4")' in runbook
    assert 'names = ("r4", "r4-contracts", "r4-mcp"' not in runbook


def test_v033_owner_runbook_preserves_publication_boundaries():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.3.md").read_text(
        encoding="utf-8"
    )
    for required in (
        "version=0.3.3",
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "PUBLIC_REPO=R-CCS-HPBD/r4",
        "git ls-remote --tags origin",
        "R4_VERSION=v0.3.3",
        "Only the maintainer handles credentials",
        "refs/tags/v0.3.3^{}",
        "git diff --cached --quiet",
        'docker run --rm --platform "linux/$arch"',
        'curl -fsSLo "$HOME/release/install.sh"',
        '"$UV_TOOL_BIN_DIR/r4"',
        '"$UV_TOOL_DIR/r4/bin/python"',
        '"$UV_TOOL_BIN_DIR/umrs" --help',
        '"$UV_TOOL_BIN_DIR/umrs-mcp" --help',
        'PATH="$HOME/install-bin:/usr/bin:/bin"',
        'test -z "$(command -v gh || true)"',
        "fresh published-artifact installation followed by an offline runtime/model smoke",
    ):
        assert required in runbook
    assert runbook.count("set -euo pipefail") >= 4
    assert "git push --force" not in runbook
    assert "-f umrs/docker/Dockerfile.server \\\n" not in runbook


def test_v033_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.3-signoff.md").read_text(encoding="utf-8")
    missing = [d for d in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS) if d not in receipt]
    assert missing == []
