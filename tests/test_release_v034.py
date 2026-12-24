"""Coherence and acceptance pins for the v0.3.4 release train."""

import json
from pathlib import Path

import tomllib

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "0.3.4"
PUBLIC_R4_COMPAT = "0.3.0"
# Index digests of the inspected images (docs/verification/release/v0.3.4-signoff.md).
FULL_INDEX = "sha256:bf8e346dd266b80ff237006709648596ce832e8d1fd7e64fbb7599ee6483f4cd"
MINIMAL_INDEX = "sha256:f866e42a3e31d2d2850bfa922d0a45f89693ecee4fed40e85466bceca44924dd"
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


def test_v034_python_manifest_versions_are_coherent():
    for relative, name in PY_PROJECTS.items():
        project = _project(relative)
        assert project["name"] == name
        assert project["version"] == EXPECTED, relative


def test_v034_runtime_and_javascript_versions_are_coherent():
    for relative in (
        "r4/src/r4/__init__.py",
        "r4-contracts/src/r4_contracts/__init__.py",
        "packages/r4-teamengine-spi/src/r4_teamengine_spi/__init__.py",
        "mcp-servers/src/r4_mcp/__init__.py",
    ):
        assert f'__version__ = "{EXPECTED}"' in (ROOT / relative).read_text(encoding="utf-8")
    for relative in ("packages/r4-tui-v3/package.json", "packages/r4-web/package.json"):
        assert json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"] == EXPECTED


def test_v034_protocol_floors_and_public_r4_compatibility_are_explicit():
    for relative in (
        "r4/pyproject.toml",
        "r4-contracts/pyproject.toml",
        "mcp-servers/pyproject.toml",
        "umrs/src/pyproject.toml",
    ):
        assert f"umrs-protocol>={EXPECTED}" in _project(relative)["dependencies"]
    extension = _project("umrs/packages/umrs-r4/pyproject.toml")
    assert f"umrs>={EXPECTED}" in extension["dependencies"]
    assert f"umrs-protocol>={EXPECTED}" in extension["dependencies"]
    assert extension["optional-dependencies"]["mcp"] == [f"r4-mcp>={PUBLIC_R4_COMPAT}"]
    assert "r4-contracts>=0.1.0" in extension["dependencies"]


def test_v034_lockfile_preserves_all_eight_coordinated_packages():
    packages = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))["package"]
    versions = {
        package["name"]: package["version"]
        for package in packages
        if package["name"] in PY_PROJECTS.values()
    }
    assert versions == dict.fromkeys(PY_PROJECTS.values(), EXPECTED)


def test_v034_public_documentation_uses_the_current_release():
    overlay = (ROOT / "scripts/public_export/public-overlay/README.md").read_text(encoding="utf-8")
    assert "0.3.4 release" in overlay
    assert "R4_VERSION=v0.3.4" in overlay
    assert "0.3.3 release line" not in overlay
    assert "R4_VERSION=v0.3.3" not in overlay
    source = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "release-v0.3.4-blue" in source
    assert 'alt="release v0.3.4"' in source
    assert "Release line `0.3.4`" in source
    assert "release-plan-v0.3.4-2026-12-24.md" in source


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


def test_v034_defaults_select_the_inspected_images():
    script = (ROOT / "deploy/standalone/standalone.sh").read_text(encoding="utf-8")
    compose = (ROOT / "deploy/standalone/compose.yaml").read_text(encoding="utf-8")
    full = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs@{FULL_INDEX}"
    minimal = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs-minimal@{MINIMAL_INDEX}"

    assert f'UMRS_IMAGE_DEFAULT="{full}"' in script
    assert f'UMRS_MINIMAL_IMAGE_DEFAULT="{minimal}"' in script
    assert compose.count(f"${{UMRS_IMAGE:-{full}}}") == 3
    # The inference relay has its own override but ships the same image.
    assert compose.count(f"${{UMRS_INFER_IMAGE:-{full}}}") == 1
    assert compose.count("r4-standalone-umrs@sha256:") == 4
