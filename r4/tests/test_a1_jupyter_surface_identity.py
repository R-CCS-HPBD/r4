"""D-12/A1: Jupyter notebook surfaces assign platform ownership to UMRS."""

from __future__ import annotations

from unittest.mock import Mock

import pytest

from r4 import jupyter
from r4.jupyter import magics, widgets

_HELP_TEXTS = (
    jupyter.__doc__ or "",
    magics.__doc__ or "",
    widgets.__doc__ or "",
    magics.R4Magics.__doc__ or "",
)


def _assert_umrs_surface_help(help_text: str) -> None:
    assert "R4 notebook surface" in help_text
    assert "UMRS platform" in help_text
    assert "R4 Platform" not in help_text


def test_jupyter_surfaces_name_umrs_platform(
    capsys: pytest.CaptureFixture[str],
) -> None:
    for help_text in _HELP_TEXTS:
        _assert_umrs_surface_help(help_text)

    magics.load_ipython_extension(Mock())

    output = capsys.readouterr().out
    assert output.splitlines()[0] == "R4 client magics loaded for the R4 + UMRS platform."
    assert "R4 Platform" not in output
