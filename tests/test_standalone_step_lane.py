"""Stand-alone runs uploaded workflows on the staged podman lane (S-D64-3).

Decision record 2026-11-24 §2.3 (DEC-091, DEC-064-WD) and §5 wave 3; ADR-091
D-4/D-5. Before this slice the hardened stand-alone refused uploaded step
code by name and the dev profile ran it inside the UMRS process
(``legacy_in_process``, ADR-074's transition switch). Now both profiles opt
the site into ``step_executor.uploaded_code_lane: podman``, and the umrs
container gets the host's rootless podman socket, an identical-path step
root, the host user the step runs as, and the step image.

T0 (no stack; seconds):

- the env mapping: compose.yaml delivers the socket, ``CONTAINER_HOST``, the
  identical-path root and ``UMRS_STEP_USER`` from the values
  ``lib/steplane.sh`` exports, and lifts the SELinux label (a container_t
  process may not connect to the user's socket); ``UMRS_STEP_IMAGE`` comes
  from ``compose.steplane-image.yaml`` on P1 only, because P2's
  ``site.hpc.yaml`` names the cluster's step image (review, 2026-11-27);
- no shipped profile, overlay or site file sets ``legacy_in_process``; the
  dev overlay's default is ``refuse``;
- the site opts in, and UMRS resolves an uploaded workflow to the
  ``podman-staged`` lane, never in-process; the off overlay turns the opt-in
  off, and the same workflow is then refused by name;
- ``standalone.sh`` exports the four values on rootless podman with a
  socket, and on Docker, rootful podman, no socket or an unnameable root it
  adds the off overlay, mounts /dev/null and says why;
- the profile validator passes on the shipped files.

T2 (``R4_RUN_E2E=1`` and a stack on 127.0.0.1:8080; the podman nightly of
``.github/workflows/standalone-e2e.yaml``): an uploaded two-step workflow
runs to ``succeeded`` on the podman engine, the second step reading the
first one's output, both inside the staged lane (no network, no credential);
on the Docker engine the same upload is refused by name.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest
import yaml
from test_standalone_deployment_truth import ROOT, STANDALONE, _bash, _out, _stub
from umrs.orchestrator.site_config import reset_site_config
from umrs.server.step_trust import PODMAN_STAGED_LANE, uploaded_code_lane

SCRIPT = STANDALONE / "standalone.sh"
SITE = STANDALONE / "site.yaml"
OFF_OVERLAY = STANDALONE / "compose.steplane-off.yaml"
IMAGE_OVERLAY = STANDALONE / "compose.steplane-image.yaml"
SOCKET_TARGET = "/run/podman/podman.sock"
ROOT_REF = "${STANDALONE_STEP_ROOT:-/var/tmp/r4-standalone-steps}"
GATEWAY = "http://127.0.0.1:8080"
_SITE_ENV_PREFIXES = ("UMRS_", "SLURM_", "RIVAULT_", "VLLM_", "NGINX_", "LITELLM_")


def _compose(name: str = "compose.yaml") -> dict:
    return yaml.safe_load((STANDALONE / name).read_text())


def _umrs() -> dict:
    return _compose()["services"]["umrs"]


def _uncommented(path: Path) -> str:
    return "\n".join(
        line for line in path.read_text().splitlines() if not line.lstrip().startswith("#")
    )


# ── the env mapping (T0 pins) ────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("CONTAINER_HOST", f"unix://{SOCKET_TARGET}"),
        ("UMRS_STEP_WORKDIR", ROOT_REF),
        ("UMRS_STEP_USER", "${STANDALONE_STEP_USER:-}"),
    ],
)
def test_compose_maps_the_lane_values_into_umrs(name, value):
    assert _umrs()["environment"][name] == value


def test_the_socket_and_an_identical_path_root_are_mounted():
    volumes = _umrs()["volumes"]
    assert f"${{STANDALONE_PODMAN_SOCKET:-/dev/null}}:{SOCKET_TARGET}" in volumes
    root = [v for v in volumes if v.startswith(ROOT_REF)]
    assert root == [f"{ROOT_REF}:{ROOT_REF}:z"], "host and container paths must be identical"


def test_only_umrs_gets_the_socket_and_the_lifted_label():
    for name, service in _compose()["services"].items():
        mounts = " ".join(str(v) for v in service.get("volumes") or [])
        if name == "umrs":
            assert service["security_opt"] == ["label=disable"]
            continue
        assert "STANDALONE_PODMAN_SOCKET" not in mounts, name
        assert "label=disable" not in (service.get("security_opt") or []), name


def test_the_off_overlay_only_clears_the_opt_in():
    assert _compose(OFF_OVERLAY.name) == {
        "services": {"umrs": {"environment": {"UMRS_STEP_UPLOADED_CODE_LANE": ""}}}
    }


# ── no shipped profile runs uploaded code in-process ─────────────────────────


def _shipped_config_files() -> list[Path]:
    files = sorted(STANDALONE.glob("compose*.yaml")) + sorted(STANDALONE.glob("site*.yaml"))
    return files + sorted((STANDALONE / "env").glob("*.env*"))


@pytest.mark.parametrize("path", _shipped_config_files(), ids=lambda p: p.name)
def test_no_shipped_file_sets_legacy_in_process(path):
    assert "legacy_in_process" not in _uncommented(path)


def test_the_dev_overlay_defaults_to_refuse():
    env = _compose("compose.dev.yaml")["services"]["umrs"]["environment"]
    assert env["UMRS_STEP_UPLOADED_CODE"] == "${UMRS_STEP_UPLOADED_CODE:-refuse}"


def test_the_site_opts_into_the_podman_lane_and_never_the_switch():
    lane = yaml.safe_load(SITE.read_text())["step_executor"]
    assert lane["uploaded_code_lane"] == "podman"
    assert "uploaded_code" not in lane
    assert not lane.get("workdir_root"), "the root differs per host: compose supplies it"


# ── what UMRS decides from these files ───────────────────────────────────────


@pytest.fixture
def site_env():
    """The P1 site file and, optionally, an environment over it."""
    saved = dict(os.environ)
    for key in [k for k in os.environ if k.startswith(_SITE_ENV_PREFIXES)]:
        del os.environ[key]

    def use(**env: str) -> None:
        os.environ.update(env, UMRS_SITE_CONFIG=str(SITE))
        reset_site_config()

    yield use
    reset_site_config()
    os.environ.clear()
    os.environ.update(saved)


@pytest.mark.parametrize("asked", [None, "in_process", "inproc", "podman"])
def test_uploaded_code_resolves_to_the_staged_lane(site_env, asked):
    site_env()
    assert uploaded_code_lane(asked) == PODMAN_STAGED_LANE


def test_the_off_overlay_refuses_by_name_even_under_the_dev_default(site_env):
    site_env(UMRS_STEP_UPLOADED_CODE_LANE="", UMRS_STEP_UPLOADED_CODE="refuse")
    assert uploaded_code_lane(None) is None


# ── standalone.sh lib/steplane.sh ────────────────────────────────────────────

_PODMAN_OK = (
    'case "$*" in *RemoteSocket*) echo "true true unix:///run/user/4242/podman/podman.sock" ;; '
    "esac\nexit 0\n"
)


def _lane(tmp_path: Path, engine: str, podman: str = _PODMAN_OK, **env: str) -> str:
    _stub(tmp_path, "podman", podman)
    _stub(tmp_path, "docker", "exit 0\n")
    code = (
        f"ENGINE={engine}; ENGINE_BIN={engine}; FILE_ARGS=(); step_lane_env; "
        'printf "sock=%s\\nroot=%s\\nuser=%s\\nimage=%s\\nfiles=%s\\nstate=%s\\n" '
        '"$STANDALONE_PODMAN_SOCKET" "$STANDALONE_STEP_ROOT" "$STANDALONE_STEP_USER" '
        '"$STANDALONE_STEP_IMAGE" "${FILE_ARGS[*]:-}" "$STEP_LANE_STATE"'
    )
    return _out(tmp_path, code, **env)


def _values(out: str) -> dict[str, str]:
    return dict(line.split("=", 1) for line in out.splitlines() if "=" in line)


def test_rootless_podman_with_a_socket_turns_the_lane_on(tmp_path):
    values = _values(_lane(tmp_path, "podman"))
    root = tmp_path / "xdg-data" / "r4-standalone" / "steps"
    assert values["sock"] == "/run/user/4242/podman/podman.sock"
    assert values["root"] == str(root) and root.is_dir()
    assert values["user"] == f"{os.getuid()}:{os.getgid()}"
    assert values["image"].startswith("ghcr.io/r-ccs-hpbd/r4-standalone-umrs@sha256:")
    assert values["files"] == f"-f {IMAGE_OVERLAY}" and values["state"].startswith("on ")


def test_a_build_runs_its_own_image_as_the_step_image(tmp_path):
    values = _values(_lane(tmp_path, "podman", STANDALONE_BUILD="1"))
    built = _compose("compose.build.yaml")["services"]["umrs"]["image"]
    assert values["image"] == built


def test_local_env_moves_the_root(tmp_path):
    root = tmp_path / "elsewhere" / "steps"
    (tmp_path / "local.env").write_text(f"STANDALONE_STEP_ROOT={root}\n")
    assert _values(_lane(tmp_path, "podman"))["root"] == str(root)
    assert root.is_dir()


@pytest.mark.parametrize(
    ("engine", "podman", "env", "why"),
    [
        ("docker", _PODMAN_OK, {}, "the engine is docker"),
        ("podman", 'echo "false true /run/podman/podman.sock"\n', {}, "podman runs rootful"),
        (
            "podman",
            'echo "true false /run/user/1/podman/podman.sock"\n',
            {},
            "socket is not running",
        ),
        ("podman", "exit 1\n", {}, "podman does not answer"),
        ("podman", _PODMAN_OK, {"STANDALONE_STEP_ROOT": "relative/steps"}, "not an absolute path"),
        ("podman", _PODMAN_OK, {"STANDALONE_STEP_ROOT": "/a:b/steps"}, "holds ':' or ','"),
    ],
    ids=["docker", "rootful", "no-socket", "no-answer", "relative-root", "colon-root"],
)
def test_where_the_lane_cannot_work_it_is_off_by_name(tmp_path, engine, podman, env, why):
    _stub(tmp_path, "podman", podman)
    _stub(tmp_path, "docker", "exit 0\n")
    code = (
        f"ENGINE={engine}; ENGINE_BIN={engine}; FILE_ARGS=(); step_lane_env; "
        'printf "sock=%s\\nfiles=%s\\nroot=%s\\n" "$STANDALONE_PODMAN_SOCKET" '
        '"${FILE_ARGS[*]:-}" "$STANDALONE_STEP_ROOT"'
    )
    proc = _bash(tmp_path, code, **env)
    assert proc.returncode == 0, proc.stderr
    values = _values(proc.stdout)
    assert values["sock"] == "/dev/null"
    assert values["files"] == f"-f {IMAGE_OVERLAY} -f {OFF_OVERLAY}"
    assert ":" not in values["root"] and values["root"].startswith("/")
    assert "uploaded workflow steps are refused on this host" in proc.stderr
    assert why in proc.stderr


def test_load_env_runs_the_lane_after_the_engine_overlays(tmp_path):
    _stub(tmp_path, "podman", _PODMAN_OK)
    out = _out(
        tmp_path,
        'ENGINE=podman; ENGINE_BIN=podman; load_env; echo "files=$(overlay_names) '
        'sock=$STANDALONE_PODMAN_SOCKET"',
    )
    assert "compose.steplane-off.yaml" not in out
    assert "sock=/run/user/4242/podman/podman.sock" in out


def _stack_env(tmp_path: Path, **env: str) -> dict[str, object]:
    """The umrs environment every compose file load_env picks sets, merged."""
    _stub(tmp_path, "podman", _PODMAN_OK)
    out = _out(tmp_path, 'ENGINE=podman; ENGINE_BIN=podman; load_env; printf "%s\\n" "${FILE_ARGS[@]}"',
               **env)  # fmt: skip
    merged: dict[str, object] = {}
    for name in [line for line in out.splitlines() if line.endswith(".yaml")]:
        umrs = yaml.safe_load(Path(name).read_text())["services"].get("umrs") or {}
        merged.update(umrs.get("environment") or {})
    return merged


def test_p2_keeps_the_cluster_step_image_from_its_site_file(tmp_path):
    """P2 names the cluster's platform step image in site.hpc.yaml
    (step_executor.image, which the HPC lane needs). UMRS reads a site value
    only where the environment does not set it, so a compose UMRS_STEP_IMAGE
    (even an empty one) would replace it with the local umrs image and close
    or misdirect the cluster lane (review of S-D64-3, 2026-11-27)."""
    assert "UMRS_STEP_IMAGE" not in _stack_env(tmp_path, STANDALONE_HPC="1")


def test_p1_maps_the_step_image_the_lane_exported(tmp_path):
    env = _stack_env(tmp_path)
    assert env["UMRS_STEP_IMAGE"] == "${STANDALONE_STEP_IMAGE:?set by standalone.sh}"


def test_the_lane_values_are_shell_values_never_env_file_settings():
    """An env file only interpolates; these come from the host, per run."""
    for name in ("base.env", "profile.hardened.env", "profile.dev.env"):
        text = _uncommented(STANDALONE / "env" / name)
        assert not re.search(r"^STANDALONE_(PODMAN_SOCKET|STEP_)", text, re.M), name


def test_the_profile_validator_passes_on_the_shipped_files():
    proc = subprocess.run(
        [sys.executable, str(ROOT / "tools" / "standalone_profile_validator.py")],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr


# ── T2: an uploaded two-step workflow on a running stack ─────────────────────

NONCE = uuid.uuid4().hex[:8]
_STEPS = '''"""Two chained steps for the stand-alone step-lane receipt (S-D64-3)."""
import json
import os
import socket

from umrs.pipeline_sdk import Step, StepResult


def _network() -> str:
    try:
        socket.create_connection(("1.1.1.1", 53), timeout=3).close()
    except OSError:
        return "blocked"
    return "open"


class Produce(Step):
    name = "produce"
    def setup(self, config): self.config = config or {}
    def teardown(self): pass
    def run(self, ctx):
        ctx.upload_bytes("produced.txt", self.config["marker"].encode())
        return StepResult(output_keys=["produced.txt"], extra={
            "staged": os.environ.get("UMRS_STEP_STAGED", ""),
            "network": _network(),
            "credential_env": sorted(k for k in os.environ if k.startswith(("AWS_", "S3_"))),
        })


class Consume(Step):
    name = "consume"
    def setup(self, config): self.config = config or {}
    def teardown(self): pass
    def run(self, ctx):
        data = b"".join(ctx.download_parent_bytes(key) for key in ctx.input_keys)
        ctx.upload_bytes("consumed.json", json.dumps({"seen": data.decode()}).encode())
        return StepResult(output_keys=["consumed.json"], extra={
            "chained": data.decode().upper(),
            "staged": os.environ.get("UMRS_STEP_STAGED", ""),
        })
'''


def _workflow(tmp: Path) -> Path:
    root = tmp / f"steplane_two_step_{NONCE}"
    root.mkdir()
    (root / "two_step.py").write_text(_STEPS)
    steps = [
        {"name": "produce", "entrypoint": "two_step:Produce",
         "config": {"marker": f"lane-{NONCE}"}, "depends_on": []},
        {"name": "consume", "entrypoint": "two_step:Consume", "config": {},
         "depends_on": ["produce"]},
    ]  # fmt: skip
    spec = {
        "name": root.name, "version": "1.0.0",
        "description": "S-D64-3 receipt: two chained uploaded steps",
        "source": {"type": "local_path", "path": "."},
        "requirements": [], "steps": steps,
        "resources": {"gpu_count": 0, "cpu_limit": "1", "memory_limit": "512Mi",
                      "timeout_seconds": 300},
    }  # fmt: skip
    (root / "workflow.json").write_text(json.dumps(spec, indent=2))
    return root


def _stack_answers() -> bool:
    import urllib.request

    try:
        urllib.request.urlopen(f"{GATEWAY}/health", timeout=2).close()
    except OSError:
        return False
    return True


def _standalone(*args: str, timeout: int = 180) -> subprocess.CompletedProcess:
    profile = os.environ.get("STANDALONE_PROFILE", "hardened")
    return subprocess.run(
        [str(SCRIPT), *args],
        env={**os.environ, "STANDALONE_PROFILE": profile},
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def _sql(query: str) -> list[list[str]]:
    script = 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "\t" -c "$1"'
    proc = _standalone("exec", "postgres", "sh", "-c", script, "sh", query)
    assert proc.returncode == 0, proc.stderr[-2000:]
    return [line.split("\t") for line in proc.stdout.splitlines() if line]


def _lane_on_in_the_stack() -> bool:
    """The umrs container's view: the off overlay sets the opt-in to ''."""
    probe = 'printf %s "${UMRS_STEP_UPLOADED_CODE_LANE-site}"'
    proc = _standalone("exec", "umrs", "sh", "-c", probe)
    assert proc.returncode == 0, proc.stderr[-2000:]
    return proc.stdout == "site"


