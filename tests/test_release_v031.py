"""Historical acceptance pins for the published v0.3.1 release train.

Current package, floor, documentation and default-image contracts live in
``test_release_v032.py``. This file deliberately retains only v0.3.1 runbook,
publication and inspected-artifact receipts; it must not force current sources
back to 0.3.1 or prevent a later reviewed default-digest update.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FULL_INDEX = "sha256:343c7e185f1da4bf5787a8d09cd60f48fc58292ee89c084030976adf7eff7c80"
MINIMAL_INDEX = "sha256:65d0149eef7a24c83ffcc5cc612a3117d4281da53fb2c99e936a2bd6bf11e89d"
ACCEPTED_MANIFESTS = (
    "sha256:762fdc1a42b590cc7b025dc452973c798fae4e128448f96d077fe83902becce1",
    "sha256:bf60386f10718d70454a88bc43c6a02dab349de66d7c3f15d8c8e28c9b19a99d",
    "sha256:41b2c1c967d8430a2fb7e4d2886a1603849f2dbd8f8915bd6503497db8756485",
    "sha256:2d6930095ab096c5c8fb27ab5a2e7040dab3433fcc3f71558c9d9ede72655c87",
)


def test_v031_acceptance_requires_inspected_images_and_offline_runtime():
    evidence = "\n".join(
        (ROOT / relative).read_text(encoding="utf-8")
        for relative in (
            "docs/development/release-plan-v0.3.1-2026-12-07.md",
            "docs/development/release-owner-runbook-v0.3.1.md",
            "docs/verification/release/v0.3.1-signoff.md",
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


def test_v031_owner_runbook_preserves_publication_boundaries():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.1.md").read_text(
        encoding="utf-8"
    )
    for required in (
        "version=0.3.1",
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "PUBLIC_REPO=R-CCS-HPBD/r4",
        "git ls-remote --tags origin",
        "R4_VERSION=v0.3.1",
        "Only the maintainer handles credentials",
        "refs/tags/v0.3.1^{}",
        "git diff --cached --quiet",
        'docker run --rm --platform "linux/$arch"',
        'curl -fsSLo "$HOME/release/install.sh"',
        '"$UV_TOOL_BIN_DIR/r4"',
        '"$UV_TOOL_DIR/r4/bin/python"',
        '"$UV_TOOL_BIN_DIR/umrs" --help',
        'PATH="$HOME/install-bin:/usr/bin:/bin"',
        'test -z "$(command -v gh || true)"',
        "fresh published-artifact installation followed by an offline runtime/model smoke",
    ):
        assert required in runbook
    assert runbook.count("set -euo pipefail") >= 4
    assert "git push --force" not in runbook
    assert "-f umrs/docker/Dockerfile.server \\\n" not in runbook


def test_v031_signoff_preserves_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.1-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt


def test_v031_signoff_preserves_publication_and_open_offline_boundary():
    receipt = (ROOT / "docs/verification/release/v0.3.1-signoff.md").read_text(encoding="utf-8")
    for required in (
        "62826475a97952be281b9c81823e902daee4a096",
        "47909008243",
        "PUBLIC_V031_ONELINER_MCP_TUI_INSTALL_PASS",
        "Fresh unmodified-default installation on isolated host with free fixed ports",
        "OPEN",
    ):
        assert required in receipt
