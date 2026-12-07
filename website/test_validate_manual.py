#!/usr/bin/env python3
"""Regression tests for Mermaid wiring in generated manual pages."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path

from manual_routes import ROUTES
from validate_manual import SITE, diagram_issues

DIAGRAM_ASSETS = (
    "vendor/mermaid-11.12.0.min.js",
    "vendor/mermaid-11.12.0.LICENSE.txt",
    "diagrams.js",
)
TEST_PAGE = "concepts/architecture.html"


def fixture_issues(*, missing_renderer: bool) -> list[str]:
    with tempfile.TemporaryDirectory(dir=SITE.parent) as temporary:
        site = Path(temporary)
        for url, source, _section, _description, _notice in ROUTES:
            source_text = (SITE.parent / source).read_text(encoding="utf-8")
            if "```mermaid" not in source_text:
                continue
            document = (SITE / url).read_text(encoding="utf-8")
            if missing_renderer and url == TEST_PAGE:
                document = document.replace('<script src="../diagrams.js" defer></script>', "")
            target = site / url
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(document, encoding="utf-8")
        for relative in DIAGRAM_ASSETS:
            target = site / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SITE / relative, target)
        return diagram_issues(site)


class DiagramValidationTests(unittest.TestCase):
    def test_generated_diagram_pages_are_fully_wired(self) -> None:
        self.assertEqual(fixture_issues(missing_renderer=False), [])

    def test_missing_renderer_script_is_rejected(self) -> None:
        issues = fixture_issues(missing_renderer=True)
        self.assertEqual(len(issues), 1)
        self.assertIn(f"{TEST_PAGE}: diagram page lacks its local renderer invocation", issues[0])


if __name__ == "__main__":
    unittest.main()
