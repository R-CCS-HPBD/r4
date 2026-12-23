"""Coherence and acceptance pins for the v0.3.3 release train."""

import json
from pathlib import Path

import tomllib

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "0.3.3"
PUBLIC_R4_COMPAT = "0.3.0"
# Built from parent e0ba2cc5 (UMRS 7aa01759) and inspected 2026-12-23; see the sign-off.
FULL_INDEX = "sha256:1a75d1fb838254f978b0109b01ffaafb91fbdd3f04859cbe6c40b87cd22c848b"
MINIMAL_INDEX = "sha256:e5558cc4907add435264b08fa675492e2cc50cb4ad73d27df417afa23a84c416"
ACCEPTED_MANIFESTS = (
    "sha256:f69a820aa3e53901f5ad9ebf7cf201f92e91e7e03e141dc02926ca68e1ead21e",
    "sha256:7f6082ae85750166c0b4db99cb7dba14504384c89786b4cb2f3ec4c650a0b817",
    "sha256:7b9f069951640d2bfb1da6c05c25fa8fe81c1fba33ba11b76ee86d01f1125f8f",
    "sha256:a895164427fb4cabfa2a7a6d75330566bf924940b13d354ae2cc8ccf055f8719",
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


def test_v033_python_manifest_versions_are_coherent():
    for relative, name in PY_PROJECTS.items():
        project = _project(relative)
        assert project["name"] == name
        assert project["version"] == EXPECTED, relative


def test_v033_runtime_and_javascript_versions_are_coherent():
    for relative in (
        "r4/src/r4/__init__.py",
        "r4-contracts/src/r4_contracts/__init__.py",
        "packages/r4-teamengine-spi/src/r4_teamengine_spi/__init__.py",
        "mcp-servers/src/r4_mcp/__init__.py",
    ):
        assert f'__version__ = "{EXPECTED}"' in (ROOT / relative).read_text(encoding="utf-8")
    for relative in ("packages/r4-tui-v3/package.json", "packages/r4-web/package.json"):
        assert json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"] == EXPECTED


def test_v033_protocol_floors_and_public_r4_compatibility_are_explicit():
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


def test_v033_lockfile_preserves_all_eight_coordinated_packages():
    packages = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))["package"]
    versions = {
        package["name"]: package["version"]
        for package in packages
        if package["name"] in PY_PROJECTS.values()
    }
    assert versions == dict.fromkeys(PY_PROJECTS.values(), EXPECTED)


def test_v033_public_documentation_uses_the_current_release():
    overlay = (ROOT / "scripts/public_export/public-overlay/README.md").read_text(encoding="utf-8")
    assert "0.3.3 release" in overlay
    assert "R4_VERSION=v0.3.3" in overlay
    assert "0.3.2 release line" not in overlay
    assert "R4_VERSION=v0.3.2" not in overlay
    source = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "release-v0.3.3-blue" in source
    assert 'alt="release v0.3.3"' in source
    assert "Release line `0.3.3`" in source
    assert "release-plan-v0.3.3-2026-12-23.md" in source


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


def test_v033_defaults_select_the_inspected_images():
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


def test_v033_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.3-signoff.md").read_text(encoding="utf-8")
    missing = [d for d in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS) if d not in receipt]
    assert missing == []
