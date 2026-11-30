"""Coherence pins for the v0.3.0 release train."""

import json
from pathlib import Path

import tomllib

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "0.3.0"
FULL_INDEX = "sha256:79e412fd4913611c79aeaccf879d84de9256facf894cc0441ef748ecf124b788"
MINIMAL_INDEX = "sha256:ecde8cc5d0a9e338393af8f6a7d69c4e87769e11210ba12f37ad0487af59d0ec"
ACCEPTED_MANIFESTS = (
    "sha256:e12bf0d70484ba8e4f9962604e8b7a8c30b54a12e41c94ca7aadf26d90959d90",
    "sha256:e99b42796e65740c7a53c64996d419e6312eaa01ae27817a0f92ca91935a4cdb",
    "sha256:a86779252fd53c2a3167ae81782a959bc07ed2876b758f9940b576285868c587",
    "sha256:79fadf61b7d0f073e0a0f0d653400c92ec5d388f47d1adbfb5d13f190bd66cda",
)
PY_PROJECTS = {
    "pyproject.toml": "ai-platform",
    "r4/pyproject.toml": "r4",
    "r4-contracts/pyproject.toml": "r4-contracts",
    "packages/r4-teamengine-spi/pyproject.toml": "r4-teamengine-spi",
    "mcp-servers/pyproject.toml": "r4-mcp",
    "umrs/src/pyproject.toml": "umrs",
    "umrs/protocol/pyproject.toml": "umrs-protocol",
    "umrs/packages/umrs-r4/pyproject.toml": "umrs-r4",
}


def _project(relative: str) -> dict:
    return tomllib.loads((ROOT / relative).read_text(encoding="utf-8"))["project"]


def test_v030_python_manifest_versions_are_coherent():
    for relative, name in PY_PROJECTS.items():
        project = _project(relative)
        assert project["name"] == name
        assert project["version"] == EXPECTED, relative


def test_v030_runtime_and_javascript_versions_are_coherent():
    for relative in (
        "r4/src/r4/__init__.py",
        "r4-contracts/src/r4_contracts/__init__.py",
        "packages/r4-teamengine-spi/src/r4_teamengine_spi/__init__.py",
    ):
        assert f'__version__ = "{EXPECTED}"' in (ROOT / relative).read_text(encoding="utf-8")
    for relative in ("packages/r4-tui-v3/package.json", "packages/r4-web/package.json"):
        assert json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"] == EXPECTED


def test_v030_protocol_and_extension_floors_are_coherent():
    for relative in ("r4/pyproject.toml", "r4-contracts/pyproject.toml", "umrs/src/pyproject.toml"):
        assert f"umrs-protocol>={EXPECTED}" in _project(relative)["dependencies"]
    extension = _project("umrs/packages/umrs-r4/pyproject.toml")
    assert f"umrs>={EXPECTED}" in extension["dependencies"]
    assert f"umrs-protocol>={EXPECTED}" in extension["dependencies"]
    assert f"r4-mcp>={EXPECTED}" in extension["optional-dependencies"]["mcp"]


def test_v030_lockfile_preserves_the_coherent_release_train():
    expected = {
        "ai-platform",
        "r4",
        "r4-contracts",
        "r4-teamengine-spi",
        "r4-mcp",
        "umrs",
        "umrs-protocol",
    }
    packages = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))["package"]
    versions = {
        package["name"]: package["version"] for package in packages if package["name"] in expected
    }
    assert versions == dict.fromkeys(expected, EXPECTED)


def test_v030_public_documentation_uses_the_current_release():
    overlay = (ROOT / "scripts/public_export/public-overlay/README.md").read_text(encoding="utf-8")
    assert "0.3.0 release" in overlay
    assert "R4_VERSION=v0.3.0" in overlay
    assert "0.2.0 release candidates" not in overlay
    assert "R4_VERSION=v0.2.0" not in overlay
    source = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "release-v0.3.0-blue" in source
    assert "Release line `0.3.0`" in source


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


def test_owner_runbook_preserves_publication_boundaries():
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


def test_v030_defaults_use_inspected_candidate_digests():
    script = (ROOT / "deploy/standalone/standalone.sh").read_text(encoding="utf-8")
    compose = (ROOT / "deploy/standalone/compose.yaml").read_text(encoding="utf-8")
    full = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs@{FULL_INDEX}"
    minimal = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs-minimal@{MINIMAL_INDEX}"

    assert f'UMRS_IMAGE_DEFAULT="{full}"' in script
    assert f'UMRS_MINIMAL_IMAGE_DEFAULT="{minimal}"' in script
    assert compose.count(f"${{UMRS_IMAGE:-{full}}}") == 3
    assert "257766764b1f" not in script + compose
    assert "19079f72b5c48" not in script

    receipt = (ROOT / "docs/verification/release/v0.3.0-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt


def test_owner_runbook_uses_distinct_manifest_references_per_platform():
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