class _R4:
    def __init__(self, home: Path) -> None:
        self.env = {**os.environ, "XDG_CONFIG_HOME": str(home), "R4_TIMEOUT": "300"}
        venv = ROOT / ".venv" / "bin" / "r4"
        self.binary = os.environ.get("R4_BIN") or (
            str(venv) if venv.exists() else shutil.which("r4")
        )

    def __call__(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [self.binary, *args],
            env=self.env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=600,
            check=False,
        )


@pytest.fixture(scope="module")
def r4(tmp_path_factory) -> _R4:
    client = _R4(tmp_path_factory.mktemp("r4-config"))
    token = _standalone("token")
    assert token.returncode == 0, token.stderr[-2000:]
    for line in token.stdout.splitlines():
        if line.startswith(("r4 source ", "r4 auth login ")):
            done = client(*shlex.split(line)[1:])
            assert done.returncode == 0, done.stdout + done.stderr
    return client


def _wait_terminal(execution: str, timeout: int = 900) -> tuple[str, dict]:
    query = (
        f"SELECT status, record_json FROM workflow_executions WHERE execution_id = '{execution}'"
    )
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rows = _sql(query)
        if rows and rows[0][0] in ("succeeded", "failed", "cancelled"):
            return rows[0][0], json.loads(rows[0][1])
        time.sleep(5)
    raise AssertionError(f"{execution} not terminal after {timeout}s")


