"""Security floors for the December 2026 Dependabot remediation wave.

Later deliberate upgrades may move these floors forward. Every package copy in
an npm lock and every generated Python image lock is covered, not only direct
manifest entries.
"""

import json
import os
import re
from pathlib import Path

import pytest
import tomllib

ROOT = Path(os.environ.get("R4_TEST_SECURITY_ROOT", Path(__file__).resolve().parents[1]))
PYTHON_LOCKS = (
    "uv.lock",
    "r4/docker/requirements.lock.txt",
    "gateway/sidecar/requirements.lock.txt",
    "umrs/src/uv.lock",
    "umrs/docker/server-image/requirements.lock.txt",
    "umrs/docker/server-image/requirements-cpu.lock.txt",
    "umrs/docker/server-image/requirements-cpu-lean.lock.txt",
)
PYTHON_FLOORS = {
    "filelock": (4, 3, 0),
    "tornado": (6, 6, 1),
    "langgraph": (1, 2, 14),
    "langgraph-sdk": (0, 4, 6),
    "setuptools": (84, 1, 0),
    "tinytag": (2, 3, 0),
    "banks": (2, 5, 1),
    "pyjwt": (2, 15, 0),
    "multidict": (6, 9, 1),
}
FORBIDDEN_PYTHON = {"python-jose", "ecdsa", "diskcache"}
NPM_LOCKS = (
    "mcp-apps/package-lock.json",
    "vscode-extension/package-lock.json",
    "vscode-extension/webview-ui/package-lock.json",
)
BUN_LOCKS = (
    "packages/r4-console-ui/bun.lock",
    "packages/r4-web/bun.lock",
)
NPM_FLOORS = {
    "@babel/core": (7, 29, 6),
    "@hono/node-server": (2, 1, 3),
    "baseline-browser-mapping": (2, 11, 0),
    "browserslist": (4, 28, 7),
    "diff": (8, 0, 3),
    "esbuild": (0, 25, 0),
    "fast-uri": (3, 1, 9),
    "flatted": (3, 4, 2),
    "glob": (14, 0, 6),
    "hono": (4, 13, 16),
    "ip-address": (10, 7, 4),
    "js-yaml": (4, 3, 2),
    "nanoid": (3, 3, 18),
    "picomatch": (2, 3, 2),
    "postcss": (8, 5, 23),
    "rollup": (4, 59, 0),
    "serialize-javascript": (7, 1, 3),
    "source-map-js": (1, 2, 2),
    "tinypool": (2, 1, 2),
    "vite": (6, 4, 4),
    "vitest": (4, 1, 12),
}
NPM_BRANCH_FLOORS = {
    "ajv": {6: (6, 14, 0), 8: (8, 18, 0)},
    "brace-expansion": {1: (1, 1, 21), 2: (2, 1, 7), 5: (5, 0, 12)},
    "minimatch": {3: (3, 1, 5), 11: (11, 0, 10)},
}
DIRECT_CASES = (
    ("mcp-apps", "dependencies", "@modelcontextprotocol/sdk", (1, 32, 2)),
    ("mcp-apps", "dependencies", "tsx", (4, 23, 15)),
    ("mcp-apps", "devDependencies", "vite", (6, 4, 4)),
    ("mcp-apps", "devDependencies", "vitest", (4, 1, 12)),
    ("mcp-apps", "devDependencies", "eslint", (9, 39, 4)),
    ("mcp-apps", "devDependencies", "@typescript-eslint/parser", (8, 74, 0)),
    ("packages/r4-console-ui", "devDependencies", "vitest", (4, 1, 12)),
    ("packages/r4-web", "devDependencies", "vite", (6, 4, 4)),
    ("vscode-extension", "devDependencies", "@vscode/test-cli", (0, 0, 12)),
    ("vscode-extension", "devDependencies", "@typescript-eslint/parser", (8, 74, 0)),
    ("vscode-extension/webview-ui", "devDependencies", "vite", (6, 4, 4)),
)


def _version(version: str) -> tuple[int, ...]:
    cleaned = version.lstrip("^~>=< ")
    return tuple(int(part) for part in cleaned.split("."))


