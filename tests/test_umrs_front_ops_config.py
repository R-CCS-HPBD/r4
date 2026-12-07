"""O-2: opt-in ops configuration is pinned, validated, and check-safe.

These tests are deliberately local: static Ansible contracts plus scratch Git
repositories for the reusable checkout script.  No managed host is contacted.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml
from ops_fixtures import FRONTS, GROUP_VARS, OPS_ROOT

REPO_ROOT = Path(__file__).resolve().parents[1]
ANSIBLE = REPO_ROOT / "deploy/ansible"
FRONT = ANSIBLE / "roles/front_end/tasks/umrs-front.yaml"
PLAYBOOK = ANSIBLE / "playbooks/umrs-front.yaml"
HPC_OPS = ANSIBLE / "roles/front_end/tasks/hpc-ops-sync.yaml"
HPC_OPS_CLUSTER = ANSIBLE / "roles/front_end/tasks/hpc-ops-sync-cluster.yaml"
SCRIPT = ANSIBLE / "roles/front_end/files/ops-checkout.sh"
ANSIBLE_PLAYBOOK = shutil.which("ansible-playbook")
REQUIRED_OPS_PATHS = (
    "sites/alpha-front/site.yaml",
    "sites/beta-front/site.yaml",
    "sites/alpha/pool-alpha.yaml",
    "fronts/umrs-front/docker-compose.yaml",
)
EXTERNAL_COMPOSE = str(OPS_ROOT / "fronts/umrs-front/docker-compose.yaml")
EXTERNAL_CONFIG_ROOT = str(OPS_ROOT / "sites")


class _AnsibleLoader(yaml.SafeLoader):
    """Read Ansible's non-standard unsafe scalar as ordinary YAML text."""


_AnsibleLoader.add_constructor("!unsafe", lambda loader, node: loader.construct_scalar(node))


def _load(path: Path):
    return yaml.load(path.read_text(), Loader=_AnsibleLoader)  # noqa: S506


def _named(tasks: list[dict], name: str) -> dict:
    return next(task for task in tasks if task.get("name") == name)


def _command(task: dict) -> str:
    body = task.get("ansible.builtin.command", {})
    return str(body if isinstance(body, str) else body.get("cmd", body.get("argv", "")))


def _when(task: dict) -> str:
    value = task.get("when", "")
    return " ".join(map(str, value)) if isinstance(value, list) else str(value)


def _run(
    args: list[str], cwd: Path, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, check=False)


def _git(cwd: Path, *args: str, env: dict[str, str]) -> str:
    result = _run(["git", *args], cwd, env)
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _ansible_play(root: Path, tasks: list[dict], variables: dict) -> Path:
    (root / "playbooks").mkdir(exist_ok=True)
    (root / "roles/front_end").mkdir(parents=True, exist_ok=True)
    files = root / "roles/front_end/files"
    if not files.exists():
        files.symlink_to(ANSIBLE / "roles/front_end/files", target_is_directory=True)
    play = [
        {
            "hosts": "localhost",
            "connection": "local",
            "gather_facts": False,
            "vars": variables,
            "tasks": tasks,
        }
    ]
    path = root / "playbooks/test.yaml"
    path.write_text(yaml.safe_dump(play, sort_keys=False, allow_unicode=True))
    return path


def _run_ansible(root: Path, tasks: list[dict], variables: dict, *, check: bool = False):
    if ANSIBLE_PLAYBOOK is None:
        pytest.skip("no ansible-playbook")
    play = _ansible_play(root, tasks, variables)
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(HOME=str(root), GIT_CONFIG_NOSYSTEM="1", ANSIBLE_NOCOLOR="1")
    args = [ANSIBLE_PLAYBOOK, "-i", "localhost,", str(play)]
    if check:
        args.append("--check")
    return _run(args, root, env)


