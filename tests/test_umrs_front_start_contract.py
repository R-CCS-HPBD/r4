"""The front role supplies everything UMRS start.sh/stop.sh require (2026-12-05).

UMRS #193 (dbee04d9) removed start.sh's built-in roster, per-cluster port,
database, SSH-target and ``<C>_S3_REVERSE_SPEC`` defaults: start.sh exits with
"set UMRS_FRONT_CLUSTERS ..." unless the environment or .env carries them, and
stop.sh reads UMRS_FRONT_CLUSTERS from .env. The O-3 role (PR #1090) wrote only
the compose paths, so the first apply at the new pin would have failed on every
stage (ADR-107 O-3 cutover plan, fix A2).

``start-contract.yaml`` resolves the values from inventory for every roster
cluster and refuses a missing one; ``umrs-front.yaml`` persists them in .env.
Only synthetic alpha/beta values are used; the plays run locally on a scratch
.env and never touch a host.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "deploy/ansible/roles/front_end/tasks"
CONTRACT = TASKS / "start-contract.yaml"
FRONT = TASKS / "umrs-front.yaml"
UMRS_START = ROOT / "umrs/deploy/umrs-front/start.sh"
MARK = "CONTRACT_JSON="
START_TASKS = (
    "Run start.sh (harness bring-up)",
    "Run start.sh --server (restart servers only, code or packages updated)",
    "Restart UMRS servers when JWT secret changed",
)

INVENTORY = {
    "umrs_front_cluster_roster": ["alpha", "beta-two"],
    "umrs_front_rag_registry_venue": "alpha-front",
    "umrs_front_alpha_http_port": 18000,
    "umrs_front_alpha_zmq_port": 18001,
    "umrs_front_alpha_data_port_range": "18010-18012",
    "umrs_front_postgres_db_alpha": "inventory_alpha",
    "umrs_front_alpha_ssh_target": "login-a.test",
    "umrs_front_alpha_ssh_user": "svc",
    "umrs_front_alpha_s3_reverse_spec": "127.0.0.1:19000:127.0.0.1:9000",
    "umrs_front_beta_two_http_port": 18100,
    "umrs_front_beta_two_zmq_port": 18101,
    "umrs_front_beta_two_data_port_range": "18110-18112",
    "umrs_front_postgres_db_beta_two": "inventory_beta",
    "umrs_front_beta_two_s3_tunnel_enabled": False,
    "umrs_front_beta_two_site_config": "/srv/fixture/sites/beta/site.yaml",
}


def _load(path: Path) -> list[dict]:
    return yaml.safe_load(path.read_text())


def _named(tasks: list[dict], name: str) -> dict:
    hits = [task for task in tasks if task.get("name") == name]
    assert len(hits) == 1, name
    return hits[0]


def _fake_podman(tmp_path: Path, containers: tuple[str, ...] | None) -> Path:
    """A `podman` on PATH that lists the given container names, or fails
    (exit 125) when containers is None. The real podman is never called."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    names = tmp_path / "containers.txt"
    names.write_text("".join(f"{name}\n" for name in containers or ()))
    script = bin_dir / "podman"
    body = f'cat "{names}"' if containers is not None else "echo 'podman: no socket' >&2; exit 125"
    script.write_text(f"#!/bin/sh\n{body}\n")
    script.chmod(0o755)
    return bin_dir


def _run(
    tmp_path: Path,
    variables: dict,
    env_text: str = "",
    containers: tuple[str, ...] | None = (),
) -> subprocess.CompletedProcess[str]:
    ansible = shutil.which("ansible-playbook")
    if ansible is None:
        pytest.skip("no ansible-playbook")
    env_file = tmp_path / "front.env"
    env_file.write_text(env_text)
    bin_dir = _fake_podman(tmp_path, containers)
    report = {
        "ansible.builtin.debug": {"msg": MARK + "{{ umrs_front_start_contract_env | to_json }}"}
    }
    play = [{"hosts": "localhost", "connection": "local", "gather_facts": False}]
    play[0].update(
        vars={**variables, "umrs_front_env_file": str(env_file)},
        tasks=[*_load(CONTRACT), report],
    )
    path = tmp_path / "play.yaml"
    path.write_text(yaml.safe_dump(play, sort_keys=False))
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        HOME=str(tmp_path),
        ANSIBLE_NOCOLOR="1",
        PATH=f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}",
    )
    return subprocess.run(
        [ansible, "-i", "localhost,", str(path)],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )


