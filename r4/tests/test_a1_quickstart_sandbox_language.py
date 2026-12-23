"""D-12/A1: the quickstart distinguishes the mini-RiVault model sandbox."""

from pathlib import Path

_QUICKSTART = Path(__file__).resolve().parents[2] / "docs/user-manual/02-quickstart.md"


def test_quickstart_names_model_sandbox() -> None:
    document = _QUICKSTART.read_text(encoding="utf-8")
    opening = document.split('<ol class="doc-step-flow"', 1)[0]
    normalized = " ".join(opening.split())

    assert (
        "On HPC deployments, UMRS runs model servers in the mini-RiVault model "
        "sandbox." in normalized
    )
    assert "The stand-alone local model service is not a separate mini-RiVault." in normalized