def _ops_vars(root: Path, origin: Path, sha: str) -> dict:
    return {
        "umrs_front_clusters": list(FRONTS),
        "umrs_front_config_sources": dict.fromkeys(FRONTS, "ops"),
        "umrs_front_config_root": EXTERNAL_CONFIG_ROOT,
        "umrs_front_compose_file": EXTERNAL_COMPOSE,
        "umrs_front_rag_registry_venue": "alpha-front",
        "umrs_front_ops_required_paths": list(REQUIRED_OPS_PATHS),
        "ops_repo_checkout": str(root / "front-ops"),
        "ops_repo_controller_checkout": "",
        "ops_repo_url": f"file://{origin}",
        "ops_repo_target_sha": sha,
        "umrs_front_deploy_dir": str(root / "code-deploy"),
    }


def _hpc_ops_tasks_with_include_probe(marker: Path) -> list[dict]:
    """Replace the per-cluster checkout include with a local inclusion marker."""
    tasks = _load(HPC_OPS)
    include = _named(tasks, "Sync HPC login-node ops configuration for each selected front")
    include.pop("ansible.builtin.include_tasks")
    include["ansible.builtin.lineinfile"] = {
        "path": str(marker),
        "line": "{{ _cluster }}",
        "create": True,
    }
    return tasks


def _hpc_ops_vars(root: Path) -> dict:
    variables = _ops_vars(root, root / "unused", "a" * 40)
    variables["hpc_ops_sync_clusters"] = list(FRONTS)
    variables["umrs_front_slurm_delegation_enabled"] = True
    return variables


def _included_clusters(marker: Path) -> list[str]:
    return marker.read_text().splitlines() if marker.exists() else []


def _ops_early_tasks() -> list[dict]:
    tasks = _load(FRONT)
    end = next(
        index
        for index, task in enumerate(tasks)
        if task.get("name") == "Ops config — assert required paths exist at the pinned commit"
    )
    return tasks[: end + 1]


def _selector_tasks() -> list[dict]:
    names = {
        "External config — normalize the required front roster",
        "Ops config — normalize source selectors",
        "Ops config — resolve front sources and compose paths",
        "Ops config — validate selectors and pinned revision",
    }
    return [task for task in _load(FRONT) if task.get("name") in names]


def test_front_uses_explicit_external_config_root_without_a_code_fallback() -> None:
    facts = _named(_load(FRONT), "Ops config — resolve front sources and compose paths")
    values = facts["ansible.builtin.set_fact"]
    assert values["UMRS_FRONT_CONFIG_ROOT"] == "{{ umrs_front_config_root }}"
    assert "'..'" not in str(values)
    assert "ops_repo_checkout ~ '/sites'" not in str(values)


def test_front_selects_an_explicit_external_compose_fail_closed() -> None:
    facts = _named(_load(FRONT), "Ops config — resolve front sources and compose paths")
    values = facts["ansible.builtin.set_fact"]
    assert values["UMRS_FRONT_COMPOSE_FILE"] == "{{ umrs_front_compose_file }}"
    assert "umrs_front_deploy_dir ~ '/docker-compose.yaml'" not in str(values)
    assert "ops_repo_checkout ~ '/fronts/umrs-front/docker-compose.yaml'" not in str(values)
    assert values["umrs_front_ops_required"]


def test_front_validates_roster_paths_sources_and_pin() -> None:
    validate = _named(_load(FRONT), "Ops config — validate selectors and pinned revision")
    assert "code" in str(validate)
    assert "ops" in str(validate)
    assert "umrs_front_config_root" in str(validate)
    assert "umrs_front_compose_file" in str(validate)
    assert "^[0-9a-f]{40}$" in str(validate)


def test_front_orders_config_validation_before_consumption() -> None:
    tasks = _load(FRONT)
    names = [task.get("name", "") for task in tasks]
    sync = names.index("Ops config — synchronize the front checkout")
    persist = names.index("Ops config — persist compose paths in .env")
    setup = names.index("Run setup.sh (first-time venv + .env creation)")
    start = names.index("Run start.sh (harness bring-up)")
    selected = names.index("Ops config — assert required paths exist at the pinned commit")
    assert sync < setup < persist < start
    assert sync < selected < start
    assert "ansible.builtin.stat" not in str(tasks[:selected])


