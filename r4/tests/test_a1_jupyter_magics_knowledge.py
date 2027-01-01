"""Regression tests for Jupyter extension help terminology."""

from __future__ import annotations

import pytest

from r4 import jupyter
from r4.course import build_course_assets
from r4.jupyter import magics, widgets
from r4.jupyter.magics import R4Magics, load_ipython_extension


class RecordingIPython:
    def __init__(self) -> None:
        self.registered_magics: list[type] = []

    def register_magics(self, magics: type) -> None:
        self.registered_magics.append(magics)


def test_extension_help_names_umrs_knowledge_service(
    capsys: pytest.CaptureFixture[str],
) -> None:
    ipython = RecordingIPython()

    load_ipython_extension(ipython)

    assert ipython.registered_magics == [R4Magics]
    assert capsys.readouterr().out.splitlines() == [
        "R4 client magics loaded for the R4 + UMRS platform.",
        "  %%r4 / %r4 - LLM chat",
        "  %rag - Search the UMRS knowledge service",
        "  %r4_config - Configure settings",
    ]


def _assert_client_help(help_text: str | None) -> None:
    assert help_text is not None
    assert "R4 client" in help_text
    assert "R4 Platform" not in help_text


def test_course_and_jupyter_name_r4_client(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assets = build_course_assets(title="Course", title_ja="講義")

    assert (
        "This course uses the R4 client with UMRS as the research compute backbone."
        in assets.syllabus_en
    )
    assert "University course kit for the R4 client on the R4 + UMRS platform." in assets.readme_en
    for help_text in (jupyter.__doc__, magics.__doc__, widgets.__doc__, R4Magics.__doc__):
        _assert_client_help(help_text)

    ipython = RecordingIPython()
    load_ipython_extension(ipython)

    assert ipython.registered_magics == [R4Magics]
    output = capsys.readouterr().out.splitlines()
    assert output[0] == "R4 client magics loaded for the R4 + UMRS platform."
    assert "  %rag - Search the UMRS knowledge service" in output
