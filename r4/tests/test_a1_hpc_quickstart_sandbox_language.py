"""ADR-128 D-1: the HPC quickstart names mini-RiVault's model sandbox."""

from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_QUICKSTART = _REPO_ROOT / "docs/r4/admin-guide/hpc-quickstart.md"


def test_hpc_quickstart_names_model_sandbox() -> None:
    document = _QUICKSTART.read_text(encoding="utf-8")
    normalized = " ".join(document.split())
    overview = document.split("## Overview\n", 1)[1]
    diagram = overview.split("```\n", 1)[1].split("```", 1)[0]

    assert (
        "launches a model endpoint in the mini-RiVault model sandbox "
        "(vLLM + LiteLLM) on a GPU compute node"
    ) in normalized
    assert "mini-RiVault model sandbox" in diagram
    assert "launches a mini-RiVault" not in document