def test_target_pin_validation_consumes_the_external_required_path_manifest() -> None:
    validate = _named(_load(FRONT), "Ops config — validate selectors and pinned revision")
    assert (
        validate["vars"]["_required_paths"] == "{{ umrs_front_ops_required_paths | default([]) }}"
    )
    assert REQUIRED_OPS_PATHS[0] not in FRONT.read_text()
    inspect = _named(_load(FRONT), "Ops config — inspect required paths at the pinned front commit")
    assert inspect["loop"] == "{{ umrs_front_ops_required_paths }}"


def test_zero_input_refuses_before_falling_back_to_any_roster_or_code_compose(
    tmp_path: Path,
) -> None:
    result = _run_ansible(tmp_path, _selector_tasks(), {})
    assert result.returncode != 0
    output = result.stdout + result.stderr
    assert "External front configuration is required" in output
    assert "umrs_front_config_root" in output
    assert not (tmp_path / "front-ops").exists()


@pytest.mark.parametrize(
    ("name", "checkout"),
    [
        ("Ops config — inspect required paths at the pinned front commit", "ops_repo_checkout"),
        (
            "Ops config — inspect required paths at the pinned controller commit",
            "ops_repo_controller_checkout",
        ),
    ],
)
def test_target_pin_validation_uses_read_only_cat_file(name: str, checkout: str) -> None:
    task = _named(_load(FRONT), name)
    command = _command(task)
    assert "cat-file" in command
    assert "-e" in command
    assert "ops_repo_target_sha" in command
    assert checkout in command
    assert task["changed_when"] is False
    assert task["failed_when"] is False
    assert task["check_mode"] is False


def test_target_pin_assertion_uses_only_command_result_codes() -> None:
    assertion = _named(
        _load(FRONT), "Ops config — assert required paths exist at the pinned commit"
    )
    assert "item.rc == 0" in str(assertion["ansible.builtin.assert"]["that"])
    assert ".stat." not in str(assertion)


def test_one_registered_env_task_persists_compose_path_and_restarts() -> None:
    tasks = _load(FRONT)
    persist = _named(tasks, "Ops config — persist compose paths in .env")
    decision = _named(tasks, "Decide whether full lifecycle reconciliation is required")
    restart = _named(
        tasks, "Run start.sh --server (restart servers only, code or packages updated)"
    )
    assert persist["register"] == "umrs_front_ops_env"
    assert persist["diff"] is False
    assert "UMRS_FRONT_COMPOSE_FILE" in str(persist)
    assert "umrs_front_ops_env.changed" in str(decision["ansible.builtin.set_fact"])
    assert "umrs_front_ops_env.changed" not in _when(restart)
    assert persist["ansible.builtin.lineinfile"]["path"] == "{{ umrs_front_env_file }}"


def test_the_registered_env_task_persists_the_shared_config_root() -> None:
    persist = _named(_load(FRONT), "Ops config — persist compose paths in .env")
    assert "UMRS_FRONT_CONFIG_ROOT" in str(persist)


def test_rag_registry_venue_is_required_and_persisted_without_a_provider_default() -> None:
    tasks = _load(FRONT)
    validate = _named(tasks, "Ops config — validate selectors and pinned revision")
    test_vars = yaml.safe_load(GROUP_VARS.read_text())
    assert validate["vars"]["_rag_registry_venue"] == (
        "{{ umrs_front_rag_registry_venue | default('') | string | trim }}"
    )
    auth = _named(tasks, "Persist umrs-front OIDC and ZMQ auth settings into .env")
    entries = auth["loop"]
    entry = next(item for item in entries if item["regexp"] == "^UMRS_RAG_REGISTRY_VENUE=")
    assert entry["line"] == "UMRS_RAG_REGISTRY_VENUE={{ umrs_front_rag_registry_venue }}"
    assert test_vars["umrs_front_rag_registry_venue"] == "alpha-front"


