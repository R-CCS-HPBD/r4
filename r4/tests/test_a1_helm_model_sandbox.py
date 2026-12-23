"""D-12/A1: the Helm chart is scoped to mini-RiVault's model sandbox."""

from pathlib import Path

_README = Path(__file__).resolve().parents[2] / "helm/rivault/README.md"


def test_helm_readme_scopes_chart_to_model_sandbox() -> None:
    readme = _README.read_text(encoding="utf-8")
    normalized = " ".join(readme.split())

    assert (
        "Helm chart for deploying the vLLM/LiteLLM inference plane of the "
        "mini-RiVault model sandbox on Kubernetes, for use through UMRS." in normalized
    )
    assert (
        "Current scope: this chart deploys vLLM, LiteLLM, and their supporting "
        "storage/network objects for the mini-RiVault model sandbox used through UMRS."
        in normalized
    )
    assert "The Platform Gateway and UMRS are still deployed separately" in normalized
    assert "R4 Platform (RiVault)" not in readme
    assert "RiVault workloads" not in readme
