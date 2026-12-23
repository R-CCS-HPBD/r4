"""D-12/A1: the UMRS endpoint demo names the model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEMOS_GUIDE = _REPO_ROOT / "docs/user-manual/23-umrs-demos.md"
_ENDPOINT_FOCUS = (
    "UMRS REST API for model endpoint lifecycle in the mini-RiVault model "
    "sandbox (up, down, list, mounts)"
)


def test_endpoint_demo_names_model_sandbox() -> None:
    document = _DEMOS_GUIDE.read_text(encoding="utf-8")
    endpoint_row = next(
        line
        for line in document.splitlines()
        if line.startswith("| 25 | `endpoint_provisioning` |")
    )

    assert _ENDPOINT_FOCUS in endpoint_row