@pytest.mark.parametrize(
    "name",
    ["Run setup.sh (first-time venv + .env creation)", "Run start.sh (harness bring-up)"],
)
def test_runtime_scripts_stay_in_the_code_deploy_dir(name: str) -> None:
    task = _named(_load(FRONT), name)
    assert task["ansible.builtin.command"]["chdir"] == "{{ umrs_front_deploy_dir }}"


def _start_recorder_tasks(root: Path) -> list[dict]:
    tasks = _load(FRONT)
    names = (
        "Decide whether full lifecycle reconciliation is required",
        "Run start.sh (harness bring-up)",
        "Run start.sh --server (restart servers only, code or packages updated)",
    )
    selected = [_named(tasks, name) for name in names]
    for task, marker in zip(selected[1:], ("full-start-ran", "server-start-ran"), strict=True):
        task["ansible.builtin.command"] = {
            "cmd": f"bash {marker}.sh",
            "chdir": str(root),
        }
        task["environment"] = {}
        (root / f"{marker}.sh").write_text(f"printf ran > {marker}\n")
    return selected


@pytest.mark.parametrize(
    ("checkout_changed", "env_changed", "code_changed", "force_full", "expected"),
    [
        (True, False, True, False, "full-start-ran"),
        (False, True, False, False, "full-start-ran"),
        (True, True, True, False, "full-start-ran"),
        (False, False, True, False, "server-start-ran"),
        (False, False, False, True, "full-start-ran"),
        (False, False, False, False, "none"),
    ],
)
def test_start_lifecycle_is_exclusive(
    tmp_path: Path,
    checkout_changed: bool,
    env_changed: bool,
    code_changed: bool,
    force_full: bool,
    expected: str,
) -> None:
    variables = {
        "all_requested_healthy": True,
        "umrs_front_ops_checkout": {"changed": checkout_changed},
        "umrs_front_ops_env": {"changed": env_changed},
        "umrs_code_changed": code_changed,
        "umrs_front_force_full_start": force_full,
        "setup_result": {"changed": False},
    }
    result = _run_ansible(tmp_path, _start_recorder_tasks(tmp_path), variables)
    assert result.returncode == 0, result.stdout + result.stderr
    for marker in ("full-start-ran", "server-start-ran"):
        assert (tmp_path / marker).exists() is (marker == expected)


@pytest.mark.parametrize(("checkout_changed", "env_changed"), [(False, True), (True, False)])
def test_failed_ops_full_start_fails_converge(
    tmp_path: Path, checkout_changed: bool, env_changed: bool
) -> None:
    tasks = _start_recorder_tasks(tmp_path)
    tasks.append(_named(_load(FRONT), "Fail when start.sh did not succeed"))
    (tmp_path / "full-start-ran.sh").write_text("exit 23\n")
    variables = {
        "all_requested_healthy": True,
        "umrs_front_ops_checkout": {"changed": checkout_changed},
        "umrs_front_ops_env": {"changed": env_changed},
        "umrs_code_changed": False,
        "setup_result": {"changed": False},
    }
    result = _run_ansible(tmp_path, tasks, variables)
    assert result.returncode != 0, result.stdout + result.stderr
    assert "start.sh failed with rc=23" in result.stdout + result.stderr
    assert not (tmp_path / "server-start-ran").exists()


def test_complete_ops_sync_is_a_prerequisite_to_front_deploy() -> None:
    plays = _load(PLAYBOOK)
    names = [play["name"] for play in plays]
    code = names.index("umrs-front (all HPC systems) — HPC login-node code sync")
    ops = names.index("umrs-front (all HPC systems) — HPC login-node ops sync")
    deploy = names.index("umrs-front (multi-cluster) — deploy")
    assert code < ops < deploy
    play = plays[ops]
    assert play["vars"]["hpc_ops_sync_clusters"] == "{{ umrs_front_clusters }}"
    assert "hpc_code_sync_clusters" not in str(play["vars"])
    raw = _named(_load(HPC_OPS), "HPC ops-sync — build the external roster and requested list")
    assert "hpc_code_sync_clusters" not in str(raw)


