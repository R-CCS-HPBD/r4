"""Historical acceptance pins for the published v0.3.0 release train.

Current package, floor, documentation and default-image contracts live in
``test_release_v031.py``. This file deliberately retains only the v0.3.0
runbook and inspected-artifact receipts; it must not force current sources back
to 0.3.0 or prevent a later reviewed default-digest update.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FULL_INDEX = "sha256:e8f2fb3825828c2fbeb14a2b35a386148f2309954a20c02f450a30f6c2eecc70"
MINIMAL_INDEX = "sha256:9d69f2b39165098368a82bb2fb4e6a1d5c1adcf65fa15e9c7ba540c5abc4e6a6"
ACCEPTED_MANIFESTS = (
    "sha256:5ab6302f21f279da9408b24f473174a59147b604ce3e3e9185c8282d588032d9",
    "sha256:4cdfa49e822715bb2da4ae37d6aca4e43536c02aff1caa745d7151a92abd2c93",
    "sha256:4d25bcc21ffcc74104f50b74611a39648776116e7cef81cacaee297e5651fe04",
    "sha256:86fb37731250a71719e48904cccde700176de6bc9f3a85f94bb13dcc79912ef1",
)


def test_v030_standalone_acceptance_verifies_images_not_only_builds():
    evidence = "\n".join(
        (ROOT / relative).read_text(encoding="utf-8")
        for relative in (
            "docs/development/release-plan-v0.3.0-2026-11-30.md",
            "docs/verification/release/v0.3.0-signoff.md",
        )
    )
    for required in (
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "packaged versions",
    ):
        assert required in evidence


def test_v030_owner_runbook_preserves_publication_boundaries():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.0.md").read_text(
        encoding="utf-8"
    )
    for required in (
        "version=0.3.0",
        "profile=minimal",
        "UMRS_IMAGE_DEFAULT",
        "UMRS_MINIMAL_IMAGE_DEFAULT",
        "org.opencontainers.image.revision",
        "io.r4.umrs.revision",
        "PUBLIC_REPO=R-CCS-HPBD/r4",
        "git ls-remote --tags origin",
        "R4_VERSION=v0.3.0",
        "Only the maintainer handles credentials",
        "refs/tags/v0.3.0^{}",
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
    assert "/path/to/public-r4/scripts/install-r4.sh" not in runbook
    assert '"$UV_TOOL_BIN_DIR/umrs" --version' not in runbook
    assert "git push --force" not in runbook
    assert "force-push" not in runbook


def test_v030_signoff_preserves_inspected_candidate_digests():
    receipt = (ROOT / "docs/verification/release/v0.3.0-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt


def test_v030_owner_runbook_uses_distinct_manifest_references_per_platform():
    runbook = (ROOT / "docs/development/release-owner-runbook-v0.3.0.md").read_text(
        encoding="utf-8"
    )
    for required in (
        '--builder "$BUILDER"',
        "imagetools inspect --raw",
        '"$image@$manifest_digest"',
        "CANDIDATE_VERIFIED",
    ):
        assert required in runbook
    assert 'docker pull --platform "linux/$arch" "$image@$digest"' not in runbook