def _uv_packages(path: Path) -> dict[str, str]:
    with path.open("rb") as stream:
        lock = tomllib.load(stream)
    return {p["name"].lower(): p["version"] for p in lock["package"]}


def _requirement_packages(path: Path) -> dict[str, str]:
    packages = {}
    for line in path.read_text().splitlines():
        match = re.match(r"^([A-Za-z0-9_.-]+)==([0-9][^\s;]*)", line)
        if match:
            packages[match[1].lower().replace("_", "-")] = match[2]
    return packages


def _python_packages(path: Path) -> dict[str, str]:
    return _uv_packages(path) if path.name == "uv.lock" else _requirement_packages(path)


def _npm_copies(path: Path) -> list[tuple[str, str, str]]:
    lock = json.loads(path.read_text())
    copies = []
    for package_path, package in lock["packages"].items():
        if "node_modules/" in package_path and "version" in package:
            name = package_path.rsplit("node_modules/", 1)[1]
            copies.append((package_path, name, package["version"]))
    return copies


def _bun_copies(path: Path) -> list[tuple[str, str, str]]:
    text = re.sub(r"(?m)^\s*//.*$", "", path.read_text())
    lock = json.loads(re.sub(r",(?=\s*[}\]])", "", text))
    copies = []
    for name, details in lock["packages"].items():
        spec = details[0] if isinstance(details, list) and details else ""
        if isinstance(spec, str) and "@" in spec:
            version = spec.rsplit("@", 1)[1]
            if version[:1].isdigit():
                copies.append((name, name, version))
    return copies


def _npm_meets_floor(name: str, version: str) -> bool:
    if name not in NPM_FLOORS and name not in NPM_BRANCH_FLOORS:
        return True
    parsed = _version(version)
    if name in NPM_BRANCH_FLOORS:
        floors = NPM_BRANCH_FLOORS[name]
        return parsed[0] in floors and parsed >= floors[parsed[0]]
    return parsed >= NPM_FLOORS[name]


@pytest.mark.parametrize("name,floor", PYTHON_FLOORS.items())
def test_uv_lock_meets_python_security_floor(name, floor):
    packages = _uv_packages(ROOT / "uv.lock")
    assert name in packages
    assert _version(packages[name]) >= floor, packages[name]


@pytest.mark.parametrize("path", PYTHON_LOCKS[1:])
@pytest.mark.parametrize("name,floor", PYTHON_FLOORS.items())
def test_generated_python_locks_do_not_reintroduce_vulnerable_versions(path, name, floor):
    packages = _python_packages(ROOT / path)
    if name in packages:
        assert _version(packages[name]) >= floor, f"{path}: {packages[name]}"


@pytest.mark.parametrize("path", PYTHON_LOCKS)
def test_python_locks_exclude_unpatched_packages(path):
    packages = _python_packages(ROOT / path)
    assert FORBIDDEN_PYTHON.isdisjoint(packages), FORBIDDEN_PYTHON.intersection(packages)


@pytest.mark.parametrize("path", NPM_LOCKS)
def test_every_npm_copy_meets_its_security_floor(path):
    copies = _npm_copies(ROOT / path)
    vulnerable = [
        f"{package_path}@{version}"
        for package_path, name, version in copies
        if not _npm_meets_floor(name, version)
    ]
    assert not vulnerable, "\n".join(vulnerable)


@pytest.mark.parametrize("path", BUN_LOCKS)
def test_every_bun_copy_meets_its_security_floor(path):
    vulnerable = [
        f"{package_path}@{version}"
        for package_path, name, version in _bun_copies(ROOT / path)
        if not _npm_meets_floor(name, version)
    ]
    assert not vulnerable, "\n".join(vulnerable)


@pytest.mark.parametrize("directory,section,name,floor", DIRECT_CASES)
def test_direct_javascript_security_floors(directory, section, name, floor):
    package = json.loads((ROOT / directory / "package.json").read_text())
    direct = package[section][name]
    assert _version(direct) >= floor, direct
