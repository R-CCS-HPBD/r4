"""Deployment wiring of the active-project quota and admission wildcard."""

from pathlib import Path

import jinja2
import yaml
from ops_fixtures import FRONT_COMPOSE, FRONTS, GROUP_VARS

REPO_ROOT = Path(__file__).resolve().parents[1]
COMPOSE = FRONT_COMPOSE
TASKS = REPO_ROOT / "deploy/ansible/roles/front_end/tasks/umrs-front.yaml"
STANDALONE_COMPOSE = REPO_ROOT / "deploy/standalone/compose.yaml"
STANDALONE_HPC = REPO_ROOT / "deploy/standalone/site.hpc.example.yaml"
KEY = "UMRS_ACTIVE_PROJECTS_PER_USER_MAX"


def _env_items() -> list[dict]:
    tasks = yaml.safe_load(TASKS.read_text())
    items: list[dict] = []
    for task in tasks:
        lineinfile = task.get("ansible.builtin.lineinfile") if isinstance(task, dict) else None
        if isinstance(lineinfile, dict) and lineinfile.get("path") == "{{ umrs_front_env_file }}":
            items.extend(item for item in (task.get("loop") or []) if isinstance(item, dict))
    return items


def _active_project_limit_template() -> str:
    lines = [item["line"] for item in _env_items() if item.get("regexp") == f"^{KEY}="]
    assert len(lines) == 1
    return lines[0]


def test_converge_writes_the_active_project_limit_from_inventory():
    assert _active_project_limit_template() == (
        f"{KEY}={{{{ umrs_front_active_projects_per_user_max | default(30) | int(30) }}}}"
    )


def test_an_explicit_inventory_value_reaches_the_environment():
    variable = "umrs_front_active_projects_per_user_max"
    configured = yaml.safe_load(GROUP_VARS.read_text())[variable]
    rendered = (
        jinja2.Environment()
        .from_string(_active_project_limit_template())
        .render(**{variable: configured})
    )

    assert rendered == f"{KEY}=7"


def test_ansible_normalizes_malformed_and_rejects_negative_limits():
    variable = "umrs_front_active_projects_per_user_max"
    env = jinja2.Environment()
    line = env.from_string(_active_project_limit_template())
    assert line.render(**{variable: "not-a-number"}) == f"{KEY}=30"
    assert line.render(**{variable: "-1"}) == f"{KEY}=-1"
    assertion = "(umrs_front_active_projects_per_user_max | default(30) | int(30)) >= 0"
    assert assertion in TASKS.read_text()
    guard = env.from_string(f"{{{{ {assertion} }}}}")
    assert guard.render(**{variable: "not-a-number"}) == "True"
    assert guard.render(**{variable: "-1"}) == "False"


def test_front_servers_load_the_limit_without_a_compose_override():
    services = yaml.safe_load(COMPOSE.read_text())["services"]
    for front in FRONTS:
        service = services[f"umrs-server-{front}"]
        env_file = service.get("env_file")
        assert env_file == ".env" or ".env" in (env_file or []), front
        assert KEY not in (service.get("environment") or {}), front


def test_standalone_exposes_the_same_default_and_admits_future_projects():
    compose = yaml.safe_load(STANDALONE_COMPOSE.read_text())
    assert compose["services"]["umrs"]["environment"][KEY] == f"${{{KEY}:-30}}"
    hpc = yaml.safe_load(STANDALONE_HPC.read_text())
    assert hpc["scheduler"]["hpc_access"]["service_account"]["allowed_projects"] == [
        "*",
        "default",
    ]
