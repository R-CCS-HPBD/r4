"""Coherence and pending-acceptance pins for the v0.3.2 release train."""

import json
from pathlib import Path

import tomllib

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "0.3.2"
PUBLIC_R4_COMPAT = "0.3.0"
FULL_INDEX = "sha256:b7a1450da1e8ad431de3dfcda81bea6bcf17d8a00e001f30091003eb2c66ab64"
MINIMAL_INDEX = "sha256:5e8dba661fe755c589a5e3ebab3ecdc8b721d7c82359253ff36b6a5076d0bd0f"
ACCEPTED_MANIFESTS = (
    "sha256:81b6b29deb9ee0d69c265bef31dae408eb13f5e4aac251a8f3778a699568f70e",
    "sha256:19cb7e250f1562f5e51822397953a1c75175d65a4066998f3d7a89578469f26b",
    "sha256:4dcdcf342c69df71d3d33f7b947aab59aa13bff8ada27addbf17963aca54c088",
    "sha256:32a31dc8e0b49a880c9444d4cc056a734c2dc33a3018d836d5c521b25881077a",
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


def test_v032_python_manifest_versions_are_coherent():
    for relative, name in PY_PROJECTS.items():
        project = _project(relative)
        assert project["name"] == name
        assert project["version"] == EXPECTED, relative


def test_v032_runtime_and_javascript_versions_are_coherent():
    for relative in (
        "r4/src/r4/__init__.py",
        "r4-contracts/src/r4_contracts/__init__.py",
        "packages/r4-teamengine-spi/src/r4_teamengine_spi/__init__.py",
        "mcp-servers/src/r4_mcp/__init__.py",
    ):
        assert f'__version__ = "{EXPECTED}"' in (ROOT / relative).read_text(encoding="utf-8")
    for relative in ("packages/r4-tui-v3/package.json", "packages/r4-web/package.json"):
        assert json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"] == EXPECTED


def test_v032_protocol_floors_and_public_r4_compatibility_are_explicit():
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


def test_v032_lockfile_preserves_all_eight_coordinated_packages():
    packages = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))["package"]
    versions = {
        package["name"]: package["version"]
        for package in packages
        if package["name"] in PY_PROJECTS.values()
    }
    assert versions == dict.fromkeys(PY_PROJECTS.values(), EXPECTED)


def test_v032_public_documentation_uses_the_current_release():
    overlay = (ROOT / "scripts/public_export/public-overlay/README.md").read_text(encoding="utf-8")
    assert "0.3.2 release" in overlay
    assert "R4_VERSION=v0.3.2" in overlay
    assert "0.3.1 release line" not in overlay
    assert "R4_VERSION=v0.3.1" not in overlay
    source = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "release-v0.3.2-blue" in source
    assert 'alt="release v0.3.2"' in source
    assert "Release line `0.3.2`" in source
    assert "release-plan-v0.3.2-2026-12-08.md" in source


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


def test_v032_defaults_use_inspected_candidate_digests():
    script = (ROOT / "deploy/standalone/standalone.sh").read_text(encoding="utf-8")
    compose = (ROOT / "deploy/standalone/compose.yaml").read_text(encoding="utf-8")
    full = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs@{FULL_INDEX}"
    minimal = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs-minimal@{MINIMAL_INDEX}"

    assert f'UMRS_IMAGE_DEFAULT="{full}"' in script
    assert f'UMRS_MINIMAL_IMAGE_DEFAULT="{minimal}"' in script
    assert compose.count(f"${{UMRS_IMAGE:-{full}}}") == 3
    assert "343c7e185f1d" not in script + compose
    assert "65d0149eef7a" not in script + compose


def test_v032_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.2-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt
