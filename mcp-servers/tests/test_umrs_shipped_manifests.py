"""The real R4 hatch-registry manifests satisfy UMRS's core validator."""

from __future__ import annotations

import json
from pathlib import Path

from umrs.mcp.manifest import validate_manifest

_PACKAGES = Path(__file__).resolve().parents[2] / "mcp-servers" / "hatch-registry" / "packages"


def test_real_shipped_manifests_validate():
    """Every REAL hatch.json in the registry validates — no invented shapes."""
    manifests = sorted(_PACKAGES.glob("*/hatch.json"))
    assert manifests, "the registry packages must exist (checked out tree)"
    for path in manifests:
        data = json.loads(path.read_text(encoding="utf-8"))
        view = validate_manifest(data)
        assert view["name"] == data["name"]
        assert view["tools"], path.name


def test_fugaku_capabilities_surface():
    """The rich example: per-server egress allowlist + dangerous tools."""
    data = json.loads((_PACKAGES / "fugaku" / "hatch.json").read_text(encoding="utf-8"))
    view = validate_manifest(data)
    caps = view["capabilities"]
    assert caps["transport"] == "stdio"
    assert caps["risk"] == "privileged"
    assert caps["egress_allowlist"] == ["api.fugaku.r-ccs.riken.jp"]
    assert "submit_job" in caps["dangerous_tools"]
    assert set(caps["dangerous_tools"]) <= set(view["tools"])
    assert caps["requires"] == ["fugaku-cert"]
