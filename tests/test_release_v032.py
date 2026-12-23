"""Historical acceptance pins for the published v0.3.2 release train.

Current package, floor, documentation and default-image contracts live in
``test_release_v033.py``; this file keeps only the v0.3.2 receipts.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FULL_INDEX = "sha256:b7a1450da1e8ad431de3dfcda81bea6bcf17d8a00e001f30091003eb2c66ab64"
MINIMAL_INDEX = "sha256:5e8dba661fe755c589a5e3ebab3ecdc8b721d7c82359253ff36b6a5076d0bd0f"
ACCEPTED_MANIFESTS = (
    "sha256:81b6b29deb9ee0d69c265bef31dae408eb13f5e4aac251a8f3778a699568f70e",
    "sha256:19cb7e250f1562f5e51822397953a1c75175d65a4066998f3d7a89578469f26b",
    "sha256:4dcdcf342c69df71d3d33f7b947aab59aa13bff8ada27addbf17963aca54c088",
    "sha256:32a31dc8e0b49a880c9444d4cc056a734c2dc33a3018d836d5c521b25881077a",
)


def test_v032_acceptance_requires_inspected_images_and_offline_runtime():
    evidence = "\n".join(
        (ROOT / relative).read_text(encoding="utf-8")
        for relative in (
            "docs/development/release-plan-v0.3.2-2026-12-08.md",
            "docs/development/release-owner-runbook-v0.3.2.md",
            "docs/verification/release/v0.3.2-signoff.md",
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


def test_v032_image_inspection_expects_the_actual_standalone_inventory():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.2.md").read_text(
        encoding="utf-8"
    )
    dockerfile = (ROOT / "umrs/docker/Dockerfile.server-r4").read_text(encoding="utf-8")
    assert "ARG UMRS_R4_MCP=0" in dockerfile
    assert 'names = ("r4-contracts", "umrs", "umrs-protocol", "umrs-r4")' in runbook
    assert 'names = ("r4", "r4-contracts", "r4-mcp"' not in runbook


def test_v032_owner_runbook_preserves_publication_boundaries():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.2.md").read_text(
        encoding="utf-8"
    )
    for required in (
        "version=0.3.2",
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "PUBLIC_REPO=R-CCS-HPBD/r4",
        "git ls-remote --tags origin",
        "R4_VERSION=v0.3.2",
        "Only the maintainer handles credentials",
        "refs/tags/v0.3.2^{}",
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


def test_v032_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.2-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt
