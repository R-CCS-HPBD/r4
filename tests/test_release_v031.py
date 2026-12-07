"""Coherence and acceptance pins for the v0.3.1 release train."""

import json
from pathlib import Path

import tomllib

ROOT = Path(__file__).resolve().parents[1]
EXPECTED = "0.3.1"
PUBLIC_R4_COMPAT = "0.3.0"
FULL_INDEX = "sha256:343c7e185f1da4bf5787a8d09cd60f48fc58292ee89c084030976adf7eff7c80"
MINIMAL_INDEX = "sha256:65d0149eef7a24c83ffcc5cc612a3117d4281da53fb2c99e936a2bd6bf11e89d"
ACCEPTED_MANIFESTS = (
    "sha256:762fdc1a42b590cc7b025dc452973c798fae4e128448f96d077fe83902becce1",
    "sha256:bf60386f10718d70454a88bc43c6a02dab349de66d7c3f15d8c8e28c9b19a99d",
    "sha256:41b2c1c967d8430a2fb7e4d2886a1603849f2dbd8f8915bd6503497db8756485",
    "sha256:2d6930095ab096c5c8fb27ab5a2e7040dab3433fcc3f71558c9d9ede72655c87",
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


def test_v031_python_manifest_versions_are_coherent():
    for relative, name in PY_PROJECTS.items():
        project = _project(relative)
        assert project["name"] == name
        assert project["version"] == EXPECTED, relative


def test_v031_runtime_and_javascript_versions_are_coherent():
    for relative in (
        "r4/src/r4/__init__.py",
        "r4-contracts/src/r4_contracts/__init__.py",
        "packages/r4-teamengine-spi/src/r4_teamengine_spi/__init__.py",
    ):
        assert f'__version__ = "{EXPECTED}"' in (ROOT / relative).read_text(encoding="utf-8")
    for relative in ("packages/r4-tui-v3/package.json", "packages/r4-web/package.json"):
        assert json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"] == EXPECTED


def test_v031_protocol_floors_and_public_r4_compatibility_are_explicit():
    for relative in ("r4/pyproject.toml", "r4-contracts/pyproject.toml", "umrs/src/pyproject.toml"):
        assert f"umrs-protocol>={EXPECTED}" in _project(relative)["dependencies"]
    extension = _project("umrs/packages/umrs-r4/pyproject.toml")
    assert f"umrs>={EXPECTED}" in extension["dependencies"]
    assert f"umrs-protocol>={EXPECTED}" in extension["dependencies"]
    # Public R4 0.3.1 does not exist during the UMRS/parent metadata PRs. The
    # extension still proves compatibility with the reviewed public 0.3.0 MCP.
    assert extension["optional-dependencies"]["mcp"] == [f"r4-mcp>={PUBLIC_R4_COMPAT}"]
    assert "r4-contracts>=0.1.0" in extension["dependencies"]


def test_v031_lockfile_preserves_all_eight_coordinated_packages():
    expected = {
        "ai-platform",
        "r4",
        "r4-contracts",
        "r4-teamengine-spi",
        "r4-mcp",
        "umrs",
        "umrs-protocol",
        "umrs-r4",
    }
    packages = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))["package"]
    versions = {
        package["name"]: package["version"] for package in packages if package["name"] in expected
    }
    assert versions == dict.fromkeys(expected, EXPECTED)


def test_v031_public_documentation_uses_the_current_release():
    overlay = (ROOT / "scripts/public_export/public-overlay/README.md").read_text(encoding="utf-8")
    assert "0.3.1 release" in overlay
    assert "R4_VERSION=v0.3.1" in overlay
    assert "0.3.0 release line" not in overlay
    assert "R4_VERSION=v0.3.0" not in overlay
    source = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "release-v0.3.1-blue" in source
    assert "Release line `0.3.1`" in source
    assert "release-plan-v0.3.1-2026-12-07.md" in source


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


def test_v031_defaults_use_inspected_candidate_digests():
    script = (ROOT / "deploy/standalone/standalone.sh").read_text(encoding="utf-8")
    compose = (ROOT / "deploy/standalone/compose.yaml").read_text(encoding="utf-8")
    full = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs@{FULL_INDEX}"
    minimal = f"ghcr.io/r-ccs-hpbd/r4-standalone-umrs-minimal@{MINIMAL_INDEX}"

    assert f'UMRS_IMAGE_DEFAULT="{full}"' in script
    assert f'UMRS_MINIMAL_IMAGE_DEFAULT="{minimal}"' in script
    assert compose.count(f"${{UMRS_IMAGE:-{full}}}") == 3
    assert "e8f2fb382582" not in script + compose
    assert "9d69f2b39165" not in script + compose
    assert "257766764b1f" not in script + compose
    assert "19079f72b5c48" not in script


def test_v031_signoff_contains_every_accepted_image_digest():
    receipt = (ROOT / "docs/verification/release/v0.3.1-signoff.md").read_text(encoding="utf-8")
    for digest in (FULL_INDEX, MINIMAL_INDEX, *ACCEPTED_MANIFESTS):
        assert digest in receipt