def _contract(result: subprocess.CompletedProcess[str]) -> dict[str, str]:
    assert result.returncode == 0, result.stdout + result.stderr
    match = re.search(MARK + r"(\{.*?\})\"", result.stdout)
    assert match, result.stdout
    return json.loads(match.group(1).replace('\\"', '"'))


def test_every_roster_cluster_gets_the_start_contract(tmp_path: Path) -> None:
    env = _contract(_run(tmp_path, INVENTORY))

    # Exact equality: a tunnel-off cluster gets no SSH target or reverse spec.
    assert env == {
        "UMRS_FRONT_CLUSTERS": "alpha,beta-two",
        "UMRS_ALPHA_PORT": "18000",
        "UMRS_ALPHA_ZMQ_PORT": "18001",
        "UMRS_ALPHA_DATA_PORT_RANGE": "18010-18012",
        "POSTGRES_DB_ALPHA": "inventory_alpha",
        "ALPHA_S3_TUNNEL_ENABLED": "true",
        "ALPHA_SSH_TARGET": "svc@login-a.test",
        "ALPHA_S3_REVERSE_SPEC": "127.0.0.1:19000:127.0.0.1:9000",
        "UMRS_BETA_TWO_PORT": "18100",
        "UMRS_BETA_TWO_ZMQ_PORT": "18101",
        "UMRS_BETA_TWO_DATA_PORT_RANGE": "18110-18112",
        "POSTGRES_DB_BETA_TWO": "inventory_beta",
        "BETA_TWO_S3_TUNNEL_ENABLED": "false",
        "UMRS_BETA_TWO_SITE_CONFIG": "/srv/fixture/sites/beta/site.yaml",
    }


def test_the_live_env_database_name_wins_over_inventory(tmp_path: Path) -> None:
    env_text = "POSTGRES_DB_ALPHA=live_alpha\nUNRELATED=1\n"

    env = _contract(_run(tmp_path, INVENTORY, env_text))

    assert env["POSTGRES_DB_ALPHA"] == "live_alpha"
    assert env["POSTGRES_DB_BETA_TWO"] == "inventory_beta"
    assert "UNRELATED" not in env


def test_a_running_front_never_gets_an_inventory_database_name(tmp_path: Path) -> None:
    """Review 2026-12-05: the inventory names (front_rccs, front_ai4s) were
    never the live databases; with .env silent, start.sh would create an empty
    database under the inventory name and boot the server against it."""
    servers = ("umrs-postgres", "umrs-server-alpha", "umrs-server-beta-two")

    result = _run(tmp_path, INVENTORY, "POSTGRES_DB_BETA_TWO=live_beta\n", servers)

    assert result.returncode != 0
    assert "POSTGRES_DB_ALPHA (umrs-server-alpha exists)" in result.stdout
    assert "POSTGRES_DB_BETA_TWO (" not in result.stdout
    assert "inventory_alpha" not in result.stdout
    assert "Nothing was written" in result.stdout

    both = "POSTGRES_DB_ALPHA=live_alpha\nPOSTGRES_DB_BETA_TWO=live_beta\n"
    env = _contract(_run(tmp_path, INVENTORY, both, servers))
    assert (env["POSTGRES_DB_ALPHA"], env["POSTGRES_DB_BETA_TWO"]) == ("live_alpha", "live_beta")


def test_a_new_front_takes_its_database_name_from_inventory(tmp_path: Path) -> None:
    env = _contract(_run(tmp_path, INVENTORY, "", ("umrs-server-beta-two-old",)))

    assert env["POSTGRES_DB_ALPHA"] == "inventory_alpha"
    assert env["POSTGRES_DB_BETA_TWO"] == "inventory_beta"


def test_an_unknown_container_list_fails_closed(tmp_path: Path) -> None:
    result = _run(tmp_path, INVENTORY, containers=None)

    assert result.returncode != 0
    assert "list existing UMRS server containers" in result.stdout
    assert MARK not in result.stdout