def test_mixed_code_ops_selection_is_refused(tmp_path: Path) -> None:
    variables = _ops_vars(tmp_path, tmp_path / "unused", "a" * 40)
    variables["umrs_front_config_sources"] = {FRONTS[0]: "ops", FRONTS[1]: "code"}
    result = _run_ansible(tmp_path, _selector_tasks(), variables)
    assert result.returncode != 0
    assert "mixed code/ops" in result.stdout + result.stderr


def test_complete_external_ops_selection_is_accepted(tmp_path: Path) -> None:
    variables = _ops_vars(tmp_path, tmp_path / "unused", "a" * 40)
    result = _run_ansible(tmp_path, _selector_tasks(), variables)
    assert result.returncode == 0, result.stdout + result.stderr


def test_missing_rag_registry_venue_is_refused_before_runtime_use(tmp_path: Path) -> None:
    variables = _ops_vars(tmp_path, tmp_path / "unused", "a" * 40)
    variables.pop("umrs_front_rag_registry_venue")
    result = _run_ansible(tmp_path, _selector_tasks(), variables)
    assert result.returncode != 0
    assert "umrs_front_rag_registry_venue" in result.stdout + result.stderr


def test_ops_include_stays_reachable_for_apply_time_validation() -> None:
    plays = _load(PLAYBOOK)
    code = plays[1]["tasks"][0]
    ops = plays[2]["tasks"][0]
    assert _when(code) == "umrs_front_hpc_code_sync_enabled | default(true) | bool"
    assert _when(ops) == ""
    assert "hpc_code_sync_enabled" not in str(ops)
    assert "slurm_delegation_enabled" not in str(ops)


def test_disabled_code_sync_and_delegation_do_not_suppress_generic_ops_fronts(
    tmp_path: Path,
) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables["umrs_front_hpc_code_sync_enabled"] = False
    variables["umrs_front_slurm_delegation_enabled"] = False
    variables[f"umrs_front_{FRONTS[1]}_slurm_delegation_enabled"] = False
    for front in FRONTS:
        variables[f"umrs_front_{front}_hpc_code_sync_enabled"] = False
        variables[f"umrs_front_{front}_slurm_delegation_enabled"] = False
    result = _run_ansible(tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables)
    assert result.returncode == 0, result.stdout + result.stderr
    assert _included_clusters(marker) == list(FRONTS)


INCOMPLETE_OPS_SYNC = [
    ({"hpc_ops_sync_clusters": [FRONTS[0]]}, "narrowed"),
    ({"umrs_front_hpc_ops_sync_enabled": False}, "global-disable"),
    ({f"umrs_front_{FRONTS[1]}_hpc_ops_sync_enabled": False}, "per-front-disable"),
]


@pytest.mark.parametrize(("override", "_case"), INCOMPLETE_OPS_SYNC, ids=lambda value: str(value))
def test_ops_apply_refuses_incomplete_hpc_sync(tmp_path: Path, override: dict, _case: str) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables.update(override)
    result = _run_ansible(tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables)
    assert result.returncode != 0, result.stdout + result.stderr
    assert "complete externally declared front set" in result.stdout + result.stderr
    assert not marker.exists()


