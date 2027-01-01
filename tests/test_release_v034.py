"""Historical acceptance pins for the published v0.3.4 release train.

Current package, floor, documentation and default-image contracts live in
``test_release_v035.py``; this file keeps only the v0.3.4 receipts.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Inspected 2026-12-24; see the sign-off.
FULL_INDEX = "sha256:bf8e346dd266b80ff237006709648596ce832e8d1fd7e64fbb7599ee6483f4cd"
MINIMAL_INDEX = "sha256:f866e42a3e31d2d2850bfa922d0a45f89693ecee4fed40e85466bceca44924dd"
ACCEPTED_MANIFESTS = (
    "sha256:e7c1146c781dff81dc417f7e4391d5694492fba6e98d9aaea5ec14d02e8895e9",
    "sha256:7d25a716824c786e4bb1cf385d454e9dc184fdacd2fa50b37a3559daec884680",
    "sha256:40fc51ba2eb94a13653256e0b08dd947482ad183cf781a444b24bc9c6c57ae57",
    "sha256:15ae9bb8b53b7c38b5c681fa654dc0be3cbcaf613f0b8b2bb47eedb5701ab339",
)


def test_v034_acceptance_requires_inspected_images_and_offline_runtime():
    evidence = "\n".join(
        (ROOT / relative).read_text(encoding="utf-8")
        for relative in (
            "docs/development/release-plan-v0.3.4-2026-12-24.md",
            "docs/development/release-owner-runbook-v0.3.4.md",
            "docs/verification/release/v0.3.4-signoff.md",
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


def test_v034_image_inspection_expects_the_actual_standalone_inventory():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.4.md").read_text(
        encoding="utf-8"
    )
    dockerfile = (ROOT / "umrs/docker/Dockerfile.server-r4").read_text(encoding="utf-8")
    assert "ARG UMRS_R4_MCP=0" in dockerfile
    assert 'names = ("r4-contracts", "umrs", "umrs-protocol", "umrs-r4")' in runbook
    assert 'names = ("r4", "r4-contracts", "r4-mcp"' not in runbook


def test_v034_owner_runbook_preserves_publication_boundaries():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.4.md").read_text(
        encoding="utf-8"
    )
    for required in (
        "version=0.3.4",
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "PUBLIC_REPO=R-CCS-HPBD/r4",
        "git ls-remote --tags origin",
        "R4_VERSION=v0.3.4",
        "Only the maintainer handles credentials",
        "refs/tags/v0.3.4^{}",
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
    assert "standalone-e2e.yaml` on public `main`" in runbook, "the tag waits for the public E2E"
    assert runbook.count("set -euo pipefail") >= 4
    assert "git push --force" not in runbook
    assert "-f umrs/docker/Dockerfile.server \\\n" not in runbook


def test_v034_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.4-signoff.md").read_text(encoding="utf-8")
    missing = [d for d in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS) if d not in receipt]
    assert missing == []
