"""D-12/A1: HPC Full names mini-RiVault's model-serving sandbox."""

from pathlib import Path

_DEPLOYMENT_PROFILES = (
    Path(__file__).resolve().parents[2] / "docs/admin/deployment/UMRS_DEPLOYMENT_PROFILES.md"
)


def test_hpc_full_topology_names_model_serving() -> None:
    document = _DEPLOYMENT_PROFILES.read_text(encoding="utf-8")
    hpc_full = document.split("## 1. HPC Full (Production)\n", 1)[1].split("\n## 2.", 1)[0]
    topology = hpc_full.split("### Topology\n\n```\n", 1)[1].split("```", 1)[0]

    assert "Compute Nodes:    mini-RiVault model-serving sandbox via Slurm (Podman)" in topology
    assert "mini-RiVault compute sandbox" not in topology
    assert "(Singularity)" not in topology