@pytest.mark.parametrize(("override", "_case"), INCOMPLETE_OPS_SYNC, ids=lambda value: str(value))
def test_check_allows_incomplete_hpc_sync_without_activation(
    tmp_path: Path, override: dict, _case: str
) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables.update(override)
    result = _run_ansible(
        tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables, check=True
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert not marker.exists()


def test_non_ops_apply_allows_disabled_hpc_sync(tmp_path: Path) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables["umrs_front_config_sources"] = dict.fromkeys(FRONTS, "code")
    variables["umrs_front_hpc_ops_sync_enabled"] = False
    result = _run_ansible(tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables)
    assert result.returncode == 0, result.stdout + result.stderr
    assert _included_clusters(marker) == []


def test_per_cluster_ops_default_is_global_not_code_sync_or_delegation() -> None:
    tasks = _load(HPC_OPS)
    filtered = _named(tasks, "Filter HPC ops-sync clusters to enabled ops fronts")
    normalized = _named(tasks, "HPC ops-sync — normalize source selectors over the external roster")
    text = str(filtered)
    assert "_hpc_ops_sync_enabled" in text
    assert "default=umrs_front_hpc_ops_sync_enabled" in text
    assert "_hpc_code_sync_enabled" not in text
    assert "_slurm_delegation_enabled" not in text
    assert "_hpc_ops_sources" in text
    assert "umrs_front_config_sources" in str(normalized)
    assert "default({})).get(item, 'ops')" in str(normalized)


def test_unknown_source_key_is_refused_before_any_hpc_checkout_include(tmp_path: Path) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables["umrs_front_config_sources"]["unknown"] = "code"
    result = _run_ansible(tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables)
    assert result.returncode != 0
    assert "may name only those fronts" in result.stdout + result.stderr
    assert not marker.exists()


@pytest.mark.parametrize("bad_value", ["code", "invalid"])
def test_bad_source_value_is_refused_before_any_hpc_checkout_include(
    tmp_path: Path, bad_value: str
) -> None:
    marker = tmp_path / "included"
    variables = _hpc_ops_vars(tmp_path)
    variables["umrs_front_config_sources"][FRONTS[0]] = bad_value
    result = _run_ansible(tmp_path, _hpc_ops_tasks_with_include_probe(marker), variables)
    assert result.returncode != 0
    assert "may name only those fronts" in result.stdout + result.stderr
    assert not marker.exists()


def test_hpc_cluster_sync_matches_code_sync_ssh_and_shared_path() -> None:
    resolve = _named(_load(HPC_OPS_CLUSTER), "{{ _cluster }} — resolve HPC ops-sync SSH + paths")
    text = str(resolve)
    assert "_hpc_ssh_target" in text
    assert "_ssh_target" in text
    assert "_ssh_user" in text
    assert "_hpc_repo_dir" in text
    ops_dir = str(
        _named(
            _load(HPC_OPS_CLUSTER),
            "{{ _cluster }} — resolve the HPC ops checkout beside the repo dir",
        )
    )
    assert "_hpc_repo_dir" in ops_dir
    assert "dirname" in ops_dir
    assert "/r4-ops" in ops_dir


def test_hpc_cluster_sync_streams_the_detached_ops_pin_over_ssh() -> None:
    sync = _named(
        _load(HPC_OPS_CLUSTER), "{{ _cluster }} — synchronize the login-node ops checkout"
    )
    argv = _command(sync)
    assert "ssh" in argv
    assert "bash" in argv
    assert "-s" in argv
    assert "ops_repo_url" in argv
    assert "ops_repo_target_sha" in argv
    assert "ansible_check_mode" in argv
    assert sync.get("check_mode") is False


def _scratch_origin(root: Path) -> tuple[Path, dict[str, str], str, str]:
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        HOME=str(root),
        GIT_CONFIG_NOSYSTEM="1",
        GIT_AUTHOR_NAME="ops-test",
        GIT_AUTHOR_EMAIL="ops-test@example.invalid",
        GIT_COMMITTER_NAME="ops-test",
        GIT_COMMITTER_EMAIL="ops-test@example.invalid",
    )
    origin = root / "origin.git"
    source = root / "source"
    _git(root, "init", "-q", "--bare", str(origin), env=env)
    _git(root, "clone", "-q", str(origin), str(source), env=env)
    (source / "site.yaml").write_text("first\n")
    for relative in REQUIRED_OPS_PATHS:
        path = source / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("first\n")
    _git(source, "add", "site.yaml", *REQUIRED_OPS_PATHS, env=env)
    _git(source, "commit", "-qm", "first", env=env)
    first = _git(source, "rev-parse", "HEAD", env=env)
    _git(source, "push", "-q", "origin", "HEAD:main", env=env)
    (source / "site.yaml").write_text("second\n")
    _git(source, "commit", "-qam", "second", env=env)
    second = _git(source, "rev-parse", "HEAD", env=env)
    _git(source, "push", "-q", "origin", "HEAD:main", env=env)
    return origin, env, first, second


