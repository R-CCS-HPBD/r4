"""D-12/A1: deployment prerequisites name mini-RiVault's model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEPLOYMENT_MANUAL = _REPO_ROOT / "docs/user-manual/16-deployment.md"
_KUBERNETES_MANUAL = _REPO_ROOT / "docs/user-manual/19-k8s-deployment.md"


def test_deployment_prerequisites_name_mini_rivault() -> None:
    deployment = _DEPLOYMENT_MANUAL.read_text(encoding="utf-8")
    kubernetes = _KUBERNETES_MANUAL.read_text(encoding="utf-8")

    assert "Helm 3 for the scoped mini-RiVault chart" in deployment
    assert "scoped RiVault chart" not in deployment
    assert "mini-RiVault **inference plane**" in kubernetes
    assert "| RiVault **inference plane**" not in kubernetes
    assert "[`helm/rivault/`](../../helm/rivault/README.md)" in kubernetes
    assert "it does not install the complete Gateway + UMRS platform" in kubernetes
