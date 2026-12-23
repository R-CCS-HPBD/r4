"""The two release workflows may run on the maintainer's own runners.

Default: GitHub-hosted. The repository variable RELEASE_RUNS_ON names other
labels. A self-hosted lane keeps images it did not make and never lands on
the UMRS front-end, whose runner carries the pool's labels too.
"""

import os
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
RUNNER = "${{ fromJSON(vars.RELEASE_RUNS_ON || '[\"ubuntu-latest\"]') }}"
HOSTED = "runner.environment == 'github-hosted'"
LOCAL = "runner.environment == 'self-hosted'"
SCRIPT = ROOT / "scripts/release/build-standalone-image.sh"
WORKFLOWS = {"standalone-image.yaml": "build", "public-export.yaml": "export"}


def _job(name: str) -> dict:
    flow = yaml.safe_load((ROOT / ".github/workflows" / name).read_text(encoding="utf-8"))
    return flow["jobs"][WORKFLOWS[name]]


def _named(name: str, step: str) -> dict:
    return next(s for s in _job(name)["steps"] if s.get("name") == step)


@pytest.mark.parametrize("name", WORKFLOWS)
def test_release_jobs_are_hosted_unless_the_variable_says_otherwise(name):
    assert _job(name)["runs-on"] == RUNNER


@pytest.mark.parametrize("name", WORKFLOWS)
@pytest.mark.parametrize(("runner", "code"), [("data0-ai4s-b", 1), ("mnagaso-wrkst-ai4s-01", 0)])
def test_the_front_end_runner_is_refused_before_anything_else(name, runner, code):
    first = _job(name)["steps"][0]
    assert first["if"] == LOCAL
    env = {**os.environ, "RUNNER_NAME": runner}
    done = subprocess.run(["bash", "-e", "-c", first["run"]], env=env, capture_output=True)
    assert done.returncode == code


def _host_wide(step: dict) -> bool:
    run = step.get("run", "")
    return "prune" in run or "sudo" in run


def _hosted_only_steps() -> list[dict]:
    steps = _job("standalone-image.yaml")["steps"]
    return [s for s in steps if s.get("uses", "").startswith("docker/") or _host_wide(s)]


def test_disk_cleanup_and_docker_steps_stay_on_hosted_runners():
    steps = _hosted_only_steps()
    assert len(steps) == 5
    assert [s["name"] for s in steps if _host_wide(s)] == ["Free runner disk"]
    assert {s["if"] for s in steps} == {HOSTED}


def test_the_script_never_prunes():
    code = [x for x in SCRIPT.read_text(encoding="utf-8").splitlines() if not x.startswith("#")]
    assert "prune" not in "\n".join(code)


def _fixed(block: str) -> list[str]:
    return [line for line in block.split("\n") if line and "${{" not in line]


def _script_text() -> str:
    return SCRIPT.read_text(encoding="utf-8").replace('"', "")


@pytest.mark.parametrize(
    ("key", "flag", "count"), [("build-args", "--build-arg", 3), ("labels", "--label", 4)]
)
def test_both_lanes_pass_the_same_fixed_arguments(key, flag, count):
    wanted = _fixed(_named("standalone-image.yaml", "Build and push")["with"][key])
    assert len(wanted) == count
    assert [a for a in wanted if f"{flag} {a}" not in _script_text()] == []


@pytest.mark.parametrize(
    "text",
    [
        "umrs/docker/Dockerfile.server-r4",
        "--build-arg $LEAN_ARG",
        "org.opencontainers.image.revision=$REVISION",
        "io.r4.umrs.revision=$UMRS_REVISION",
    ],
)
def test_the_local_lane_names_its_source(text):
    assert text in _script_text()


FAKE_PODMAN = """#!/usr/bin/env bash
echo "$*" >> "$LOG"
case "$1 $2" in
  "manifest push") while [ $# -gt 0 ]; do [ "$1" = --digestfile ] && echo "$DIGEST" > "$2"; shift; done ;;
  "manifest inspect") echo '{"manifests": [{"digest": "sha256:aa"}]}' ;;
  "images --all") echo made-here ;;
esac
"""


def _run_script(tmp_path: Path, digest: str) -> tuple[int, str, str]:
    fake = tmp_path / "podman"
    fake.write_text(FAKE_PODMAN, encoding="utf-8")
    fake.chmod(0o755)
    log = tmp_path / "log"
    env = {
        **os.environ,
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "LOG": str(log),
        "DIGEST": digest,
        "DIGEST_FILE": str(tmp_path / "digest"),
        "IMAGE_TAGS": "ghcr.io/x/y:sha-1,ghcr.io/x/y:0.3.3",
        "PLATFORMS": "linux/amd64,linux/arm64",
        "LEAN_ARG": "UMRS_LEAN=1",
        "REVISION": "r1",
        "UMRS_REVISION": "u1",
        "REGISTRY_AUTH_FILE": str(tmp_path / "auth"),
    }
    done = subprocess.run(
        ["bash", str(SCRIPT)], env=env, cwd=ROOT, capture_output=True, text=True, check=False
    )
    return done.returncode, done.stdout, log.read_text(encoding="utf-8")


def test_the_script_pushes_every_tag_and_removes_only_what_it_made(tmp_path):
    code, out, calls = _run_script(tmp_path, "sha256:index")
    assert code == 0
    assert out.strip().endswith("pushed sha256:index")
    assert "docker://ghcr.io/x/y:sha-1" in calls
    assert "docker://ghcr.io/x/y:0.3.3" in calls
    assert [c for c in calls.splitlines() if c.startswith("rmi")] == ["rmi made-here"]


def test_the_script_fails_without_a_digest(tmp_path):
    code, _, _ = _run_script(tmp_path, "")
    assert code == 1