def _checkout(checkout: Path, origin: Path, sha: str, mode: str, env: dict[str, str]):
    return _run(["bash", str(SCRIPT), str(checkout), str(origin), sha, mode], checkout.parent, env)


def test_script_check_missing_checkout_never_clones(tmp_path: Path) -> None:
    assert SCRIPT.is_file()
    origin, env, first, _ = _scratch_origin(tmp_path)
    checkout = tmp_path / "checkout"
    result = _checkout(checkout, origin, first, "check", env)
    assert result.returncode == 0, result.stderr
    assert "would clone on apply" in result.stdout
    assert not checkout.exists()


def test_script_check_existing_checkout_never_checks_out(tmp_path: Path) -> None:
    origin, env, first, second = _scratch_origin(tmp_path)
    checkout = tmp_path / "checkout"
    assert _checkout(checkout, origin, first, "apply", env).returncode == 0
    before = _git(checkout, "rev-parse", "HEAD", env=env)
    result = _checkout(checkout, origin, second, "check", env)
    assert result.returncode == 0, result.stderr
    assert _git(checkout, "rev-parse", "HEAD", env=env) == before == first
    assert (checkout / "site.yaml").read_text() == "first\n"
    assert "would checkout" in result.stdout


def test_script_apply_detaches_the_exact_sha_and_is_idempotent(tmp_path: Path) -> None:
    origin, env, first, second = _scratch_origin(tmp_path)
    checkout = tmp_path / "checkout"
    applied = _checkout(checkout, origin, first, "apply", env)
    assert applied.returncode == 0, applied.stderr
    assert _git(checkout, "rev-parse", "HEAD", env=env) == first != second
    assert _run(["git", "symbolic-ref", "-q", "HEAD"], checkout, env).returncode != 0
    assert (checkout / "site.yaml").read_text() == "first\n"
    again = _checkout(checkout, origin, first, "apply", env)
    assert again.returncode == 0, again.stderr
    assert "OPS_CHECKOUT_UNCHANGED" in again.stdout
    assert _git(checkout, "rev-parse", "HEAD", env=env) == first


def test_script_apply_content_only_sha_update_reports_changed(tmp_path: Path) -> None:
    origin, env, first, second = _scratch_origin(tmp_path)
    checkout = tmp_path / "checkout"
    assert _checkout(checkout, origin, first, "apply", env).returncode == 0
    moved = _checkout(checkout, origin, second, "apply", env)
    assert moved.returncode == 0, moved.stderr
    assert "OPS_CHECKOUT_CHANGED" in moved.stdout
    assert _git(checkout, "rev-parse", "HEAD", env=env) == second
    assert (checkout / "site.yaml").read_text() == "second\n"


@pytest.mark.parametrize("dirty_kind", ["tracked", "untracked"])
def test_script_apply_refuses_dirty_or_untracked_content(tmp_path: Path, dirty_kind: str) -> None:
    origin, env, first, second = _scratch_origin(tmp_path)
    checkout = tmp_path / "checkout"
    assert _checkout(checkout, origin, first, "apply", env).returncode == 0
    if dirty_kind == "tracked":
        (checkout / "site.yaml").write_text("local edit\n")
    else:
        (checkout / "untracked").write_text("keep me\n")
    result = _checkout(checkout, origin, second, "apply", env)
    assert result.returncode != 0
    assert "dirty or untracked" in result.stderr
    assert _git(checkout, "rev-parse", "HEAD", env=env) == first
    assert (checkout / "site.yaml").read_text() == (
        "local edit\n" if dirty_kind == "tracked" else "first\n"
    )