@pytest.mark.parametrize(
    "dropped",
    [
        "umrs_front_alpha_s3_reverse_spec",
        "umrs_front_alpha_ssh_target",
        "umrs_front_beta_two_zmq_port",
        "umrs_front_beta_two_data_port_range",
        "umrs_front_alpha_http_port",
        "umrs_front_postgres_db_beta_two",
    ],
)
def test_a_missing_inventory_key_is_named_and_refused(tmp_path: Path, dropped: str) -> None:
    variables = {key: value for key, value in INVENTORY.items() if key != dropped}

    result = _run(tmp_path, variables)

    assert result.returncode != 0
    assert "Supply these" in result.stdout
    assert dropped in result.stdout


def test_a_tunnel_left_on_by_default_needs_its_reverse_spec(tmp_path: Path) -> None:
    variables = {k: v for k, v in INVENTORY.items() if k != "umrs_front_beta_two_s3_tunnel_enabled"}

    result = _run(tmp_path, variables)

    assert result.returncode != 0
    assert "umrs_front_beta_two_s3_reverse_spec" in result.stdout
    assert "umrs_front_beta_two_ssh_target" in result.stdout


def test_a_registry_venue_matching_no_cluster_is_refused(tmp_path: Path) -> None:
    result = _run(tmp_path, {**INVENTORY, "umrs_front_rag_registry_venue": "gamma-front"})
    assert result.returncode != 0
    assert "RAG registry" in result.stdout

    named = {**INVENTORY, "umrs_front_rag_registry_venue": "gamma-front"}
    env = _contract(_run(tmp_path, {**named, "umrs_front_rag_config_cluster": "beta-two"}))
    assert env["UMRS_RAG_CONFIG_CLUSTER"] == "beta-two"


def test_the_role_persists_the_contract_in_env_before_any_start() -> None:
    tasks = _load(FRONT)
    names = [str(task.get("name", "")) for task in tasks]
    contract = names.index("Start contract — resolve and validate the lifecycle environment")
    persist = names.index("Ops config — persist compose paths in .env")
    assert tasks[contract]["ansible.builtin.import_tasks"] == "start-contract.yaml"
    assert "umrs_front_start_contract_env | dict2items" in tasks[persist]["loop"]
    assert tasks[persist]["register"] == "umrs_front_ops_env"
    assert tasks[persist]["diff"] is False
    for name in START_TASKS:
        assert contract < persist < names.index(name)
        environment = _named(tasks, name)["environment"]
        assert (
            "umrs_front_start_contract_env.UMRS_FRONT_CLUSTERS"
            in environment["UMRS_FRONT_CLUSTERS"]
        )


def test_no_start_task_hard_codes_a_site_roster() -> None:
    for name in START_TASKS:
        environment = _named(_load(FRONT), name)["environment"]
        assert not [
            key for key in environment if key.endswith(("_SSH_TARGET", "_S3_TUNNEL_ENABLED"))
        ]
        assert not [key for key in environment if key.endswith(("_ZMQ_PORT", "_DATA_PORT_RANGE"))]


def test_the_contract_covers_the_variables_umrs_start_requires() -> None:
    """Drift guard against the pinned UMRS lifecycle: every per-cluster name
    start.sh reads must be one the contract writes."""
    if not UMRS_START.is_file():
        assert not os.environ.get("CI"), "CI must check out the umrs submodule"
        pytest.skip("umrs submodule not checked out")
    source = UMRS_START.read_text()
    read = set(
        re.findall(
            r'="(UMRS_\$\{prefix\}_[A-Z_]+|POSTGRES_DB_\$\{prefix\}|\$\{prefix\}_[A-Z0-9_]+)"',
            source,
        )
    )
    contract = CONTRACT.read_text()
    legacy = {"${prefix}_MINIO_TUNNEL_ENABLED", "${prefix}_MINIO_REVERSE_SPEC"}
    assert read - legacy, "start.sh per-cluster variable names not found"
    for name in sorted(read - legacy):
        # The whole composed key, not a suffix: '_PORT' also matches inside
        # '_ZMQ_PORT' (review 2026-12-05).
        head, suffix = name.split("${prefix}")
        parts = ([f"'{head}'"] if head else []) + ["_p"] + ([f"'{suffix}'"] if suffix else [])
        expected = "(" + " ~ ".join(parts) + ")"
        assert expected in contract, (name, expected)
    assert "UMRS_FRONT_CLUSTERS" in contract