def _engine() -> str:
    engine = os.environ.get("STANDALONE_ENGINE", "")
    state = STANDALONE / "env" / ".state"
    if not engine and state.exists():
        found = re.search(r"^engine=(\w+)$", state.read_text(), re.M)
        engine = found.group(1) if found else ""
    return engine


live = pytest.mark.skipif(
    os.environ.get("R4_RUN_E2E") != "1" or not _stack_answers(),
    reason=f"T2: needs R4_RUN_E2E=1 and a stand-alone stack on {GATEWAY}",
)


@pytest.mark.e2e
@live
def test_the_lane_is_on_exactly_on_rootless_podman():
    assert _lane_on_in_the_stack() is (_engine() == "podman"), _engine()


def _assert_refused_by_name(proc: subprocess.CompletedProcess) -> None:
    """Docker (or no socket): refused by name, never run in-process."""
    text = proc.stdout + proc.stderr
    found = re.search(r"wf-[0-9a-f]{12}", text)
    if found:
        status, record = _wait_terminal(found.group(0))
        assert status == "failed", status
        text = json.dumps(record)
    assert "ADR-074" in text and "none enabled" in text, text[-2000:]


def _step_extras(record: dict) -> dict[str, dict]:
    """Each step's own ``extra`` (StepProgress.extra is the runner's
    ``{"output_keys", "extra": <the step's>}``), once every step succeeded."""
    steps = {s["name"]: s for s in record["steps"]}
    assert {s["status"] for s in steps.values()} == {"succeeded"}, steps
    return {name: step["extra"]["extra"] for name, step in steps.items()}


@pytest.mark.e2e
@live
def test_an_uploaded_two_step_workflow_runs_in_the_staged_lane(r4, tmp_path):
    proc = r4("workflow", "run", str(_workflow(tmp_path)), "--project", "default")
    if not _lane_on_in_the_stack():
        _assert_refused_by_name(proc)
        return
    assert proc.returncode == 0, proc.stdout + proc.stderr
    status, record = _wait_terminal(re.search(r"wf-[0-9a-f]{12}", proc.stdout).group(0))
    assert status == "succeeded", json.dumps(record)[-3000:]
    extras = _step_extras(record)
    # The second step read the first one's output (the artifact, not a status).
    assert extras["consume"]["chained"] == f"LANE-{NONCE.upper()}"
    # Both ran in the staged lane: files only, no network, no credential.
    assert extras["produce"]["staged"] == extras["consume"]["staged"] == "1"
    assert extras["produce"]["network"] == "blocked"
    assert extras["produce"]["credential_env"] == []