def test_initial_check_requires_a_controller_checkout(tmp_path: Path) -> None:
    origin, _, _, second = _scratch_origin(tmp_path)
    variables = _ops_vars(tmp_path, origin, second)
    result = _run_ansible(tmp_path, _ops_early_tasks(), variables, check=True)
    assert result.returncode != 0
    assert "ops_repo_controller_checkout" in result.stdout + result.stderr
    assert not (tmp_path / "front-ops").exists()


def test_initial_check_validates_the_controller_pin_without_cloning(tmp_path: Path) -> None:
    origin, _, _, second = _scratch_origin(tmp_path)
    variables = _ops_vars(tmp_path, origin, second)
    variables["ops_repo_controller_checkout"] = str(tmp_path / "source")
    result = _run_ansible(tmp_path, _ops_early_tasks(), variables, check=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "pinned controller commit" in result.stdout
    assert not (tmp_path / "front-ops").exists()


def test_existing_check_validates_target_tree_not_the_old_worktree(tmp_path: Path) -> None:
    origin, env, first, _ = _scratch_origin(tmp_path)
    checkout = tmp_path / "front-ops"
    assert _checkout(checkout, origin, first, "apply", env).returncode == 0
    source = tmp_path / "source"
    missing = REQUIRED_OPS_PATHS[0]
    _git(source, "rm", "-q", missing, env=env)
    _git(source, "commit", "-qm", "remove required site", env=env)
    target = _git(source, "rev-parse", "HEAD", env=env)
    _git(source, "push", "-q", "origin", "HEAD:main", env=env)
    result = _run_ansible(
        tmp_path, _ops_early_tasks(), _ops_vars(tmp_path, origin, target), check=True
    )
    assert result.returncode != 0
    assert missing in result.stdout + result.stderr
    assert _git(checkout, "rev-parse", "HEAD", env=env) == first
    assert (checkout / missing).is_file()


def test_initial_apply_validates_the_clone_and_is_idempotent(tmp_path: Path) -> None:
    origin, env, _, second = _scratch_origin(tmp_path)
    variables = _ops_vars(tmp_path, origin, second)
    tasks = _ops_early_tasks()
    first = _run_ansible(tmp_path, tasks, variables)
    assert first.returncode == 0, first.stdout + first.stderr
    checkout = tmp_path / "front-ops"
    assert _git(checkout, "rev-parse", "HEAD", env=env) == second
    assert "changed=1" in first.stdout
    again = _run_ansible(tmp_path, tasks, variables)
    assert again.returncode == 0, again.stdout + again.stderr
    assert "changed=0" in again.stdout
    assert _git(checkout, "rev-parse", "HEAD", env=env) == second


def test_script_has_no_destructive_or_branch_tip_fallback_and_parses() -> None:
    text = SCRIPT.read_text()
    for forbidden in ("git reset", "git stash", "git clean", "git pull", "git switch"):
        assert forbidden not in text
    assert 'fetch --quiet --no-tags "$OPS_URL" "$OPS_SHA"' in text
    result = _run(["bash", "-n", str(SCRIPT)], REPO_ROOT)
    assert result.returncode == 0, result.stderr


def _self_referencing_set_facts(path: Path) -> list[str]:
    """Keys whose template names another key set in the same set_fact task."""
    found = []
    for task in _load(path):
        facts = task.get("ansible.builtin.set_fact") or {}
        for key, template in facts.items():
            others = [
                k for k in facts if k != key and re.search(rf"\b{re.escape(k)}\b", str(template))
            ]
            found.extend(f"{task.get('name')}: {key} reads {other}" for other in others)
    return found


@pytest.mark.parametrize(
    "path",
    [HPC_OPS_CLUSTER, ANSIBLE / "roles/front_end/tasks/hpc-code-sync-cluster.yaml"],
    ids=["ops-sync", "code-sync"],
)
def test_per_cluster_set_facts_never_read_a_key_they_set(path: Path) -> None:
    # Inside one set_fact a template sees the key's PREVIOUS value: the first
    # O-3 apply (2026-12-05) derived rccs's ops dir from bdrt's _hpc_repo_dir.
    assert _self_referencing_set_facts(path) == []
