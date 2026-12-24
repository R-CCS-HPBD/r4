"""Regression tests for Jupyter extension help terminology."""

from __future__ import annotations

import pytest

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
        "R4 notebook magics loaded for the UMRS platform.",
        "  %%r4 / %r4 - LLM chat",
        "  %rag - Search the UMRS knowledge service",
        "  %r4_config - Configure settings",
    ]
