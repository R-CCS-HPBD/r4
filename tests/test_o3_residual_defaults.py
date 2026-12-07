"""Production defaults must come from the external operations inventory."""

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def test_remote_tunnel_requires_site_aliases_and_gateway() -> None:
    text = (ROOT / "deploy/ansible/playbooks/remote-tunnel.yaml").read_text()
    for variable in (
        "umrs_front_bdrt_login_node_alias",
        "umrs_front_bdrt_ssh_target",
        "umrs_front_bdrt_site_ssh_alias",
        "umrs_front_octopus_login_node_alias",
        "umrs_front_octopus_ssh_target",
        "umrs_front_octopus_ssh_user",
        "umrs_front_tunnel_user",
        "umrs_front_bdrt_tunnel_repo_path",
        "umrs_front_octopus_tunnel_repo_path",
        "umrs_front_rag_port",
        "umrs_front_minio_port",
        "umrs_front_fqdn",
    ):
        assert f"{variable} | mandatory" in text
    for old_literal in (
        "default('nimbus-0')",
        "default('nimbus-0-tunnel')",
        "default('data0.ai.r-ccs.riken.jp')",
        "default('octopus-tunnel')",
        "default('mnagaso')",
        "default('~/.ssh/rccs_key')",
    ):
        assert old_literal not in text


def test_runner_pool_identity_is_not_a_production_default() -> None:
    defaults = yaml.safe_load(
        (ROOT / "deploy/ansible/roles/github-actions-runner-pool/defaults/main.yaml").read_text()
    )
    assert defaults["github_runner_pool_repo"] == ""
    assert defaults["github_runner_pool_labels"] == ""
    assert defaults["github_runner_pool_name_prefix"] == "{{ ansible_hostname }}-runner"


def test_login_tunnel_loads_no_packaged_inventory_vars() -> None:
    text = (ROOT / "deploy/ansible/playbooks/rccs-tunnel.yaml").read_text()
    assert "vars_files:" not in text
    assert "../inventory/" not in text


def test_single_runner_identity_and_service_are_external() -> None:
    root = ROOT / "deploy/ansible/roles/github-actions-runner"
    defaults = (root / "defaults/main.yaml").read_text()
    tasks = (root / "tasks/main.yaml").read_text()
    handlers = (root / "handlers/main.yaml").read_text()
    assert "ansible_user_id | mandatory" in defaults
    assert "default('mnagaso')" not in defaults
    assert "actions-runner-ai4s" not in tasks + handlers
    assert "name: {{ github_runner_service }}" in tasks + handlers


def test_cluster_context_requires_an_explicit_model_root() -> None:
    text = (ROOT / "umrs/deploy/_common/cluster-context.sh").read_text()
    assert "ERROR: set UMRS_MODEL_ROOT explicitly" in text
    assert "/lvs" + "0/dne1/" not in text


def test_e2e_setup_requires_external_runtime_paths() -> None:
    setup = (ROOT / "scripts/e2e-demo-setup.sh").read_text()
    assert "E2E_REPO_DIR:?" in setup
    assert "E2E_DEMO_VENV:?" in setup


def test_e2e_suite_requires_external_runtime_paths() -> None:
    suite = (ROOT / "scripts/e2e-demo-suite.sh").read_text()
    assert "E2E_REPO_DIR:?" in suite
    assert "E2E_DEMO_VENV:?" in suite
    assert "ART_DIR:?" in suite
    assert "E2E_%s_GATEWAY_URL" in suite
    assert "/lvs" + "0/" not in suite + (ROOT / "scripts/e2e-demo-setup.sh").read_text()


def test_e2e_suite_never_falls_back_to_site_credentials() -> None:
    suite = (ROOT / "scripts/e2e-demo-suite.sh").read_text()
    assert 'E2E_PROFILE="${1:?' in suite
    assert "E2E_TOKEN_FILE" in suite
    assert "ai4s bdrt rccs-cloud r4-ci-user" not in suite


def test_e2e_canary_requires_external_gate_and_oidc_helper_stays_in_ops() -> None:
    canary = (ROOT / "scripts/e2e-canary.sh").read_text()
    assert "CLUSTERS:?" in canary
    assert "BASE:?" in canary
    assert not (ROOT / "scripts/deploy-oidc-gateway.sh").exists()


def test_dr_rehearsal_requires_external_inventory_and_output_paths() -> None:
    text = (ROOT / "scripts/dr-rehearsal.sh").read_text()
    assert "DR_UMRS_HTTP_PORTS:?" in text
    assert "DR_BACKUP_DIR:?" in text
    assert "DR_REPORT_DIR:?" in text
    assert "REPO_ROOT" not in text
    assert "/share/umrs/backups" not in text
    assert not (ROOT / "tests/dr_rehearsal.sh").exists()


def test_no_stale_fleet_registry_image_defaults() -> None:
    for relative in (
        "gateway/k8s/deployment.yaml",
        "gateway/k8s/kustomization.yaml",
        "deploy/ansible/group_vars/compute_nodes.yaml",
    ):
        assert "ghcr.io/rccs/" not in (ROOT / relative).read_text()


def test_bootstrap_externalizes_production_inventory_and_client_defaults() -> None:
    text = (ROOT / "deploy/ansible/bootstrap.sh").read_text()
    assert "needs an external inventory" in text
    assert "CONFIGURE_GATEWAY_URL:?" in text
    receipt = (ROOT / "tools/remote_session_receipt.py").read_text()
    assert 'add_argument("source", help=' in receipt
    assert 'default="rikyu"' not in receipt
    assert "CONFIGURE_UMRS_CONTROL_PORT:?" in text
    for literal in (
        "inventory/rccs-cloud/hosts.yaml",
        "inventory/umrs-front/hosts.yaml",
        "data0.ai.r-ccs.riken.jp",
        "/home/" + "mnagaso",
        ".ssh/rccs_key",
    ):
        assert literal not in text
