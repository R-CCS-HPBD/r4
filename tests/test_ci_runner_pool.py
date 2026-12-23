"""Contracts for an isolated, concurrent self-hosted CI runner pool."""

import re
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CI = ROOT / ".github/workflows/ci.yaml"
POOL_PLAYBOOK = ROOT / "deploy/ansible/playbooks/github-runner-pool-local.yaml"
ROLE = ROOT / "deploy/ansible/roles/github-actions-runner-pool"


def _load(path: Path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def _job_steps(job: str) -> list[dict]:
    return _load(CI)["jobs"][job]["steps"]


def _step(job: str, name: str) -> dict:
    return next(step for step in _job_steps(job) if step.get("name") == name)


def test_local_pool_defaults_to_eight_runners_with_external_identity():
    defaults = _load(ROLE / "defaults/main.yaml")
    assert defaults["github_runner_pool_count"] == 8
    assert defaults["github_runner_pool_repo"] == ""
    assert defaults["github_runner_pool_labels"] == ""


def test_local_pool_is_privileged_ansible_not_adhoc_host_setup():
    play = _load(POOL_PLAYBOOK)[0]
    assert play["hosts"] == "localhost"
    assert play["connection"] == "local"
    assert play["become"] is True
    assert play["roles"] == ["github-actions-runner-pool"]


def test_each_runner_gets_a_separate_user_home_and_service():
    role_text = "\n".join(path.read_text(encoding="utf-8") for path in ROLE.rglob("*.yaml"))
    assert "github_runner_pool_user_basename" in role_text
    assert "{{ github_runner_pool_user_basename }}-" in role_text
    assert "runner_padded_index" in role_text
    assert "{{ runner_home }}/actions-runner-cicd" in role_text
    assert "actions-runner-cicd.service" in role_text


def test_python_bootstrap_uses_a_seeded_virtualenv():
    role_text = "\n".join(path.read_text(encoding="utf-8") for path in ROLE.rglob("*.yaml"))
    assert "ensurepip" not in role_text
    tasks = _load(ROLE / "tasks/runner.yaml")
    assert "PIP_BREAK_SYSTEM_PACKAGES" not in tasks[0]["environment"]
    provision = tasks[0]["block"]
    venv = next(
        task for task in provision if task.get("name") == "Create the seeded CI virtual environment"
    )
    launcher = next(
        task for task in provision if task.get("name") == "Install the seeded Python launcher"
    )
    actual = (
        venv["ansible.builtin.command"]["argv"][1:4],
        launcher["ansible.builtin.copy"]["dest"],
        launcher["ansible.builtin.copy"]["mode"],
        launcher["ansible.builtin.copy"]["content"],
        "PyYAML==6.0.3" in str(provision),
    )
    expected = (
        ["venv", "--seed", "--python"],
        "{{ runner_home }}/.local/bin/python3.11",
        "0755",
        '#!/bin/sh\nexec "{{ runner_home }}/.local/share/r4-ci-python/bin/python3.11" "$@"\n',
        True,
    )
    assert actual == expected


def test_runner_host_has_dotnet_prerequisites():
    tasks = _load(ROLE / "tasks/main.yaml")
    packages = next(
        task for task in tasks if task.get("name") == "Install runner host prerequisites"
    )
    installed = set(packages["ansible.builtin.package"]["name"])
    required = {"lttng-ust", "openssl-libs", "krb5-libs", "zlib", "libicu"}
    assert required <= installed


def test_docker_ce_host_does_not_need_the_conflicting_podman_docker_package():
    tasks = _load(ROLE / "tasks/main.yaml")
    packages = next(
        task for task in tasks if task.get("name") == "Install runner host prerequisites"
    )
    assert "podman-docker" not in packages["ansible.builtin.package"]["name"]
    runner_tasks = _load(ROLE / "tasks/runner.yaml")
    provision = runner_tasks[0]["block"]
    shim = next(
        task
        for task in provision
        if task.get("name") == "Give the runner a private Podman Docker CLI"
    )
    link = shim["ansible.builtin.file"]
    assert link["src"] == "/usr/bin/podman"
    assert link["dest"] == "{{ runner_home }}/.local/bin/docker"
    assert link["state"] == "link"


def test_uv_uses_a_version_specific_extraction_directory():
    defaults = _load(ROLE / "defaults/main.yaml")
    expected = "{{ github_runner_pool_download_dir }}/uv/{{ github_runner_pool_uv_version }}"
    assert defaults["github_runner_pool_uv_extract_dir"] == expected
    runner_tasks = _load(ROLE / "tasks/main.yaml")
    create = next(
        task for task in runner_tasks if task.get("name") == "Create the uv extraction directory"
    )
    assert create["ansible.builtin.file"]["path"] == "{{ github_runner_pool_uv_extract_dir }}"
    extract = next(task for task in runner_tasks if task.get("name") == "Extract pinned uv once")
    assert extract["ansible.builtin.unarchive"]["dest"] == "{{ github_runner_pool_uv_extract_dir }}"
    assert runner_tasks.index(create) < runner_tasks.index(extract)


def test_registration_token_comes_from_environment_and_is_never_logged():
    defaults = _load(ROLE / "defaults/main.yaml")
    token_lookup = defaults["github_runner_pool_token"]
    assert "GITHUB_RUNNER_REGISTRATION_TOKEN" in token_lookup
    tasks = _load(ROLE / "tasks/runner.yaml")
    provision = tasks[0]["block"]
    registration = next(
        task
        for task in provision
        if task.get("name") == "Register the runner without exposing its token in argv"
    )
    assert registration["no_log"] is True
    assert (
        registration["environment"]["ACTIONS_RUNNER_INPUT_TOKEN"]
        == "{{ github_runner_pool_token }}"
    )
    assert "--token" not in registration["ansible.builtin.command"]["argv"]


def test_git_global_config_is_scoped_to_each_job():
    root = ROOT / ".github/workflows"
    routed = sorted(
        path
        for path in root.glob("*.y*ml")
        if "runs-on:" in path.read_text(encoding="utf-8")
        and "RUNS_ON" in path.read_text(encoding="utf-8")
    )
    workflows = (*routed, root / "compose-e2e.yaml", root / "nightly-e2e.yaml")
    assert root / "server-image-smoke.yaml" in routed
    for path in workflows:
        workflow = _load(path)
        assert workflow["env"]["GIT_CONFIG_GLOBAL"] == (
            "${{ github.workspace }}/../r4-global-${{ github.run_id }}-"
            "${{ github.run_attempt }}-${{ github.job }}.gitconfig"
        )


def test_docs_checkout_uses_current_action_and_inherited_git_scope():
    path = ROOT / ".github/workflows/docs-vercel.yaml"
    workflow = _load(path)
    checkout = workflow["jobs"]["build"]["steps"][0]
    assert checkout["uses"].startswith("actions/checkout@")
    pinned = re.search(
        rf"uses: {re.escape(checkout['uses'])}  # v(\d+)", path.read_text(encoding="utf-8")
    )
    assert pinned and int(pinned.group(1)) >= 6
    assert "env" not in checkout or "GIT_CONFIG_GLOBAL" not in checkout["env"]
    deploy = next(
        step
        for step in workflow["jobs"]["build"]["steps"]
        if step.get("name") == "Deploy to Vercel production"
    )
    assert deploy["if"].startswith("github.ref == 'refs/heads/main'")


def test_boundary_install_includes_local_science():
    script = _step("boundary-check", "Install boundary dependencies")["run"]
    for source in ("./science", "./packages/r4-teamengine-spi", "./r4"):
        assert f"-e {source}" in script


def test_ci_uses_runner_temp_instead_of_shared_tmp():
    prepared = False
    for job in _load(CI)["jobs"].values():
        for step in job["steps"]:
            script = step.get("run", "")
            if "mktemp" in script:
                assert '-p "$RUNNER_TEMP"' in script or "mktemp -d /var/tmp/r4." in script
            if step.get("name") == "Self-hosted PATH + python aliases (skip when hosted)":
                prepared = True
                runner_temp = 'echo "TMPDIR=$RUNNER_TEMP" >> "$GITHUB_ENV"' in script
                short_temp = 'echo "TMPDIR=$CI_TMPDIR" >> "$GITHUB_ENV"' in script
                assert any([runner_temp, short_temp])
    assert prepared


def test_r4_sdk_uses_a_real_short_private_tempdir_with_cleanup():
    setup = _step("test-r4", "Self-hosted PATH + python aliases (skip when hosted)")
    script = setup["run"]
    assert 'CI_TMPDIR="$(mktemp -d /var/tmp/r4.XXXXXXXX)"' in script
    assert 'test ! -L "$CI_TMPDIR"' in script
    assert 'test "$(stat -c %a "$CI_TMPDIR")" = 700' in script
    assert 'echo "CI_SHORT_TMPDIR=$CI_TMPDIR" >> "$GITHUB_ENV"' in script
    assert 'echo "TMPDIR=$CI_TMPDIR" >> "$GITHUB_ENV"' in script

    probe = _step("test-r4", "Verify isolated short TMPDIR (r4 sdk)")
    assert probe["if"] == "vars.CI_RUNS_ON != ''"
    assert "socket.AF_UNIX" in probe["run"]
    assert "test_unix_socket_proxy_has_pri0" in probe["run"]


def test_short_tmp_keeps_r4_sdk_socket_path_within_unix_limit():
    path = (
        "/var/tmp/r4.ABCDEFGH/pytest-of-ci-runner-ABCDEFGH/pytest-0/"
        "popen-gw1/test_unix_socket_proxy_has_pri0/p.sock"
    )
    assert len(path.encode()) == 107


def test_r4_sdk_short_tempdir_cleanup_is_scoped_and_always_runs():
    cleanup = _step("test-r4", "Clean short r4 SDK temp dir (self-hosted)")
    assert cleanup["if"] == "always() && vars.CI_RUNS_ON != ''"
    assert "/var/tmp/r4.*)" in cleanup["run"]
    assert "for attempt in 1 2 3 4 5" in cleanup["run"]
    assert 'if rm -rf -- "$CI_SHORT_TMPDIR"; then' in cleanup["run"]
    assert 'test ! -e "$CI_SHORT_TMPDIR"' in cleanup["run"]
    steps = _job_steps("test-r4")
    assert steps.index(cleanup) < steps.index(
        _step("test-r4", "Cancel the PR run on failure (fail-fast)")
    )


def test_r4_sdk_install_covers_sandbox_and_umrs_route_imports():
    script = _step("test-r4", "Install dependencies")["run"]
    assert "-e ./mcp-servers" in script
    for dependency in (
        "aiohttp>=3.14.4",
        "numpy",
        "langchain-community",
        "langchain-openai",
        "spacy",
        "torch",
        "python-multipart>=0.0.30",
    ):
        assert dependency in script
    for module in (
        "aiohttp",
        "langchain_community",
        "langchain_openai",
        "multipart",
        "numpy",
        "r4_mcp",
        "spacy",
        "torch",
    ):
        assert f"import {module}" in script


def test_umrs_uses_a_real_short_private_tempdir_and_socket_probe():
    setup = _step("test-umrs", "Self-hosted PATH + python aliases (skip when hosted)")
    script = setup["run"]
    assert 'CI_TMPDIR="$(mktemp -d /var/tmp/r4.XXXXXX)"' in script
    assert 'test ! -L "$CI_TMPDIR"' in script
    assert 'test "$(stat -c %a "$CI_TMPDIR")" = 700' in script
    assert 'echo "CI_SHORT_TMPDIR=$CI_TMPDIR" >> "$GITHUB_ENV"' in script
    assert 'echo "TMPDIR=$CI_TMPDIR" >> "$GITHUB_ENV"' in script

    probe = _step("test-umrs", "Verify isolated short TMPDIR (UMRS)")
    assert probe["if"] == "vars.CI_RUNS_ON != ''"
    assert "socket.AF_UNIX" in probe["run"]
    assert "test_an_allowed_path_passes_wit0/endpoint.sock" in probe["run"]


def test_umrs_pytest_root_bounds_both_endpoint_socket_paths():
    run_tests = _step("test-umrs", "Run UMRS tests (self-hosted)")["run"]
    assert '--basetemp="$CI_SHORT_TMPDIR/p"' in run_tests
    assert '--basetemp="$CI_TMPDIR/p"' not in run_tests
    probe = _step("test-umrs", "Verify isolated short TMPDIR (UMRS)")["run"]
    assert "p/popen-gw2/test_an_allowed_path_passes_wit0/endpoint.sock" in probe
    assert "p/popen-gw2/test_the_step_runs_with_its_so0/wd/reply/endpoint.sock" in probe
    assert 'shutil.rmtree(root / "p", ignore_errors=True)' in probe


def test_umrs_short_tempdir_cleanup_is_scoped_and_ordered():
    cleanup = _step("test-umrs", "Clean short UMRS temp dir (self-hosted)")
    assert cleanup["if"] == "always() && vars.CI_RUNS_ON != ''"
    assert "/var/tmp/r4.*)" in cleanup["run"]
    assert "for attempt in 1 2 3 4 5" in cleanup["run"]
    assert 'if rm -rf -- "$CI_SHORT_TMPDIR"; then' in cleanup["run"]
    assert 'test ! -e "$CI_SHORT_TMPDIR"' in cleanup["run"]
    steps = _job_steps("test-umrs")
    services = _step("test-umrs", "Stop test services")
    cancel = _step("test-umrs", "Cancel the PR run on failure (fail-fast)")
    assert steps.index(services) < steps.index(cleanup) < steps.index(cancel)


def test_umrs_assigns_a_stable_per_runner_service_suffix():
    suffix = _step("test-umrs", "Name isolated test services")["run"]
    assert "RUNNER_NAME" in suffix
    assert "GITHUB_JOB" in suffix
    assert "CI_SERVICE_SUFFIX=" in suffix
    assert "sha256sum" in suffix


def test_umrs_containers_have_job_safe_names_and_ephemeral_loopback_ports():
    expected = {
        "Start Postgres (ephemeral loopback port)": ("ci-pg", "5432"),
        "Start SeaweedFS (primary test S3, ADR-055)": ("ci-seaweed", "9000"),
    }
    for step_name, (container, port) in expected.items():
        script = _step("test-umrs", step_name)["run"]
        assert f'NAME="ci-{container.removeprefix("ci-")}-${{CI_SERVICE_SUFFIX}}"' in script
        assert "-p 127.0.0.1::" in script
        assert f'docker port "$NAME" {port}/tcp' in script
        assert '"$NAME"' in script


def test_umrs_postgres_start_uses_full_image_and_reports_launch_errors():
    script = _step("test-umrs", "Start Postgres (ephemeral loopback port)")["run"]
    assert "docker.io/pgvector/pgvector:pg15" in script
    assert '2>"$RUNNER_TEMP/ci-pg-start.err"' in script
    assert 'cat "$RUNNER_TEMP/ci-pg-start.err"' in script
    assert '"$started" != true' in script


def test_umrs_publishes_discovered_ports_for_later_steps():
    expected = {
        "Start Postgres (ephemeral loopback port)": "CI_PG_PORT",
        "Start SeaweedFS (primary test S3, ADR-055)": "CI_SEAWEED_PORT",
    }
    for step_name, variable in expected.items():
        assert f"{variable}=" in _step("test-umrs", step_name)["run"]
    seaweed = _step("test-umrs", "Start SeaweedFS (primary test S3, ADR-055)")["run"]
    assert "CI_SEAWEED_IAM_PORT=" in seaweed


def test_umrs_does_not_provision_a_minio_service():
    names = [step.get("name", "") for step in _job_steps("test-umrs")]
    assert not any("MinIO" in name for name in names)
    text = CI.read_text(encoding="utf-8")
    assert "minio/minio" not in text
    assert "CI_MINIO_PORT" not in text


def test_umrs_always_cleans_only_its_own_containers():
    steps = _job_steps("test-umrs")
    cleanup = _step("test-umrs", "Stop test services")
    assert cleanup["if"] == "always()"
    for name in ("ci-pg", "ci-seaweed"):
        assert f"{name}-${{CI_SERVICE_SUFFIX}}" in cleanup["run"]
    assert steps.index(cleanup) < steps.index(
        _step("test-umrs", "Cancel the PR run on failure (fail-fast)")
    )


def test_umrs_service_scripts_parse_as_bash():
    names = [
        "Name isolated test services",
        "Start Postgres (ephemeral loopback port)",
        "Start SeaweedFS (primary test S3, ADR-055)",
        "Stop test services",
    ]
    for name in names:
        script = _step("test-umrs", name)["run"]
        result = subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True)
        assert result.returncode == 0, f"{name}: {result.stderr}"
