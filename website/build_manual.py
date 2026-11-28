#!/usr/bin/env python3
"""Build the multi-page R4 + UMRS manual for static GitHub Pages.

Run from the repository root with Python 3.11+ and the markdown-it-py package:
    python3 website/build_manual.py
The generated JSON manifest and search index are framework-neutral inputs for
a later Next.js frontend.
"""

from __future__ import annotations

import html
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

from manual_routes import ROUTES, SECTION_ORDER, SECTIONS
from markdown_it import MarkdownIt

REPO = Path(__file__).resolve().parents[1]
DOCS = REPO / "docs"
SITE = REPO / "website"
EXTERNAL_SOURCES = os.environ.get("R4_MANUAL_EXTERNAL_SOURCES") == "1"
REPO_RAW = "https://raw.githubusercontent.com/R-CCS-HPBD/r4/main"
REPO_BLOB = "https://github.com/R-CCS-HPBD/r4/blob/main"
MD = MarkdownIt("commonmark", {"html": True, "linkify": True, "typographer": False}).enable("table")
TOP_LINKS = [
    ("Get started", "start/index.html", "start"),
    ("Researcher guide", "guide/index.html", "guide"),
    ("Research & knowledge", "research/index.html", "research"),
    ("CLI · SDK · API", "reference/index.html", "reference"),
    ("Operations", "operations/index.html", "operations"),
]
JAPANESE_SECTION_KEYWORDS = {
    "Get started": "はじめに インストール 認証 ログイン プロジェクト クイックスタート トラブルシューティング",
    "Concepts & architecture": "概念 アーキテクチャ 設計 セキュリティ 用語",
    "Researcher guide": "研究者 コンソール チャット モデル エンドポイント ワークフロー ジョブ MCP ビジョン",
    "Research & knowledge": "研究 ナレッジ RAG カタログ 自律研究 HPC リモートセッション",
    "CLI, SDK & API reference": "CLI SDK API プロトコル 環境変数 機能カタログ リファレンス",
    "Operations & deployment": "運用 デプロイ スタンドアロン ユーザー 管理 UMRS 本番",
    "Architecture & contributors": "開発者 アーキテクチャ ADR ドキュメント 貢献",
    "Current state & design gaps": "現状 実装 計画 ギャップ スナップショット",
    "Reference": "機能カタログ 実装済み 一部実装 計画中 参照",
    "Home": "マニュアル ホーム 研究者 運用者 開発者 はじめに インストール 認証 プロジェクト ナレッジ ワークフロー 自律研究 スタンドアロン 機能カタログ",
}


def read_source(relative: str) -> str:
    return (REPO / relative).read_text(encoding="utf-8")


def title_from_markdown(markdown: str, fallback: str) -> str:
    match = re.search(r"^#\s+(.+?)\s*$", markdown, re.MULTILINE)
    return match.group(1).strip() if match else fallback


def route_title(source: str, fallback: str) -> str:
    return title_from_markdown(read_source(source), fallback)


def strip_tags(value: str) -> str:
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", value))).strip()


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", strip_tags(value).lower()).strip("-")
    return slug or "section"


def add_heading_ids(document: str) -> tuple[str, list[dict[str, str]]]:
    seen: dict[str, int] = {}
    toc: list[dict[str, str]] = []

    def replace(match: re.Match[str]) -> str:
        level, body = match.group(1), match.group(2)
        base = slugify(strip_tags(body))
        seen[base] = seen.get(base, 0) + 1
        anchor = base if seen[base] == 1 else f"{base}-{seen[base]}"
        if level in {"2", "3"}:
            toc.append({"id": anchor, "title": strip_tags(body), "level": level})
        return f'<h{level} id="{anchor}">{body}</h{level}>'

    return re.sub(r"<h([1-4])>(.*?)</h\1>", replace, document, flags=re.DOTALL), toc


def source_route_map() -> dict[Path, str]:
    return {
        (REPO / source).resolve(): url for url, source, _section, _description, _notice in ROUTES
    }


def root_prefix(output: Path) -> str:
    return os.path.relpath(SITE, output.parent).replace(os.sep, "/")


def rooted(root: str, path: str) -> str:
    return f"./{path}" if root == "." else f"{root}/{path}"


def current_attr(current: bool) -> str:
    return ' aria-current="page"' if current else ""


