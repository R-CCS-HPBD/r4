#!/usr/bin/env python3
"""Validate generated manual pages without making external network requests."""

from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from build_manual import SITE, expected_urls
from manual_routes import SECTION_ORDER


class Audit(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.ids: set[str] = set()
        self.duplicates: list[str] = []
        self.references: list[tuple[str, str]] = []

    def handle_starttag(self, _tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        identifier = values.get("id")
        if identifier:
            if identifier in self.ids:
                self.duplicates.append(identifier)
            self.ids.add(identifier)
        for key in ("href", "src"):
            value = values.get(key)
            if value:
                self.references.append((key, value))


def skipped(reference: str) -> bool:
    prefixes = ("#", "http:", "https:", "mailto:", "data:", "javascript:")
    return not reference or reference.startswith(prefixes)


def audit_page(page: Path) -> list[str]:
    parser = Audit()
    parser.feed(page.read_text(encoding="utf-8"))
    issues = [f"{page}: duplicate id {value}" for value in parser.duplicates]
    for kind, reference in parser.references:
        if skipped(reference):
            continue
        path = unquote(urlsplit(reference).path)
        if path and not (page.parent / path).resolve().exists():
            issues.append(f"{page}: broken {kind} {reference}")
    return issues


def accessibility_issues(site_path: Path) -> list[str]:
    issues = []
    guides = {f"{key}/index.html" for key in SECTION_ORDER}
    for relative in sorted(guides):
        page = site_path / relative
        if not page.exists():
            continue
        document = page.read_text(encoding="utf-8")
        if re.search(r'<a class="path-card[^>]*>\s*<h3[ >]', document):
            issues.append(f"{site_path / relative}: section card skips from h1 to h3")
    for relative in sorted(expected_urls() - guides - {"index.html", "functions.html"}):
        page = site_path / relative
        if not page.exists():
            continue
        document = page.read_text(encoding="utf-8")
        if '<article class="manual-article" lang="en">' not in document:
            issues.append(f"{site_path / relative}: English chapter lacks its language boundary")
    return issues


def main(site_path: Path = SITE) -> None:
    pages = [site_path / "index.html", site_path / "functions.html", *site_path.glob("*/*.html")]
    issues = [issue for page in pages for issue in audit_page(page)]
    issues.extend(
        f"missing generated page: {url}"
        for url in expected_urls()
        if not (site_path / url).exists()
    )
    issues.extend(accessibility_issues(site_path))
    if issues:
        raise SystemExit(
            "\n".join([f"Manual validation failed with {len(issues)} issue(s):", *issues[:60]])
        )
    index = json.loads((site_path / "search-index.json").read_text(encoding="utf-8"))
    manifest = json.loads((site_path / "manual-manifest.json").read_text(encoding="utf-8"))
    if len(index) != len(pages) or manifest["schemaVersion"] != "1.0":
        raise SystemExit("Search index or manual manifest is inconsistent with generated pages")
    print(
        f"Manual validation passed: {len(pages)} pages, unique IDs, valid local links, search and manifest checks"
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else SITE)
