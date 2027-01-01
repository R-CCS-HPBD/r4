"""ADR-128/A1: package surfaces distinguish the R4 client from UMRS."""

import json
from pathlib import Path

_R4_ROOT = Path(__file__).resolve().parents[1]


def test_package_surfaces_name_umrs_platform() -> None:
    """Metadata, the image label, and the notebook name the client and platform."""
    pyproject = (_R4_ROOT / "pyproject.toml").read_text(encoding="utf-8")
    dockerfile = (_R4_ROOT / "Dockerfile").read_text(encoding="utf-8")
    notebook_text = (_R4_ROOT / "examples/jupyter_demo.ipynb").read_text(encoding="utf-8")
    notebook = json.loads(notebook_text)
    introduction = "".join(notebook["cells"][0]["source"])

    assert 'description = "R4 Client SDK for UMRS"' in pyproject
    assert (
        'LABEL org.opencontainers.image.description="R4 Client CLI for UMRS (r4 + umrs)"'
        in dockerfile
    )
    assert "`r4` SDK for the UMRS platform" in introduction

    for surface in (pyproject, dockerfile, notebook_text):
        assert "R4 Platform" not in surface
