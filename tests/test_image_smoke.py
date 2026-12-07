"""Direct lanes and failure-safe cleanup for scripts/deps/image-smoke.sh."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "deps" / "image-smoke.sh"


def _run_lane(
    tmp_path: Path, *args: str, build_exit: int = 0, mcp: str = "0"
) -> tuple[subprocess.CompletedProcess, list[str]]:
    cli = tmp_path / "container-cli"
    calls = tmp_path / "calls"
    cli.write_text(
        """#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CALLS"
if [ "$1" = build ]; then exit "${BUILD_EXIT:-0}"; fi
if [ "$1" = image ]; then echo 42; fi
exit 0
""",
        encoding="utf-8",
    )
    cli.chmod(0o755)
    env = dict(os.environ)
    env.update(
        CONTAINER_CLI=str(cli),
        CALLS=str(calls),
        BUILD_EXIT=str(build_exit),
        UMRS_R4_MCP=mcp,
    )
    done = subprocess.run(
        ["bash", str(SCRIPT), *args],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    recorded = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return done, recorded


@pytest.mark.parametrize("args", [(), ("core",)], ids=["default", "explicit-core"])
def test_core_lane_uses_the_umrs_context_and_its_own_default_tag(
    tmp_path: Path, args: tuple[str, ...]
) -> None:
    done, calls = _run_lane(tmp_path, *args)
    assert done.returncode == 0, done.stderr
    tag = "r4ci/umrs-server-core-smoke:local"
    assert f"-f {ROOT / 'umrs/docker/Dockerfile.server'} -t {tag} {ROOT / 'umrs'}" in calls[0]
    assert calls[1] == (
        f"run --rm --network=none {tag} python /opt/umrs/server-image-smoke.py --core-only"
    )
    assert calls[-1] == f"rmi {tag}"


@pytest.mark.parametrize("mcp", ["0", "1"])
def test_r4_lane_uses_parent_context_and_enables_the_extension(tmp_path: Path, mcp: str) -> None:
    done, calls = _run_lane(tmp_path, "r4", mcp=mcp)
    assert done.returncode == 0, done.stderr
    tag = "r4ci/umrs-server-r4-smoke:local"
    assert f"-f {ROOT / 'umrs/docker/Dockerfile.server-r4'} -t {tag} {ROOT}" in calls[0]
    assert f"--build-arg UMRS_R4_MCP={mcp}" in calls[0]
    assert calls[1] == (
        f"run --rm --network=none --env UMRS_EXTENSIONS=r4 --env UMRS_R4_MCP={mcp} "
        f"{tag} python -m umrs_r4.image_smoke"
    )
    assert calls[-1] == f"rmi {tag}"
    assert tag != "r4ci/umrs-server-core-smoke:local"


def test_failed_build_never_removes_or_inspects_a_preexisting_tag(tmp_path: Path) -> None:
    done, calls = _run_lane(tmp_path, "r4", "example.org/umrs:already-here", build_exit=23)
    assert done.returncode == 23
    assert len(calls) == 1 and calls[0].startswith("build ")
    assert "example.org/umrs:already-here" in calls[0]
    assert not any(call.startswith(("rmi ", "image inspect ")) for call in calls)


@pytest.mark.parametrize("lane", ["", "combined", "R4", "r4ci/umrs-server-refresh:123"])
def test_unknown_lanes_fail_before_calling_the_container_cli(tmp_path: Path, lane: str) -> None:
    done, calls = _run_lane(tmp_path, lane)
    assert done.returncode == 2
    assert "expected core or r4" in done.stderr
    assert calls == []
