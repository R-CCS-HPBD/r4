"""Fail-closed contracts for generic front-end inventory inputs.

Only synthetic alpha/beta values are used. The local plays stop after input
resolution/validation, before any host command, file write or service action.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml
from ops_fixtures import GROUP_VARS, PRIMARY, SECONDARY

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "deploy/ansible/roles/front_end/tasks"
BACKUPS = TASKS / "backups.yaml"
DIAG = TASKS / "diag.yaml"
HPC_CODE = TASKS / "hpc-code-sync.yaml"
OBSERVABILITY = TASKS / "observability.yaml"
FRONT = TASKS / "umrs-front.yaml"
DEFAULT_MCP = (
    ROOT / "deploy/ansible/roles/front_end/templates/default-mcp/umrs-default-mcp.service.j2"
)
ANSIBLE = shutil.which("ansible-playbook")


class _AnsibleLoader(yaml.SafeLoader):
    """Parse Ansible's unsafe scalar marker without evaluating anything."""


_AnsibleLoader.add_constructor("!unsafe", lambda loader, node: loader.construct_scalar(node))


def _load(path: Path) -> list[dict]:
    return yaml.load(path.read_text(), Loader=_AnsibleLoader)  # noqa: S506


def _run_early(
    tmp_path: Path, task_file: Path, count: int, variables: dict, *, facts: bool = False
) -> subprocess.CompletedProcess[str]:
    if ANSIBLE is None:
        pytest.skip("no ansible-playbook")
    play = [
        {
            "hosts": "localhost",
            "connection": "local",
            "gather_facts": facts,
            "gather_subset": ["!all", "!min", "env"],
            "vars": variables,
            "tasks": _load(task_file)[:count],
        }
    ]
    (tmp_path / "playbooks").mkdir(parents=True, exist_ok=True)
    path = tmp_path / "playbooks/test.yaml"
    path.write_text(yaml.safe_dump(play, sort_keys=False))
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(HOME=str(tmp_path), GIT_CONFIG_NOSYSTEM="1", ANSIBLE_NOCOLOR="1")
    return subprocess.run(
        [ANSIBLE, "-i", "localhost,", str(path)],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )


def test_backup_directory_is_required_before_any_file_task(tmp_path: Path) -> None:
    result = _run_early(tmp_path, BACKUPS, 2, {}, facts=True)

    assert result.returncode != 0
    assert "Set umrs_front_backup_dir in the external inventory" in result.stdout
    assert not (tmp_path / ".local").exists()


def test_explicit_backup_directory_passes_input_validation(tmp_path: Path) -> None:
    """With the play's own facts only, as in the documented backup-only run
    (``--tags backups``), which skips the tasks that probe the home folder."""
    fixture = yaml.safe_load(GROUP_VARS.read_text())

    result = _run_early(
        tmp_path,
        BACKUPS,
        2,
        {"umrs_front_backup_dir": fixture["umrs_front_backup_dir"]},
        facts=True,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert fixture["umrs_front_backup_dir"] == "/srv/fixture/backups"


def test_backup_script_and_summary_have_no_implicit_backup_path() -> None:
    template = (TASKS.parent / "templates/backup/umrs-backup.sh.j2").read_text()
    backup_tasks = BACKUPS.read_text()
    front = FRONT.read_text()

    assert 'BACKUP_DIR="{{ umrs_front_backup_dir_effective | mandatory }}"' in template
    assert "require an explicit persistent backup directory" in backup_tasks
    assert "umrs_front_backup_dir_effective | default('disabled;" in front


def test_diag_resolves_and_validates_the_external_roster() -> None:
    tasks = _load(DIAG)
    resolve, validate = tasks[:2]

    assert (
        resolve["ansible.builtin.set_fact"]["umrs_front_diag_roster"] == "{{ _umrs_diag_roster }}"
    )
    assert "umrs_front_clusters | default([])" in str(resolve)
    assert "umrs_front_diag_roster | length > 0" in str(validate)


def test_diag_logs_and_probes_use_external_containers() -> None:
    tasks = _load(DIAG)
    logs = next(task for task in tasks if task.get("name", "").startswith("Diag — error tail per"))
    probes = next(
        task
        for task in tasks
        if task.get("name") == "Diag — command probes (host shell, read-only)"
    )
    assert logs["loop"] == "{{ umrs_front_diag_containers_effective }}"
    assert "umrs_front_diag_probe_container_effective" in str(probes)


def test_diag_refuses_an_empty_roster_and_accepts_synthetic_fronts(tmp_path: Path) -> None:
    missing = _run_early(tmp_path / "missing", DIAG, 2, {"umrs_front_diag": True})
    assert missing.returncode != 0
    assert "non-empty external umrs_front_clusters roster" in missing.stdout

    supplied = _run_early(
        tmp_path / "supplied",
        DIAG,
        2,
        {"umrs_front_diag": True, "umrs_front_clusters": [PRIMARY, SECONDARY]},
    )
    assert supplied.returncode == 0, supplied.stdout + supplied.stderr


def test_hpc_code_sync_requires_a_nonempty_external_roster(tmp_path: Path) -> None:
    missing = _run_early(tmp_path / "missing", HPC_CODE, 3, {})
    assert missing.returncode != 0
    assert "No default production front is selected" in missing.stdout

    supplied = _run_early(
        tmp_path / "supplied", HPC_CODE, 3, {"umrs_front_clusters": [PRIMARY, SECONDARY]}
    )
    assert supplied.returncode == 0, supplied.stdout + supplied.stderr


def test_observability_requires_external_host_label_and_roster(tmp_path: Path) -> None:
    missing = _run_early(
        tmp_path / "missing", OBSERVABILITY, 2, {"umrs_front_clusters": [PRIMARY, SECONDARY]}
    )
    assert missing.returncode != 0
    assert "explicit umrs_front_obs_host_label" in missing.stdout

    fixture = yaml.safe_load(GROUP_VARS.read_text())
    supplied = _run_early(tmp_path / "supplied", OBSERVABILITY, 2, dict(fixture))
    assert supplied.returncode == 0, supplied.stdout + supplied.stderr


def test_default_mcp_unit_requires_external_gateway_inputs() -> None:
    text = DEFAULT_MCP.read_text()

    assert "umrs_front_default_mcp_gateway_url | mandatory" in text
    assert "umrs_front_default_mcp_gateway_ports | mandatory" in text
    assert "umrs_front_default_mcp_rikyu_host | default('')" in text
    assert "default([umrs_front_" not in text
