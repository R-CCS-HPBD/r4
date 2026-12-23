"""ADR-128 D-1: deployment operations name mini-RiVault's model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEPLOYMENT_DECK = _REPO_ROOT / "docs/slides/r4-umrs-deployment-operations.md"


def test_deployment_operations_name_model_sandbox() -> None:
    document = _DEPLOYMENT_DECK.read_text(encoding="utf-8")
    deployment_goal = document.split("# Deployment Goal", 1)[1].split("\n---", 1)[0]
    shared_deployment = document.split("# Standard Shared Deployment", 1)[1].split("\n---", 1)[0]

    assert "mini-RiVault is the model sandbox provisioned by UMRS." in deployment_goal
    assert "mini-RiVault endpoint jobs (model-sandbox work)" in shared_deployment
