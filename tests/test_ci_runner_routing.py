"""Runner routing for ordinary CI that can safely use the repository runner pool."""

from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
DYNAMIC_RUNNER = "${{ fromJSON(vars.CI_RUNS_ON || '[\"ubuntu-latest\"]') }}"
LOCAL_CI_WORKFLOWS = (
    "docs-vercel.yaml",
    "gate-release-integrity.yaml",
    "gateway-ci.yaml",
)
CHECKOUT_WORKFLOWS = (
    "ci.yaml",
    "security-weekly.yaml",
    "server-image-smoke.yaml",
    *LOCAL_CI_WORKFLOWS,
)
PARENT_CHECKOUT_CONFIG = "${{ runner.temp }}/parent-checkout.gitconfig"
CONTAINER_BUILD_RUNNER = (
    "${{ fromJSON(vars.OPS_RUNS_ON || vars.CI_RUNS_ON || '[\"ubuntu-latest\"]') }}"
)
RUNNER_OVERRIDES = {("gateway-ci.yaml", "build"): CONTAINER_BUILD_RUNNER}
RUFF_COUNTS = {"ci.yaml": 3, "gateway-ci.yaml": 2}


@pytest.mark.parametrize("filename", LOCAL_CI_WORKFLOWS)
def test_plain_ci_jobs_use_the_repository_runner_pool(filename):
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / filename).read_text())
    for name, job in workflow["jobs"].items():
        expected = RUNNER_OVERRIDES.get((filename, name), DYNAMIC_RUNNER)
        assert job["runs-on"] == expected, f"{filename}:{name} bypasses its runner selector"


@pytest.mark.parametrize(("filename", "expected_count"), RUFF_COUNTS.items())
def test_ruff_uses_the_selected_python(filename, expected_count):
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / filename).read_text())
    commands = [
        step["run"]
        for job in workflow["jobs"].values()
        for step in job["steps"]
        if "xargs" in step.get("run", "") and "ruff" in step["run"]
    ]
    assert len(commands) == expected_count
    assert all("xargs python -m ruff" in command for command in commands)


@pytest.mark.parametrize("filename", CHECKOUT_WORKFLOWS)
def test_parent_checkouts_isolate_stale_runner_git_rewrites(filename):
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / filename).read_text())
    for job_name, job in workflow["jobs"].items():
        for step in job["steps"]:
            if not str(step.get("uses", "")).startswith("actions/checkout@"):
                continue
            config = step.get("env", {}).get("GIT_CONFIG_GLOBAL")
            # checkout v6's separate credential file supports the documentation
            # workflow's run/attempt/job-scoped global config; v5's placeholder
            # replacement does not. Other checkout lanes retain their override.
            expected = None if filename == "docs-vercel.yaml" else PARENT_CHECKOUT_CONFIG
            assert config == expected, f"{filename}:{job_name}"


def test_boundary_installs_locked_yaml_before_validators():
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yaml").read_text())
    steps = workflow["jobs"]["boundary-check"]["steps"]
    install_at = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Install boundary dependencies"
    )
    install = steps[install_at]["run"]
    assert 'python -m pip install "PyYAML==6.0.3"' in install
    for source in ("./umrs/protocol", "./r4-contracts", "./r4"):
        assert f"-e {source}" in install
    validator_at = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Run import boundary validator"
    )
    assert install_at < validator_at


def test_deep_suite_jobs_install_their_runtime_dependencies():
    text = (ROOT / ".github" / "workflows" / "ci.yaml").read_text()
    assert "-e './umrs/src[client-full]'" in text
    assert "pip install fastapi" in text
    assert "python-multipart aiohttp jsonschema pyzmq 'PyJWT[crypto]>=2.15.0'" in text
    assert "requests uvicorn rich pillow jinja2" in text
    assert "ruff==0.16.6 uv==0.9.5" in text
    assert 'echo "R4_UV=' in text


def _assert_local_python_preparer(preparer, label):
    assert preparer.get("if") == "vars.CI_RUNS_ON != ''", label
    assert "$HOME/.local/bin/uv" in preparer["run"]
    assert "python find 3.11" in preparer["run"]
    assert "env -u VIRTUAL_ENV" in preparer["run"]
    assert "python find 3.11 --no-project" in preparer["run"]
    assert 'echo "$RUNNER_TEMP/ci-python" >> "$GITHUB_PATH"' in preparer["run"]
    assert 'echo "$HOME/.local/bin" >> "$GITHUB_PATH"' in preparer["run"]


@pytest.mark.parametrize("filename", LOCAL_CI_WORKFLOWS)
def test_setup_python_uses_the_managed_local_interpreter(filename):
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / filename).read_text())
    for job_name, job in workflow["jobs"].items():
        steps = job["steps"]
        for index, step in enumerate(steps):
            if not str(step.get("uses", "")).startswith("actions/setup-python@"):
                continue
            assert step.get("if") == "vars.CI_RUNS_ON == ''", f"{filename}:{job_name}"
            assert str(step["with"]["python-version"]) == "3.11"
            _assert_local_python_preparer(steps[index - 1], f"{filename}:{job_name}")


def test_gateway_python_tools_use_the_selected_interpreter():
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / "gateway-ci.yaml").read_text())
    test_steps = {
        step["name"]: step for step in workflow["jobs"]["test"]["steps"] if "name" in step
    }
    assert test_steps["Install dependencies"]["run"].startswith("python -m pip install ")
    assert test_steps["Run unit tests"]["run"].startswith(
        "python -m pytest tests/ sidecar/test_sidecar.py "
    )
    security_steps = {
        step["name"]: step for step in workflow["jobs"]["security"]["steps"] if "name" in step
    }
    bandit = security_steps["Run Bandit security linter"]["run"]
    assert "python -m pip install bandit" in bandit
    assert "python -m bandit -r gateway/sidecar/" in bandit
