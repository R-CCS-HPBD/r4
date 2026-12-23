"""D-12/A1: HPC deployment names mini-RiVault's model sandbox."""

from pathlib import Path

_CHAPTER = Path(__file__).resolve().parents[2] / "docs/user-manual/18-hpc-deployment.md"


def test_hpc_deployment_names_model_sandbox() -> None:
    document = _CHAPTER.read_text(encoding="utf-8")
    normalized = " ".join(document.split())

    assert (
        "- **Compute nodes:** run model-serving workloads in the mini-RiVault "
        "model sandbox after Slurm allocation."
    ) in normalized
