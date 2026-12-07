"""The parent HPC runner selects the production Slurm/Podman authority."""

from pathlib import Path


def test_hpc_runner_defaults_to_slurm_podman() -> None:
    script = (Path(__file__).resolve().parents[1] / "tests/run_hpc_tests.sh").read_text()
    assert 'RIVAULT_ORCHESTRATOR="${RIVAULT_ORCHESTRATOR:-slurm-podman}"' in script
    assert 'check_prerequisite "Podman"' in script
    assert "RIVAULT_ENABLE_EXPERIMENTAL_HYBRID_SLURM" not in script
