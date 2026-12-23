"""D-12/A1: Docker deployment distinguishes endpoint adoption from sandbox provisioning."""

from pathlib import Path

_GUIDE = Path(__file__).resolve().parents[2] / "docs/user-manual/17-docker-deployment.md"


def test_docker_guide_names_model_sandbox() -> None:
    document = _GUIDE.read_text(encoding="utf-8")
    supported_local_path = document.split("## Supported local path:", 1)[1].split("\n## ", 1)[0]
    normalized = " ".join(supported_local_path.split())

    assert (
        "The stand-alone stack adopts an endpoint for the local model service; it does "
        "not provision a separate mini-RiVault model sandbox." in normalized
    )
    assert (
        "`model-server` is the mini-RiVault profile for self-deployed HPC model servers."
        in normalized
    )