def skip_link(path: str) -> bool:
    return (
        not path
        or path.startswith(("#", "//"))
        or bool(re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", path))
    )


def target_url(path: str, output: Path, source: Path, route_map: dict[Path, str]) -> str:
    parts = urlsplit(path)
    if skip_link(path):
        return path
    absolute = (source.parent / unquote(parts.path)).resolve() if parts.path else source
    route = route_map.get(absolute)
    if not route and (EXTERNAL_SOURCES or not absolute.is_relative_to(DOCS)):
        web_path = f"/R-CCS-HPBD/r4/main/{absolute.relative_to(REPO).as_posix()}"
        return urlunsplit(
            ("https", "raw.githubusercontent.com", web_path, parts.query, parts.fragment)
        )
    target = SITE / route if route else absolute
    relative = os.path.relpath(target, output.parent).replace(os.sep, "/")
    return urlunsplit(("", "", relative, parts.query, parts.fragment))


def rewrite_targets(document: str, output: Path, source: Path, route_map: dict[Path, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        return f'{match.group(1)}="{target_url(match.group(2), output, source, route_map)}"'

    return re.sub(r"\b(href|src)=\"([^\"]+)\"", replace, document)


def plain_text(document: str) -> str:
    without_code = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", document, flags=re.DOTALL)
    return re.sub(r"\s+", " ", strip_tags(without_code)).strip()


def language_control() -> str:
    return '<div class="language-switch" role="group" aria-label="Language / 言語"><button type="button" data-language-choice="en" aria-pressed="true">EN</button><button type="button" data-language-choice="ja" aria-pressed="false">日本語</button></div>'


def header(root: str, section: str | None) -> str:
    links = [
        f'<a href="{rooted(root, url)}"{current_attr(key == section)}>{label}</a>'
        for label, url, key in TOP_LINKS
    ]
    links.append(
        f'<a href="{rooted(root, "functions.html")}"{current_attr(section == "functions")}>Functions</a>'
    )
    return f'''<header class="doc-header"><div class="doc-header__inner">
      <a class="doc-brand" href="{rooted(root, "index.html")}">R4 + UMRS <span>Documentation manual</span></a>
      <button id="nav-toggle" class="nav-toggle" type="button" aria-expanded="false" aria-controls="doc-navigation">Menu</button>
      <nav id="doc-navigation" class="doc-header__nav" aria-label="Primary manual navigation" data-i18n-aria-label="nav.primary">{"".join(links)}</nav>
      {language_control()}
      <div class="doc-search"><input id="site-search" type="search" placeholder="Search the manual…  ( / )" aria-label="Search the R4 and UMRS manual" data-i18n-aria-label="nav.searchAria"><div id="site-search-results" class="site-search-results" aria-live="polite"></div></div>
    </div></header>'''


def sidebar(root: str, current_url: str) -> str:
    groups = []
    for key in SECTION_ORDER:
        section = SECTIONS[key]
        links = [
            f'<a href="{rooted(root, f"{key}/index.html")}"{current_attr(current_url == f"{key}/index.html")} data-i18n="nav.sectionGuide">Section guide</a>'
        ]
        for url, source, route_section, description, _notice in ROUTES:
            if route_section == key:
                current = ' aria-current="page"' if current_url == url else ""
                links.append(
                    f'<a href="{rooted(root, url)}"{current} lang="en">{html.escape(route_title(source, description))}</a>'
                )
        if key == "reference":
            current = ' aria-current="page"' if current_url == "functions.html" else ""
            links.append(
                f'<a href="{rooted(root, "functions.html")}"{current} data-i18n="functions.catalogue">Function catalogue</a>'
            )
        current_group = current_url == f"{key}/index.html" or current_url.startswith(f"{key}/")
        groups.append(
            f'<div class="manual-sidebar__group{(" is-current" if current_group else "")}"><strong data-i18n-section="{key}">{html.escape(section["title"])}</strong>{"".join(links)}</div>'
        )
    return f'<nav class="manual-sidebar" aria-label="Manual chapters" data-i18n-aria-label="nav.chapters">{"".join(groups)}</nav>'


def page_toc(entries: list[dict[str, str]]) -> str:
    if not entries:
        return '<aside class="page-toc"><strong data-i18n="toc.title">On this page</strong><span data-i18n="toc.empty">Use the chapter headings to navigate.</span></aside>'
    links = [
        f'<a class="toc-h{item["level"]}" href="#{item["id"]}">{html.escape(item["title"])}</a>'
        for item in entries
    ]
    return f'<aside class="page-toc"><strong data-i18n="toc.title">On this page</strong>{"".join(links)}</aside>'


def breadcrumbs(root: str, section: str, title: str) -> str:
    label = SECTIONS[section]["title"]
    return f'<nav class="breadcrumbs" aria-label="Breadcrumb" data-i18n-aria-label="nav.breadcrumb"><a href="{rooted(root, "index.html")}" data-i18n="nav.home">Manual home</a><span>›</span><a href="{rooted(root, f"{section}/index.html")}" data-i18n-section="{section}">{html.escape(label)}</a><span>›</span><span lang="en">{html.escape(title)}</span></nav>'


def source_note(output: Path, source: Path, notice: str | None) -> str:
    relative = os.path.relpath(source, output.parent).replace(os.sep, "/")
    if EXTERNAL_SOURCES or not source.is_relative_to(DOCS):
        relative = f"{REPO_BLOB}/{source.relative_to(REPO).as_posix()}"
    style = "source-note source-note--dated" if notice else "source-note"
    guidance = (
        notice
        or "Availability and flags can vary by deployment. Verify executable examples against your installed release."
    )
    warning = f'<span><strong data-i18n="source.readCare">Read with care</strong>: <span lang="en">{html.escape(guidance)}</span></span>'
    japanese_note = '<div class="language-source-note" data-ja-only hidden data-i18n="source.englishNotice">This chapter is available in English.</div>'
    return f'<div class="{style}"><a href="{relative}"><span data-i18n="source.original">Original source</span>: {source.relative_to(REPO)}</a>{warning}</div>{japanese_note}'


def prev_next(root: str, sequence: list[tuple[str, str]], index: int) -> str:
    previous = sequence[index - 1] if index > 0 else ("index.html", "Manual home")
    following = sequence[index + 1] if index + 1 < len(sequence) else ("index.html", "Manual home")
    return f'''<nav class="prev-next" aria-label="Adjacent manual pages">
      <a href="{rooted(root, previous[0])}"><span data-i18n="source.previous">← Previous</span><strong lang="en">{html.escape(previous[1])}</strong></a>
      <a class="next" href="{rooted(root, following[0])}"><span data-i18n="source.next">Next →</span><strong lang="en">{html.escape(following[1])}</strong></a>
    </nav>'''


def page_shell(
    output: Path, title: str, section: str, body: str, toc: list[dict[str, str]], extra: str
) -> str:
    root = root_prefix(output)
    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="{html.escape(title)} · R4 + UMRS documentation manual"><title>{html.escape(title)} · R4 + UMRS Manual</title>
<link rel="stylesheet" href="{rooted(root, "styles.css")}"><link rel="stylesheet" href="{rooted(root, "manual.css")}"><script src="{rooted(root, "i18n.js")}" defer></script><script src="{rooted(root, "manual.js")}" defer></script></head>
<body data-root="{root}"><a class="skip-link" href="#manual-content">Skip to chapter</a>{header(root, section)}
<div class="manual-layout">{sidebar(root, extra)}<main id="manual-content" class="manual-main">{body}</main>{page_toc(toc)}</div>
<footer class="manual-footer">R4 · UMRS · Documentation manual · {html.escape(SECTIONS[section]["title"])}</footer></body></html>'''


def navigation_sequence() -> list[tuple[str, str]]:
    sequence = [("index.html", "Manual home")]
    for key in SECTION_ORDER:
        sequence.append((f"{key}/index.html", SECTIONS[key]["title"]))
        sequence.extend(
            (url, route_title(source, description))
            for url, source, section, description, _notice in ROUTES
            if section == key
        )
        if key == "reference":
            sequence.append(("functions.html", "Function catalogue"))
    return sequence


def build_chapter(
    route: tuple[str, str, str, str, str | None],
    route_map: dict[Path, str],
    sequence: list[tuple[str, str]],
) -> dict[str, str]:
    url, source_relative, section, description, notice = route
    source = (REPO / source_relative).resolve()
    output = SITE / url
    markdown = read_source(source_relative)
    title = title_from_markdown(markdown, description)
    markdown = re.sub(r"^#\s+.+?$", "", markdown, count=1, flags=re.MULTILINE)
    rendered, toc = add_heading_ids(MD.render(markdown))
    rendered = f"<h1>{html.escape(title)}</h1>{rendered}"
    rendered = rewrite_targets(rendered, output, source, route_map)
    index = next(i for i, item in enumerate(sequence) if item[0] == url)
    root = root_prefix(output)
    body = breadcrumbs(root, section, title) + source_note(output, source, notice)
    body += f'<article class="manual-article" lang="en">{rendered}</article>{prev_next(root, sequence, index)}'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(page_shell(output, title, section, body, toc, url), encoding="utf-8")
    text = plain_text(rendered)
    return {
        "title": title,
        "section": SECTIONS[section]["title"],
        "url": url,
        "preview": text[:190],
        "search": f"{title} {text[:18000]}".lower(),
        "source": source_relative,
        "description": description,
        "notice": notice or "",
    }


def build_section_index(key: str, sequence: list[tuple[str, str]]) -> dict[str, str]:
    section = SECTIONS[key]
    url = f"{key}/index.html"
    output = SITE / url
    root = root_prefix(output)
    cards = []
    for route_url, source, route_section, description, _notice in ROUTES:
        if route_section == key:
            title = route_title(source, description)
            cards.append(
                f'<a class="path-card" lang="en" href="{rooted(root, route_url)}"><h2>{html.escape(title)}</h2><p>{html.escape(description)}</p><div class="path-card__links">Open chapter →</div></a>'
            )
    if key == "reference":
        cards.append(
            f'<a class="path-card path-card--r4" lang="en" href="{rooted(root, "functions.html")}"><h2>Function catalogue</h2><p>Search all 112 implemented, partial, planned and open-design function entries.</p><div class="path-card__links">Open reference →</div></a>'
        )
    body = breadcrumbs(root, key, section["title"])
    body += f"""<article class="manual-article"><h1 data-i18n-section="{key}">{html.escape(section["title"])}</h1><p class="section-intro" lang="en">{html.escape(section["description"])}</p></article>
    <div class="path-grid">{"".join(cards)}</div>"""
    index = next(i for i, item in enumerate(sequence) if item[0] == url)
    body += prev_next(root, sequence, index)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(page_shell(output, section["title"], key, body, [], url), encoding="utf-8")
    return {
        "title": section["title"],
        "section": section["title"],
        "url": url,
        "preview": section["description"][:190],
        "search": f"{section['title']} {section['description']}".lower(),
        "description": section["description"],
    }


def expected_urls() -> set[str]:
    urls = {"index.html", "functions.html"}
    urls.update(f"{key}/index.html" for key in SECTION_ORDER)
    urls.update(url for url, _source, _section, _description, _notice in ROUTES)
    return urls


def prune_stale_pages() -> None:
    manifest = SITE / "manual-manifest.json"
    if not manifest.exists():
        return
    previous = json.loads(manifest.read_text(encoding="utf-8"))
    for page in previous.get("pages", []):
        relative = page.get("url", "")
        if relative.endswith(".html") and relative not in expected_urls():
            (SITE / relative).unlink(missing_ok=True)


def manifest_page(page: dict[str, str]) -> dict[str, str]:
    fields = ("title", "section", "url", "source", "description", "notice")
    return {key: page[key] for key in fields if page.get(key)}


def write_search_index(pages: list[dict[str, str]]) -> None:
    extras = [
        {
            "title": "R4 + UMRS Documentation Manual",
            "section": "Home",
            "url": "index.html",
            "preview": "Choose a researcher, operator or developer path through the complete manual.",
            "search": "r4 umrs manual getting started researcher operations architecture functions",
        },
        {
            "title": "Function catalogue",
            "section": "Reference",
            "url": "functions.html",
            "preview": "Search all current and planned R4 and UMRS functions.",
            "search": "function catalogue implemented partial planned absent contradicts d-01 d-80 r4 umrs scientific catalog",
        },
    ]
    for page in pages:
        if page["section"] in JAPANESE_SECTION_KEYWORDS:
            page["search"] = f"{page['search']} {JAPANESE_SECTION_KEYWORDS[page['section']]}"
    extras[0]["search"] = f"{extras[0]['search']} {JAPANESE_SECTION_KEYWORDS['Home']}"
    extras[1]["search"] = f"{extras[1]['search']} {JAPANESE_SECTION_KEYWORDS['Reference']}"
    pages = sorted([*pages, *extras], key=lambda page: (page["section"], page["title"]))
    (SITE / "search-index.json").write_text(
        json.dumps(pages, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    manifest = {
        "schemaVersion": "1.0",
        "generatedBy": "website/build_manual.py",
        "pages": [manifest_page(p) for p in pages],
    }
    (SITE / "manual-manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def sync_function_provenance() -> None:
    metadata = json.loads((SITE / "catalogue.json").read_text(encoding="utf-8"))
    tree = metadata["sourceTree"]
    replacement = (
        f'<p class="sources__commit">Generated on {metadata["builtOn"]} from parent '
        f"<code>{tree['parent']}</code> · UMRS <code>{tree['umrs']}</code>. "
        f"Status evidence reviewed on {metadata['verifiedOn']}; a later build does not advance that review. "
        "Recheck the D-row and newest ADR rollout before external use.</p>"
    )
    path = SITE / "functions.html"
    updated = re.sub(
        r'<p class="sources__commit">.*?</p>',
        replacement,
        path.read_text(encoding="utf-8"),
        count=1,
        flags=re.DOTALL,
    )
    path.write_text(updated, encoding="utf-8")


def main() -> None:
    prune_stale_pages()
    subprocess.run(["node", str(SITE / "build.js")], cwd=REPO, check=True)
    sync_function_provenance()
    route_map = source_route_map()
    sequence = navigation_sequence()
    pages = [build_section_index(key, sequence) for key in SECTION_ORDER]
    pages.extend(build_chapter(route, route_map, sequence) for route in ROUTES)
    write_search_index(pages)
    subprocess.run([sys.executable, str(SITE / "validate_manual.py")], cwd=REPO, check=True)
    print(
        f"Built {len(ROUTES)} Markdown chapters + {len(SECTION_ORDER)} section guides + home + function catalogue"
    )


if __name__ == "__main__":
    main()
