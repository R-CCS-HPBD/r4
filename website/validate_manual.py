#!/usr/bin/env python3
"""Validate the generated bilingual manual without external network requests."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from build_manual import JAPANESE_PATTERN, SITE, TranslationError, expected_urls, load_chapters
from manual_routes import ROUTES, SECTION_ORDER

STABLE_FUNCTION_FIELDS = ("id", "status", "owner", "surface")
TEXT_TRANSLATION_FIELDS = ("title", "summary", "now", "next", "flow", "qualifier")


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


def chapter_language_issues(page: Path) -> list[str]:
    document = page.read_text(encoding="utf-8")
    english = '<article class="manual-article" lang="en" data-manual-lang="en">'
    japanese = '<article class="manual-article" lang="ja" data-manual-lang="ja" hidden>'
    issues = []
    if document.count(english) != 1:
        issues.append(f"{page}: expected exactly one visible English article language boundary")
    if document.count(japanese) != 1:
        issues.append(f"{page}: expected exactly one hidden Japanese article language boundary")
    return issues


def accessibility_issues(site_path: Path) -> list[str]:
    issues = []
    guides = {f"{key}/index.html" for key in SECTION_ORDER}
    for relative in sorted(guides):
        page = site_path / relative
        if page.exists() and re.search(
            r'<a class="path-card[^>]*>\s*<h3[ >]', page.read_text(encoding="utf-8")
        ):
            issues.append(f"{page}: section card skips from h1 to h3")
    chapter_urls = sorted(expected_urls() - guides - {"index.html", "functions.html"})
    for relative in chapter_urls:
        page = site_path / relative
        if page.exists():
            issues.extend(chapter_language_issues(page))
    return issues


def page_diagram_issues(document: str, expected: int, page: Path) -> list[str]:
    issues = []
    actual = document.count("data-mermaid-figure")
    if actual != expected:
        issues.append(f"{page}: {expected} bilingual Mermaid figures expected, found {actual}")
    for language in ("en", "ja"):
        count = document.count(f'data-mermaid-language="{language}"')
        if count * 2 != expected:
            issues.append(f"{page}: wrong Mermaid figure count for {language}: {count}")
    if document.count('<details class="mermaid-details"') != expected:
        issues.append(f"{page}: every diagram needs a readable source fallback")
    if document.count('<pre class="mermaid-print-source"') != expected:
        issues.append(f"{page}: every diagram needs a print-visible source fallback")
    if not actual:
        return issues
    if "vendor/mermaid-11.12.0.min.js" not in document:
        issues.append(f"{page}: diagram page lacks the local Mermaid bundle")
    if not re.search(r'<script src="[^"]*diagrams\.js" defer>', document):
        issues.append(f"{page}: diagram page lacks its local renderer invocation")
    return issues


def diagram_issues(site_path: Path) -> list[str]:
    issues = []
    repo = Path(__file__).resolve().parents[1]
    for url, source, _section, _description, _notice in ROUTES:
        source_text = (repo / source).read_text(encoding="utf-8")
        expected = source_text.count("```mermaid") * 2
        if expected:
            document = (site_path / url).read_text(encoding="utf-8")
            issues.extend(page_diagram_issues(document, expected, site_path / url))
    for asset in (
        "vendor/mermaid-11.12.0.min.js",
        "vendor/mermaid-11.12.0.LICENSE.txt",
        "diagrams.js",
    ):
        if not (site_path / asset).is_file():
            issues.append(f"missing diagram asset: {site_path / asset}")
    return issues


def fallback_claim_issues(site_path: Path, pages: list[Path]) -> list[str]:
    forbidden = ("source.englishNotice", "functions.englishNotice")
    issues = []
    candidates = [site_path / "i18n.js", site_path / "app.js", site_path / "functions.html", *pages]
    for path in candidates:
        if not path.exists():
            continue
        document = path.read_text(encoding="utf-8")
        for marker in forbidden:
            if marker in document:
                issues.append(f"{path}: retired English-fallback claim remains: {marker}")
    return issues


def chapter_translation_issues(site_path: Path) -> list[str]:
    try:
        load_chapters(site_path)
    except (TranslationError, OSError, UnicodeError) as error:
        return [str(error)]
    return []


def stable_record_issues(english: dict[str, object], japanese: dict[str, object]) -> list[str]:
    identifier = english.get("id", "<unknown>")
    return [
        f"Japanese function {identifier}: stable field {field} differs from canonical English"
        for field in STABLE_FUNCTION_FIELDS
        if japanese.get(field) != english.get(field)
    ]


def translated_record_issues(english: dict[str, object], japanese: dict[str, object]) -> list[str]:
    identifier = english.get("id", "<unknown>")
    issues = []
    for field in TEXT_TRANSLATION_FIELDS:
        if field not in japanese:
            issues.append(f"Japanese function {identifier}: missing translated field {field}")
    if not isinstance(japanese.get("title"), str) or not japanese.get("title", "").strip():
        issues.append(f"Japanese function {identifier}: title must be non-empty text")
    summary = japanese.get("summary")
    if not isinstance(summary, str) or not JAPANESE_PATTERN.search(summary):
        issues.append(f"Japanese function {identifier}: summary must contain Japanese prose")
    if not isinstance(japanese.get("qualifier"), str):
        issues.append(f"Japanese function {identifier}: qualifier must be a string (empty allowed)")
    return issues


def translated_array_issues(english: dict[str, object], japanese: dict[str, object]) -> list[str]:
    identifier = english.get("id", "<unknown>")
    issues = []
    for field in ("now", "next", "flow"):
        source = english.get(field)
        translated = japanese.get(field)
        if (
            not isinstance(source, list)
            or not isinstance(translated, list)
            or len(source) != len(translated)
        ):
            issues.append(
                f"Japanese function {identifier}: {field} must have the canonical array length"
            )
        elif not all(isinstance(value, str) and value.strip() for value in translated):
            issues.append(
                f"Japanese function {identifier}: {field} entries must be non-empty strings"
            )
    return issues


def catalogue_section_issues(english: dict[str, object], japanese: dict[str, object]) -> list[str]:
    key = english["key"]
    issues = []
    if not isinstance(japanese.get("title"), str) or not JAPANESE_PATTERN.search(
        japanese.get("title", "")
    ):
        issues.append(f"Japanese function section {key}: title must contain Japanese text")
    if not isinstance(japanese.get("subtitle"), str) or not JAPANESE_PATTERN.search(
        japanese.get("subtitle", "")
    ):
        issues.append(f"Japanese function section {key}: subtitle must contain Japanese text")
    japanese_records = {record["id"]: record for record in japanese.get("functions", [])}
    for english_record in english.get("functions", []):
        identifier = english_record["id"]
        japanese_record = japanese_records.get(identifier)
        if japanese_record is None:
            issues.append(f"Japanese function section {key}: missing {identifier}")
            continue
        issues.extend(stable_record_issues(english_record, japanese_record))
        issues.extend(translated_record_issues(english_record, japanese_record))
        issues.extend(translated_array_issues(english_record, japanese_record))
    return issues


def source_locale_shape_issues(
    path: Path, english: dict[str, object], source: dict[str, object]
) -> list[str]:
    translated = source.get("functions")
    if not isinstance(translated, dict):
        return [f"{path}: functions must be an object keyed by stable function ID"]
    expected = {record["id"] for record in english.get("functions", [])}
    actual = set(translated)
    if actual == expected:
        return []
    return [
        f"{path}: function IDs differ; missing={sorted(expected - actual)}, unexpected={sorted(actual - expected)}"
    ]


def source_section_issues(
    site_path: Path, english: dict[str, object], japanese: dict[str, object]
) -> list[str]:
    key = english["key"]
    path = site_path / "locales/ja/functions" / f"{key}.json"
    if not path.is_file():
        return [f"Missing shipped Japanese function source: {path}"]
    try:
        source = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return [f"{path}: unreadable Japanese function source: {error}"]
    shape_issues = source_locale_shape_issues(path, english, source)
    if shape_issues:
        return shape_issues
    issues = []
    for field in ("title", "subtitle"):
        if source.get(field) != japanese.get(field):
            issues.append(f"{path}: merged catalogue {field} does not match its locale source")
    translated = source["functions"]
    for record in japanese.get("functions", []):
        source_record = translated.get(record["id"], {})
        for field in TEXT_TRANSLATION_FIELDS:
            if source_record.get(field) != record.get(field):
                issues.append(
                    f"{path}: {record['id']}.{field} differs from merged catalogue.ja.json"
                )
    return issues


def catalogue_sections_issues(
    site_path: Path, english: dict[str, object], japanese: dict[str, object]
) -> list[str]:
    issues = []
    translated_sections = {section["key"]: section for section in japanese.get("sections", [])}
    for english_section in english.get("sections", []):
        key = english_section["key"]
        japanese_section = translated_sections.get(key)
        if japanese_section is None:
            issues.append(f"catalogue.ja.json: missing section {key}")
            continue
        issues.extend(catalogue_section_issues(english_section, japanese_section))
        issues.extend(source_section_issues(site_path, english_section, japanese_section))
    unexpected = set(translated_sections) - {
        section["key"] for section in english.get("sections", [])
    }
    if unexpected:
        issues.append(f"catalogue.ja.json: unexpected sections: {', '.join(sorted(unexpected))}")
    return issues


def catalogue_provenance_issues(
    site_path: Path, english: dict[str, object], japanese: dict[str, object]
) -> list[str]:
    tree = english.get("sourceTree", {})
    if not isinstance(tree, dict):
        return ["catalogue.json: sourceTree must be an object"]
    issues = []
    if tree != japanese.get("sourceTree"):
        issues.append("Bilingual function catalogue sourceTree metadata differs")
    parent = tree.get("parent", "")
    if not isinstance(parent, str) or not re.fullmatch(r"[0-9a-f]{7,40}", parent):
        issues.append(f"catalogue.json: invalid parent commit: {parent!r}")
    expected_umrs = subprocess.check_output(
        ["git", "rev-parse", "--short", "HEAD:umrs"], cwd=site_path.parent, text=True
    ).strip()
    if tree.get("umrs") != expected_umrs:
        issues.append(f"catalogue.json: UMRS provenance {tree.get('umrs')!r} != {expected_umrs!r}")
    return issues


def function_catalogue_issues(site_path: Path) -> list[str]:
    try:
        english = json.loads((site_path / "catalogue.json").read_text(encoding="utf-8"))
        japanese = json.loads((site_path / "catalogue.ja.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return [f"Bilingual function catalogue is missing or invalid: {error}"]
    issues = catalogue_sections_issues(site_path, english, japanese)
    issues.extend(catalogue_provenance_issues(site_path, english, japanese))
    identifiers = [
        record["id"]
        for section in english.get("sections", [])
        for record in section.get("functions", [])
    ]
    if len(identifiers) != 112 or len(set(identifiers)) != 112:
        issues.append(
            f"Expected exactly 112 unique canonical function IDs, found {len(identifiers)} records"
        )
    return issues


def bilingual_search_issues(index: list[dict[str, object]]) -> list[str]:
    return [
        f"search-index.json: {page.get('url')}: missing {field}"
        for page in index
        for field in ("titleJa", "previewJa", "searchJa", "sectionJa")
        if not page.get(field)
    ]


def manifest_provenance_issues(manifest: dict[str, object]) -> list[str]:
    chapter_pages = {page.get("url"): page for page in manifest.get("pages", [])}
    issues = []
    for url, _source, _section, _description, _notice in ROUTES:
        provenance = chapter_pages.get(url, {}).get("translation", {}).get("ja", {})
        valid_sha = re.fullmatch(r"[0-9a-f]{64}", provenance.get("englishSourceSha256", ""))
        if not provenance.get("sources") or not valid_sha:
            issues.append(
                f"manual-manifest.json: {url}: missing Japanese source provenance or English SHA256"
            )
    return issues


def search_manifest_issues(site_path: Path, page_count: int) -> list[str]:
    try:
        index = json.loads((site_path / "search-index.json").read_text(encoding="utf-8"))
        manifest = json.loads((site_path / "manual-manifest.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return [f"Search index or manifest is missing or invalid: {error}"]
    issues = bilingual_search_issues(index)
    issues.extend(manifest_provenance_issues(manifest))
    if len(index) != page_count or manifest.get("schemaVersion") != "1.0":
        issues.append("Search index or manual manifest is inconsistent with generated pages")
    return issues


def fail_if_needed(issues: list[str]) -> None:
    if issues:
        raise SystemExit(
            "\n".join([f"Manual validation failed with {len(issues)} issue(s):", *issues[:80]])
        )


def main(site_path: Path = SITE) -> None:
    pages = [site_path / "index.html", site_path / "functions.html", *site_path.glob("*/*.html")]
    issues = [issue for page in pages if page.exists() for issue in audit_page(page)]
    issues.extend(
        f"missing generated page: {url}"
        for url in expected_urls()
        if not (site_path / url).exists()
    )
    issues.extend(accessibility_issues(site_path))
    issues.extend(fallback_claim_issues(site_path, pages))
    issues.extend(chapter_translation_issues(site_path))
    issues.extend(diagram_issues(site_path))
    issues.extend(function_catalogue_issues(site_path))
    issues.extend(search_manifest_issues(site_path, len(pages)))
    fail_if_needed(issues)
    print(
        f"Manual validation passed: {len(pages)} pages, two complete languages, 112 Japanese functions, "
        "bilingual diagrams, unique IDs, valid local links, source provenance, search and manifest checks"
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else SITE)
