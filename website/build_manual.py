#!/usr/bin/env python3
"""Build the bilingual, framework-free R4 + UMRS manual.

English Markdown is canonical. Japanese chapters are complete translated sources,
not a runtime fallback. All translations are checked for source freshness and
Markdown structure before any generated page is written.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

from manual_routes import ROUTES, SECTION_ORDER, SECTIONS
from markdown_it import MarkdownIt
from visual_guides import add_visual_guide

REPO = Path(__file__).resolve().parents[1]
DOCS = REPO / "docs"
SITE = REPO / "website"
EXTERNAL_SOURCES = os.environ.get("R4_MANUAL_EXTERNAL_SOURCES") == "1"
REPO_RAW = "https://raw.githubusercontent.com/R-CCS-HPBD/r4/main"
REPO_BLOB = "https://github.com/R-CCS-HPBD/r4/blob/main"
MD = MarkdownIt("commonmark", {"html": True, "linkify": True, "typographer": False}).enable("table")
MERMAID_BLOCK = re.compile(r'<pre><code class="language-mermaid">(.*?)</code></pre>', re.DOTALL)
MERMAID_COPY = {
    "en": {
        "diagram": "Mermaid diagram",
        "label": "Diagram",
        "hint": "Scroll horizontally · source below",
        "fit": "Fit width",
        "fullscreen": "Full screen",
        "loading": "Diagram rendering needs JavaScript. Open Diagram source below to read it.",
        "source": "Diagram source",
        "noscript": "JavaScript is off. Open Diagram source to read this Mermaid diagram.",
    },
    "ja": {
        "diagram": "Mermaid 図",
        "label": "図",
        "hint": "横にスクロール · ソースは下",
        "fit": "幅に合わせる",
        "fullscreen": "全画面",
        "loading": "図の描画には JavaScript が必要です。下の「図のソース」を開いて確認できます。",
        "source": "図のソース",
        "noscript": "JavaScript が無効です。「図のソース」を開いて Mermaid 図を確認してください。",
    },
}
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
JAPANESE_SECTIONS = {
    "start": (
        "はじめに",
        "R4 をインストールし、プラットフォームを理解して、認証と最初の研究タスクを進めます。",
    ),
    "concepts": (
        "概念・アーキテクチャ",
        "R4 と UMRS の責任分界、目標設計、プロトコル、セキュリティ境界、共通語彙を説明します。",
    ),
    "guide": (
        "研究者ガイド",
        "日常的なコンソール、コンパニオン、プロジェクト、モデル、ワークフロー、ビジョン、MCP の操作方法を示します。",
    ),
    "research": (
        "研究・ナレッジ",
        "RAG、ナレッジグラフ、Scientific Catalog、自律研究、リモート研究セッションを扱います。",
    ),
    "reference": (
        "CLI・SDK・API リファレンス",
        "正確なクライアントコマンド、Python インターフェース、HTTP レーン、プロトコル、環境変数、機能の状態を示します。",
    ),
    "operations": (
        "運用・デプロイ",
        "スタンドアロン起動、デプロイ形態、ユーザー管理、UMRS 運用、本番運用の準備状況を説明します。",
    ),
    "developers": (
        "アーキテクチャ・開発者",
        "コードマップ、ドキュメント規約、開発者向けオンボーディング、Architecture Decision Records を案内します。",
    ),
    "status": (
        "現状と設計ギャップ",
        "現在のプラットフォーム根拠、正準の D 行ギャップ分析、コードとロールアウトの違いを確認できます。",
    ),
}
DEFAULT_NOTICE = "Availability and flags can vary by deployment. Verify executable examples against your installed release."
DEFAULT_NOTICE_JA = "利用できる機能とフラグはデプロイ環境によって異なります。実行例は、インストール済みのリリースで確認してください。"
JAPANESE_NOTICES = {
    "Dated operational reference. It may describe pre-design-reset components or retired topology. Use the current design, newest ADR rollout and deployed-site configuration to resolve any conflict.": "日付のある運用参考資料です。設計リセット前の構成要素や廃止されたトポロジーが含まれる場合があります。矛盾する記述は、現在の設計、最新の ADR ロールアウト、デプロイ済みサイトの設定を優先して解決してください。",
    "This is the canonical target adopted 2026-09-22, not an implementation-status claim. Use the gap analysis and newest ADR rollouts for current behavior.": "これは 2026-09-22 に採用された正準の目標設計であり、実装状況を示すものではありません。現在の動作は、ギャップ分析と最新の ADR ロールアウトで確認してください。",
    "Mixed-date chapter. References to the retired JS/Ink companion UI are historical; use the separate Console v3 reference for the current interactive surface.": "複数時点の記述を含む章です。廃止された JS/Ink コンパニオン UI への言及は履歴上のものです。現在の操作画面は、別章の Console v3 リファレンスを参照してください。",
    "Refreshed section-by-section on 2026-09-24, not wholly revalidated today. Publication delivery and several governed plan features remain open in the gap register.": "2026-09-24 にセクションごとへ更新したもので、章全体を現在再検証したわけではありません。成果物の公開と、ガバナンス付き計画の複数機能は、ギャップ登録上で未解決です。",
    "Refresh scope is section-specific: export/import sections were revised 2026-09-24 and ingest-model notes added 2026-11-12/13. Earlier sections keep their original verification date.": "更新範囲はセクションごとに異なります。エクスポート／インポートは 2026-09-24 に更新し、取り込みモデルの注記は 2026-11-12／13 に追加しました。それ以前のセクションは、各記述の検証日を保持しています。",
    "Availability depends on an enabled front-end venue. The chapter's 'available since' statement is not a current deployment receipt.": "利用には front-end venue が有効である必要があります。章内の『いつから利用可能か』という記述は、現在のデプロイを証明するものではありません。",
    "This chapter deliberately mixes merged, staged, undeployed and acceptance-pending status lines. Do not present every gated-delegation function as live for every researcher.": "この章には、マージ済み、ステージ済み、未デプロイ、受け入れ待ちの状態が意図的に混在しています。ゲート付き委任のすべての機能が、全研究者の環境で利用可能であるとは説明しないでください。",
    "Contains dated tests and some older image-availability claims. The stand-alone operator README and newest ADR rollout take precedence; development/evaluation use does not imply sensitive-data readiness.": "日付のあるテスト結果と古いイメージ利用可能性の記述を含みます。スタンドアロン運用 README と最新の ADR ロールアウトを優先してください。開発・評価用途で使えることは、機密データへの対応を意味しません。",
    "This is a named implementation snapshot with a 2026-09-22 basis, not a live-status audit. Use the current gap rows and newest ADR rollout evidence for newer behavior.": "これは 2026-09-22 を基準とする明示的な実装スナップショットであり、現在の稼働状況の監査ではありません。より新しい動作は、現在のギャップ行と最新の ADR ロールアウト記録で確認してください。",
    "Use row-level statuses and the function catalogue's aggregates. Top-level summary counts can lag later D-row additions and reopenings.": "行ごとのステータスと機能カタログの集計を参照してください。冒頭の要約数は、後から追加または再オープンされた D 行に追いついていない場合があります。",
}
SHA_PATTERN = re.compile(r"\A<!-- r4-source-sha256: ([0-9a-fA-F]{64}) -->(?:\r?\n|$)")
JAPANESE_PATTERN = re.compile(r"[\u3040-\u30ff\u3400-\u9fff]")
TRANSLATION_FIELDS = ("title", "section", "url", "source", "description", "notice")


class TranslationError(ValueError):
    """One or more translations cannot be published safely."""


@dataclass(frozen=True)
class Chapter:
    url: str
    source_relative: str
    section: str
    description: str
    notice: str | None
    source: Path
    english: str
    japanese: str
    title: str
    title_ja: str
    description_ja: str
    source_sha256: str
    translation_sources: tuple[Path, ...]


def read_source(relative: str) -> str:
    return (REPO / relative).read_text(encoding="utf-8")


def strip_tags(value: str) -> str:
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", value))).strip()


def plain_text(document: str) -> str:
    without_code = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", document, flags=re.DOTALL)
    without_code = re.sub(
        r'<pre class="mermaid-print-source"[^>]*>.*?</pre>', " ", without_code, flags=re.DOTALL
    )
    return re.sub(r"\s+", " ", strip_tags(without_code)).strip()


def title_from_markdown(markdown: str, fallback: str) -> str:
    match = re.search(r"^#\s+(.+?)\s*$", markdown, re.MULTILINE)
    if not match:
        return fallback
    return plain_text(MD.renderInline(match.group(1).strip()))


def without_h1(markdown: str) -> str:
    return re.sub(r"^#\s+.+?$", "", markdown, count=1, flags=re.MULTILINE)


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", strip_tags(value).lower()).strip("-")
    return slug or "section"


def japanese_lead(markdown: str, fallback: str) -> str:
    tokens = MD.parse(markdown)
    for index, token in enumerate(tokens[:-1]):
        if token.type != "paragraph_open" or tokens[index + 1].type != "inline":
            continue
        text = plain_text(MD.renderInline(tokens[index + 1].content))
        if JAPANESE_PATTERN.search(text):
            return text if len(text) <= 220 else f"{text[:217]}…"
    return fallback


def split_source_comment(markdown: str, path: Path) -> tuple[str, str]:
    match = SHA_PATTERN.match(markdown)
    if not match:
        raise TranslationError(
            f"{path}: Japanese content must begin with <!-- r4-source-sha256: HEX -->; "
            "add the SHA256 of the exact canonical English bytes"
        )
    if "r4-source-sha256:" in markdown[match.end() :]:
        raise TranslationError(f"{path}: source SHA comment is allowed only once, at the beginning")
    return match.group(1).lower(), markdown[match.end() :]


def status_comment_shape(content: str) -> tuple[object, ...] | None:
    stripped = content.strip()
    is_status = re.search(r"(?:^|\n)\s*(?:Status|ステータス|状態)\s*:", stripped)
    if not (stripped.startswith("<!--") and stripped.endswith("-->") and is_status):
        return None
    inner = stripped[4:-3]
    if "<!--" in inner or "-->" in inner:
        return None
    protected_code = tuple(re.findall(r"`[^`\n]+`", inner))
    return ("translatable-status-comment", len(stripped.splitlines()), protected_code)


def token_content_shape(token: object) -> object:
    token_type = token.type
    if token_type == "fence":
        return (token.info, token.content)
    if token_type in {"code_block", "code_inline"}:
        return token.content
    if token_type in {"html_block", "html_inline"}:
        return status_comment_shape(token.content) or ("exact-html", token.content)
    if token_type in {"inline", "text", "image"}:
        return None
    return token.content


def token_attributes(token: object) -> dict[str, str]:
    attributes = dict(token.attrs or {})
    if token.type == "image":
        attributes.pop("alt", None)
    if token.type in {"image", "link_open"}:
        attributes.pop("title", None)
    return attributes


def token_shape(token: object) -> tuple[object, ...]:
    return (
        token.type,
        token.tag,
        token.nesting,
        token.markup,
        token_attributes(token),
        token_content_shape(token),
    )


def token_rows(tokens: list[object], prefix: str = "") -> list[tuple[str, tuple[object, ...]]]:
    rows = []
    ignored_prose_tokens = {"text", "text_special", "softbreak"}
    structural_tokens = [token for token in tokens if token.type not in ignored_prose_tokens]
    for index, token in enumerate(structural_tokens, 1):
        location = f"{prefix}{index}:{token.type}"
        rows.append((location, token_shape(token)))
        if token.children:
            rows.extend(token_rows(token.children, f"{location}/"))
    return rows


def compact_shape(shape: tuple[object, ...]) -> str:
    value = repr(shape)
    return (
        value
        if len(value) <= 650
        else f"{value[:500]}… sha256={hashlib.sha256(value.encode()).hexdigest()}"
    )


def translation_structure_issue(english: str, japanese: str) -> str | None:
    source_rows = token_rows(MD.parse(english))
    translated_rows = token_rows(MD.parse(japanese))
    for index in range(max(len(source_rows), len(translated_rows))):
        source = source_rows[index] if index < len(source_rows) else ("<missing>", ())
        translated = translated_rows[index] if index < len(translated_rows) else ("<missing>", ())
        if source == translated:
            continue
        location = source[0] if source[0] != "<missing>" else translated[0]
        return (
            f"Markdown token {index + 1} ({location}) differs;\n"
            f"  English structure: {compact_shape(source[1])}\n"
            f"  Japanese structure: {compact_shape(translated[1])}\n"
            "  Preserve block/inline tokens, link destinations, image sources, code and HTML; "
            "translate prose only (link titles, image alt text and a Status HTML comment may be translated)."
        )
    return None


def fragment_sources(directory: Path) -> list[Path]:
    sources = sorted(directory.glob("*.md"), key=lambda path: path.name)
    invalid = [path.name for path in sources if not re.fullmatch(r"\d+\.md", path.name)]
    if invalid:
        raise TranslationError(
            f"{directory}: fragment names must be numeric *.md; invalid: {', '.join(invalid)}"
        )
    if not sources:
        raise TranslationError(f"{directory}: fragment directory contains no *.md files")
    return sources


def japanese_sources(url: str, locale_site: Path) -> list[Path]:
    exact = locale_site / "locales/ja/chapters" / Path(url).with_suffix(".md")
    fragments = exact.with_suffix("")
    if exact.exists() and fragments.exists():
        raise TranslationError(
            f"{url}: conflicting Japanese sources: use either {exact} or {fragments}, not both"
        )
    if exact.is_file():
        return [exact]
    if fragments.is_dir():
        return fragment_sources(fragments)
    raise TranslationError(
        f"{url}: missing Japanese translation; create {exact} or numeric fragments under {fragments}/"
    )


def join_fragments(fragments: list[str], boundaries: tuple[int, ...]) -> str:
    parts = [fragments[0]]
    for index, fragment in enumerate(fragments[1:]):
        parts.extend(["\n" if index in boundaries else "", fragment])
    return "".join(parts)


def translation_candidates(fragments: list[str]):
    yield join_fragments(fragments, ())
    yield join_fragments(fragments, tuple(range(len(fragments) - 1)))
    for count in range(1, len(fragments) - 1):
        for boundaries in combinations(range(len(fragments) - 1), count):
            yield join_fragments(fragments, boundaries)


def reconstruct_translation(fragments: list[str], english: str) -> str:
    direct = join_fragments(fragments, ())
    provenance = SHA_PATTERN.match(direct)
    prefix = provenance.group(0) if provenance else ""
    if prefix:
        fragments[0] = fragments[0][len(prefix) :]
    if translation_structure_issue(english, prefix.join(fragments)) is None:
        return direct
    if len(fragments) > 12:
        raise TranslationError("more than 12 fragments need manual boundary reconciliation")
    for candidate in translation_candidates(fragments):
        if translation_structure_issue(english, candidate) is None:
            return prefix + candidate
    return direct


def validated_chapter(route: tuple[str, str, str, str, str | None], locale_site: Path) -> Chapter:
    url, source_relative, section, description, notice = route
    if notice and notice not in JAPANESE_NOTICES:
        raise TranslationError(f"{url}: no Japanese mapping for its dated/rollout notice: {notice}")
    source = (REPO / source_relative).resolve()
    source_bytes = source.read_bytes()
    expected_sha = hashlib.sha256(source_bytes).hexdigest()
    english = source_bytes.decode("utf-8")
    sources = japanese_sources(url, locale_site)
    fragments = [path.read_text(encoding="utf-8") for path in sources]
    translation = reconstruct_translation(fragments, english)
    actual_sha, japanese = split_source_comment(translation, sources[0])
    if actual_sha != expected_sha:
        raise TranslationError(
            f"{sources[0]}: stale English source SHA; expected {expected_sha}, found {actual_sha}. "
            "Refresh the Japanese translation against the current English source and update its SHA comment"
        )
    structure_issue = translation_structure_issue(english, japanese)
    if structure_issue:
        raise TranslationError(f"{url} ({', '.join(map(str, sources))}): {structure_issue}")
    if not JAPANESE_PATTERN.search(plain_text(MD.render(japanese))):
        raise TranslationError(
            f"{sources[0]}: no Japanese prose found; an English-copy fallback is not publishable"
        )
    title = title_from_markdown(english, description)
    title_ja = title_from_markdown(japanese, title)
    return Chapter(
        url,
        source_relative,
        section,
        description,
        notice,
        source,
        english,
        japanese,
        title,
        title_ja,
        japanese_lead(japanese, title_ja),
        expected_sha,
        tuple(sources),
    )


def load_chapters(locale_site: Path = SITE) -> list[Chapter]:
    chapters = []
    errors = []
    for route in ROUTES:
        try:
            chapters.append(validated_chapter(route, locale_site))
        except (OSError, UnicodeError, TranslationError) as error:
            errors.append(f"- {error}")
    if errors:
        raise TranslationError(
            f"Japanese chapter validation failed for {len(errors)} of {len(ROUTES)} routes:\n"
            + "\n".join(errors)
        )
    return chapters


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


def hidden_attr(language: str) -> str:
    return " hidden" if language == "ja" else ""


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
    if (EXTERNAL_SOURCES or not absolute.is_relative_to(DOCS)) and not route:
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


def add_heading_ids(
    document: str, anchors: list[str] | None = None, id_prefix: str = ""
) -> tuple[str, list[dict[str, str]]]:
    seen: dict[str, int] = {}
    toc: list[dict[str, str]] = []
    position = 0

    def replace(match: re.Match[str]) -> str:
        nonlocal position
        level, body = match.group(1), match.group(2)
        if anchors is None:
            base = slugify(strip_tags(body))
            seen[base] = seen.get(base, 0) + 1
            anchor = base if seen[base] == 1 else f"{base}-{seen[base]}"
        else:
            anchor = anchors[position]
        position += 1
        dom_id = f"{id_prefix}{anchor}"
        if level in {"2", "3"}:
            toc.append({"id": dom_id, "title": strip_tags(body), "level": level})
        return f'<h{level} id="{dom_id}">{body}</h{level}>'

    return re.sub(r"<h([1-4])>(.*?)</h\1>", replace, document, flags=re.DOTALL), toc


def heading_ids(document: str) -> list[str]:
    return re.findall(r"<h[1-4] id=\"([^\"]+)\">", document)


def prefix_fragment_targets(document: str, anchors: list[str], prefix: str) -> str:
    known = set(anchors)

    def replace(match: re.Match[str]) -> str:
        fragment = unquote(match.group(1))
        if fragment not in known:
            return match.group(0)
        return f'href="#{prefix}{fragment}"'

    return re.sub(r'href="#([^"]+)"', replace, document)


def render_mermaid_blocks(document: str, language: str) -> str:
    """Render Mermaid figures with language-specific, accessible source fallbacks."""
    count = 0
    copy = MERMAID_COPY[language]

    def replace(match: re.Match[str]) -> str:
        nonlocal count
        count += 1
        source = match.group(1)
        headings = re.findall(
            r"<h([1-4])[^>]*>(.*?)</h\1>", document[: match.start()], flags=re.DOTALL
        )
        heading = strip_tags(headings[-1][1]) if headings else f"R4 + UMRS {count}"
        label = html.escape(f"{heading} — {copy['diagram']}", quote=True)
        return f"""<figure class="mermaid-figure" data-mermaid-figure data-mermaid-language="{language}" data-diagram-label="{label}">
  <div class="diagram-toolbar"><strong>{copy["label"]}</strong><span id="{language}-mermaid-help-{count}">{copy["hint"]}</span><button class="diagram-fit" type="button" hidden>{copy["fit"]}</button><button class="diagram-expand" type="button" hidden>{copy["fullscreen"]}</button></div>
  <div class="mermaid-canvas" role="region" aria-label="{label}; {copy["hint"]}" aria-describedby="{language}-mermaid-help-{count}" aria-controls="{language}-mermaid-source-{count}" tabindex="0"><p class="mermaid-loading">{copy["loading"]}</p></div>
  <details class="mermaid-details" id="{language}-mermaid-source-{count}"><summary>{copy["source"]}</summary><pre><code class="language-mermaid mermaid-source">{source}</code></pre></details>
  <pre class="mermaid-print-source" aria-hidden="true"><code class="language-mermaid">{source}</code></pre>
  <noscript><p class="mermaid-noscript">{copy["noscript"]}</p></noscript>
</figure>"""

    return MERMAID_BLOCK.sub(replace, document)


def render_chapter_bodies(
    chapter: Chapter, route_map: dict[Path, str]
) -> tuple[str, list[dict[str, str]], str, list[dict[str, str]]]:
    output = SITE / chapter.url
    english_html, english_toc = add_heading_ids(MD.render(without_h1(chapter.english)))
    anchors = heading_ids(english_html)
    japanese_html, japanese_toc = add_heading_ids(
        MD.render(without_h1(chapter.japanese)), anchors, "ja-"
    )
    japanese_html = prefix_fragment_targets(japanese_html, anchors, "ja-")
    english_html = f"<h1>{html.escape(chapter.title)}</h1>{english_html}"
    japanese_html = f"<h1>{html.escape(chapter.title_ja)}</h1>{japanese_html}"
    english_html = rewrite_targets(english_html, output, chapter.source, route_map)
    japanese_html = rewrite_targets(japanese_html, output, chapter.source, route_map)
    english_html = add_visual_guide(chapter.url, render_mermaid_blocks(english_html, "en"), "en")
    japanese_html = add_visual_guide(chapter.url, render_mermaid_blocks(japanese_html, "ja"), "ja")
    return english_html, english_toc, japanese_html, japanese_toc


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


def language_link(url: str, title: str, language: str, current: bool) -> str:
    label = "Section guide" if title == "__section__" else title
    if label == "Section guide" and language == "ja":
        label = "セクションガイド"
    return (
        f'<a href="{url}"{current_attr(current)} lang="{language}" '
        f'data-manual-lang="{language}"{hidden_attr(language)}>{html.escape(label)}</a>'
    )


def sidebar(root: str, current_url: str, chapters: list[Chapter]) -> str:
    groups = []
    for key in SECTION_ORDER:
        english_title = SECTIONS[key]["title"]
        japanese_title = JAPANESE_SECTIONS[key][0]
        guide_url = rooted(root, f"{key}/index.html")
        links = [
            language_link(guide_url, "__section__", "en", current_url == f"{key}/index.html"),
            language_link(guide_url, "__section__", "ja", current_url == f"{key}/index.html"),
        ]
        for chapter in chapters:
            if chapter.section != key:
                continue
            href = rooted(root, chapter.url)
            current = current_url == chapter.url
            links.append(language_link(href, chapter.title, "en", current))
            links.append(language_link(href, chapter.title_ja, "ja", current))
        if key == "reference":
            href = rooted(root, "functions.html")
            current = current_url == "functions.html"
            links.append(language_link(href, "Function catalogue", "en", current))
            links.append(language_link(href, "機能カタログ", "ja", current))
        current_group = current_url == f"{key}/index.html" or current_url.startswith(f"{key}/")
        groups.append(
            f'<div class="manual-sidebar__group{(" is-current" if current_group else "")}"><strong data-i18n-section="{key}" data-title-en="{html.escape(english_title)}" data-title-ja="{html.escape(japanese_title)}">{html.escape(english_title)}</strong>{"".join(links)}</div>'
        )
    return f'<nav class="manual-sidebar" aria-label="Manual chapters" data-i18n-aria-label="nav.chapters">{"".join(groups)}</nav>'


def page_toc(entries: list[dict[str, str]], language: str) -> str:
    heading = "On this page" if language == "en" else "このページの内容"
    hidden = hidden_attr(language)
    if not entries:
        empty = (
            "Use the chapter headings to navigate."
            if language == "en"
            else "見出しから移動できます。"
        )
        return f'<aside class="page-toc" lang="{language}" data-manual-lang="{language}"{hidden}><strong>{heading}</strong><span>{empty}</span></aside>'
    links = [
        f'<a class="toc-h{item["level"]}" href="#{item["id"]}">{html.escape(item["title"])}</a>'
        for item in entries
    ]
    return f'<aside class="page-toc" lang="{language}" data-manual-lang="{language}"{hidden}><strong>{heading}</strong>{"".join(links)}</aside>'


def breadcrumb(root: str, section: str, title: str, language: str) -> str:
    section_title = (
        SECTIONS[section]["title"] if language == "en" else JAPANESE_SECTIONS[section][0]
    )
    home = "Manual home" if language == "en" else "マニュアルホーム"
    aria = "Breadcrumb" if language == "en" else "パンくずリスト"
    return f'<nav class="breadcrumbs" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)} aria-label="{aria}"><a href="{rooted(root, "index.html")}">{home}</a><span>›</span><a href="{rooted(root, f"{section}/index.html")}">{html.escape(section_title)}</a><span>›</span><span>{html.escape(title)}</span></nav>'


def breadcrumbs(root: str, section: str, title: str, title_ja: str) -> str:
    return breadcrumb(root, section, title, "en") + breadcrumb(root, section, title_ja, "ja")


def source_href(output: Path, source: Path, japanese: bool = False) -> str:
    if EXTERNAL_SOURCES and japanese:
        return f"{REPO_BLOB}/{source.relative_to(REPO).as_posix()}"
    if EXTERNAL_SOURCES or not source.is_relative_to(DOCS):
        if japanese:
            return os.path.relpath(source, output.parent).replace(os.sep, "/")
        return f"{REPO_BLOB}/{source.relative_to(REPO).as_posix()}"
    return os.path.relpath(source, output.parent).replace(os.sep, "/")


def translation_source_links(output: Path, chapter: Chapter) -> str:
    links = []
    for index, source in enumerate(chapter.translation_sources, 1):
        suffix = f" {index}" if len(chapter.translation_sources) > 1 else ""
        href = source_href(output, source, japanese=True)
        relative = source.relative_to(REPO).as_posix()
        links.append(
            f'<a href="{html.escape(href)}">日本語訳ソース{suffix}: {html.escape(relative)}</a>'
        )
    return " · ".join(links)


def source_note(output: Path, chapter: Chapter, language: str) -> str:
    is_japanese = language == "ja"
    notice = chapter.notice or (DEFAULT_NOTICE_JA if is_japanese else DEFAULT_NOTICE)
    if is_japanese and chapter.notice:
        notice = JAPANESE_NOTICES.get(chapter.notice, "")
    if not notice:
        raise TranslationError(f"No Japanese notice mapping for {chapter.url}: {chapter.notice}")
    style = "source-note source-note--dated" if chapter.notice else "source-note"
    source_link = source_href(output, chapter.source)
    if is_japanese:
        original = f'<a href="{source_link}">英語原文: {html.escape(chapter.source_relative)}</a>'
        original += f" · {translation_source_links(output, chapter)}"
        provenance = "日本語訳です。内容に相違がある場合は英語原文を優先します。完全性・原文 SHA・構造はビルド時に検証されますが、独立した人間によるレビューを示すものではありません。"
        warning_name = "注意点"
    else:
        original = (
            f'<a href="{source_link}">Original source: {html.escape(chapter.source_relative)}</a>'
        )
        provenance = ""
        warning_name = "Read with care"
    provenance_html = (
        f'<span class="source-note__translation">{provenance}</span>' if provenance else ""
    )
    return f'<div class="{style}" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)}><span>{original}</span>{provenance_html}<span><strong>{warning_name}</strong>: {html.escape(notice)}</span></div>'


def source_notes(output: Path, chapter: Chapter) -> str:
    return source_note(output, chapter, "en") + source_note(output, chapter, "ja")


def adjacent_title(item: dict[str, str], language: str) -> str:
    return item["title"] if language == "en" else item["titleJa"]


def prev_next_language(root: str, sequence: list[dict[str, str]], index: int, language: str) -> str:
    home = {"url": "index.html", "title": "Manual home", "titleJa": "マニュアルホーム"}
    previous = sequence[index - 1] if index > 0 else home
    following = sequence[index + 1] if index + 1 < len(sequence) else home
    previous_label = "← Previous" if language == "en" else "← 前のページ"
    next_label = "Next →" if language == "en" else "次のページ →"
    aria = "Adjacent manual pages" if language == "en" else "前後のマニュアルページ"
    return f'''<nav class="prev-next" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)} aria-label="{aria}">
      <a href="{rooted(root, previous["url"])}"><span>{previous_label}</span><strong>{html.escape(adjacent_title(previous, language))}</strong></a>
      <a class="next" href="{rooted(root, following["url"])}"><span>{next_label}</span><strong>{html.escape(adjacent_title(following, language))}</strong></a>
    </nav>'''


def prev_next(root: str, sequence: list[dict[str, str]], index: int) -> str:
    return prev_next_language(root, sequence, index, "en") + prev_next_language(
        root, sequence, index, "ja"
    )


def diagram_scripts(root: str, body: str) -> str:
    if "data-mermaid-figure" not in body:
        return ""
    bundle = rooted(root, "vendor/mermaid-11.12.0.min.js")
    renderer = rooted(root, "diagrams.js")
    return f'<script src="{bundle}" defer></script><script src="{renderer}" defer></script>'


def page_shell(
    output: Path,
    title: str,
    title_ja: str,
    section: str,
    body: str,
    toc_html: str,
    current_url: str,
    chapters: list[Chapter],
) -> str:
    root = root_prefix(output)
    section_title = SECTIONS[section]["title"]
    scripts = diagram_scripts(root, body)
    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="{html.escape(title)} · R4 + UMRS documentation manual"><title>{html.escape(title)} · R4 + UMRS Manual</title>
<link rel="stylesheet" href="{rooted(root, "styles.css")}"><link rel="stylesheet" href="{rooted(root, "manual.css")}"><script src="{rooted(root, "i18n.js")}" defer></script>{scripts}<script src="{rooted(root, "manual.js")}" defer></script></head>
<body data-root="{root}" data-title-en="{html.escape(title, quote=True)}" data-title-ja="{html.escape(title_ja, quote=True)}"><a class="skip-link" href="#manual-content">Skip to chapter</a>{header(root, section)}
<div class="manual-layout">{sidebar(root, current_url, chapters)}<main id="manual-content" class="manual-main">{body}</main>{toc_html}</div>
<footer class="manual-footer">R4 · UMRS · <span data-i18n="nav.manual">Documentation manual</span> · <span data-i18n-section="{section}">{html.escape(section_title)}</span></footer></body></html>'''


def navigation_sequence(chapters: list[Chapter]) -> list[dict[str, str]]:
    sequence = [{"url": "index.html", "title": "Manual home", "titleJa": "マニュアルホーム"}]
    for key in SECTION_ORDER:
        sequence.append(
            {
                "url": f"{key}/index.html",
                "title": SECTIONS[key]["title"],
                "titleJa": JAPANESE_SECTIONS[key][0],
            }
        )
        sequence.extend(
            {"url": chapter.url, "title": chapter.title, "titleJa": chapter.title_ja}
            for chapter in chapters
            if chapter.section == key
        )
        if key == "reference":
            sequence.append(
                {"url": "functions.html", "title": "Function catalogue", "titleJa": "機能カタログ"}
            )
    return sequence


def chapter_index(sequence: list[dict[str, str]], url: str) -> int:
    return next(index for index, item in enumerate(sequence) if item["url"] == url)


def build_chapter(
    chapter: Chapter,
    route_map: dict[Path, str],
    sequence: list[dict[str, str]],
    chapters: list[Chapter],
) -> dict[str, object]:
    output = SITE / chapter.url
    english_html, english_toc, japanese_html, japanese_toc = render_chapter_bodies(
        chapter, route_map
    )
    root = root_prefix(output)
    body = breadcrumbs(root, chapter.section, chapter.title, chapter.title_ja)
    body += source_notes(output, chapter)
    body += (
        f'<article class="manual-article" lang="en" data-manual-lang="en">{english_html}</article>'
    )
    body += f'<article class="manual-article" lang="ja" data-manual-lang="ja" hidden>{japanese_html}</article>'
    body += prev_next(root, sequence, chapter_index(sequence, chapter.url))
    toc_html = page_toc(english_toc, "en") + page_toc(japanese_toc, "ja")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        page_shell(
            output,
            chapter.title,
            chapter.title_ja,
            chapter.section,
            body,
            toc_html,
            chapter.url,
            chapters,
        ),
        encoding="utf-8",
    )
    text = plain_text(english_html)
    text_ja = plain_text(japanese_html)
    sources = [source.relative_to(REPO).as_posix() for source in chapter.translation_sources]
    return {
        "title": chapter.title,
        "titleJa": chapter.title_ja,
        "section": SECTIONS[chapter.section]["title"],
        "sectionJa": JAPANESE_SECTIONS[chapter.section][0],
        "url": chapter.url,
        "preview": text[:190],
        "previewJa": text_ja[:190],
        "search": f"{chapter.title} {text[:18000]}".lower(),
        "searchJa": f"{chapter.title_ja} {text_ja[:18000]}".lower(),
        "source": chapter.source_relative,
        "description": chapter.description,
        "descriptionJa": chapter.description_ja,
        "notice": chapter.notice or "",
        "translation": {
            "ja": {
                "sources": sources,
                "englishSourceSha256": chapter.source_sha256,
                "review": "Build-gated for completeness, source freshness and structure; English source wins; not independently human-reviewed.",
            }
        },
    }


def section_card(root: str, chapter: Chapter, language: str) -> str:
    title = chapter.title if language == "en" else chapter.title_ja
    description = chapter.description if language == "en" else chapter.description_ja
    action = "Open chapter →" if language == "en" else "章を開く →"
    return f'<a class="path-card" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)} href="{rooted(root, chapter.url)}"><h2>{html.escape(title)}</h2><p>{html.escape(description)}</p><div class="path-card__links">{action}</div></a>'


def function_section_cards(root: str, language: str) -> str:
    japanese = language == "ja"
    title = "機能カタログ" if japanese else "Function catalogue"
    description = (
        "実装済み・一部実装・計画中・設計検討中の全 112 項目を検索できます。"
        if japanese
        else "Search all 112 implemented, partial, planned and open-design function entries."
    )
    action = "リファレンスを開く →" if japanese else "Open reference →"
    return f'<a class="path-card path-card--r4" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)} href="{rooted(root, "functions.html")}"><h2>{title}</h2><p>{description}</p><div class="path-card__links">{action}</div></a>'


def section_article(key: str, language: str) -> str:
    english = language == "en"
    title = SECTIONS[key]["title"] if english else JAPANESE_SECTIONS[key][0]
    description = SECTIONS[key]["description"] if english else JAPANESE_SECTIONS[key][1]
    return f'<article class="manual-article" lang="{language}" data-manual-lang="{language}"{hidden_attr(language)}><h1>{html.escape(title)}</h1><p class="section-intro">{html.escape(description)}</p></article>'


def build_section_index(
    key: str, sequence: list[dict[str, str]], chapters: list[Chapter]
) -> dict[str, object]:
    section = SECTIONS[key]
    title_ja, description_ja = JAPANESE_SECTIONS[key]
    url = f"{key}/index.html"
    output = SITE / url
    root = root_prefix(output)
    cards = []
    for chapter in chapters:
        if chapter.section == key:
            cards.extend([section_card(root, chapter, "en"), section_card(root, chapter, "ja")])
    if key == "reference":
        cards.extend([function_section_cards(root, "en"), function_section_cards(root, "ja")])
    body = breadcrumbs(root, key, section["title"], title_ja)
    body += section_article(key, "en") + section_article(key, "ja")
    body += f'<div class="path-grid">{"".join(cards)}</div>'
    body += prev_next(root, sequence, chapter_index(sequence, url))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        page_shell(output, section["title"], title_ja, key, body, "", url, chapters),
        encoding="utf-8",
    )
    return {
        "title": section["title"],
        "titleJa": title_ja,
        "section": section["title"],
        "sectionJa": title_ja,
        "url": url,
        "preview": section["description"][:190],
        "previewJa": description_ja[:190],
        "search": f"{section['title']} {section['description']}".lower(),
        "searchJa": f"{title_ja} {description_ja}".lower(),
        "description": section["description"],
        "descriptionJa": description_ja,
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


def manifest_page(page: dict[str, object]) -> dict[str, object]:
    fields = (
        *TRANSLATION_FIELDS,
        "titleJa",
        "sectionJa",
        "descriptionJa",
        "translation",
    )
    return {key: page[key] for key in fields if page.get(key)}


def add_section_keywords(pages: list[dict[str, object]]) -> None:
    for page in pages:
        section = str(page["section"])
        keywords = JAPANESE_SECTION_KEYWORDS.get(section, "")
        if not keywords:
            continue
        page["search"] = f"{page['search']} {keywords}"
        page["searchJa"] = f"{page.get('searchJa', '')} {keywords}".strip()


def search_extras() -> list[dict[str, object]]:
    return [
        {
            "title": "R4 + UMRS Documentation Manual",
            "titleJa": "R4 + UMRS ドキュメンテーションマニュアル",
            "section": "Home",
            "sectionJa": "ホーム",
            "url": "index.html",
            "preview": "Choose a researcher, operator or developer path through the complete manual.",
            "previewJa": "研究者・運用者・開発者それぞれの目的から、完全なマニュアルへの道筋を選べます。",
            "search": "r4 umrs manual getting started researcher operations architecture functions",
            "searchJa": "r4 umrs マニュアル はじめに 研究者 運用 アーキテクチャ 機能",
        },
        {
            "title": "Function catalogue",
            "titleJa": "機能カタログ",
            "section": "Reference",
            "sectionJa": "リファレンス",
            "url": "functions.html",
            "preview": "Search all current and planned R4 and UMRS functions.",
            "previewJa": "R4 と UMRS の現在の機能と計画中の機能をすべて検索できます。",
            "search": "function catalogue implemented partial planned absent contradicts d-01 d-80 r4 umrs scientific catalog",
            "searchJa": "機能カタログ 実装済み 一部実装 計画中 未実装 目標との差異 d-01 d-80 r4 umrs サイエンティフィックカタログ",
        },
    ]


def write_search_index(pages: list[dict[str, object]]) -> None:
    extras = search_extras()
    pages = [*pages, *extras]
    add_section_keywords(pages)
    pages = sorted(pages, key=lambda page: (str(page["section"]), str(page["title"])))
    (SITE / "search-index.json").write_text(
        json.dumps(pages, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    manifest = {
        "schemaVersion": "1.0",
        "generatedBy": "website/build_manual.py",
        "translationPolicy": "English sources are canonical. Japanese translations are build-gated for completeness, source freshness and structure; they are not independently human-reviewed.",
        "pages": [manifest_page(page) for page in pages],
    }
    (SITE / "manual-manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def sync_function_provenance() -> None:
    metadata = json.loads((SITE / "catalogue.json").read_text(encoding="utf-8"))
    tree = metadata["sourceTree"]
    replacement = (
        f'<p class="sources__commit" data-built-on="{metadata["builtOn"]}" '
        f'data-parent="{tree["parent"]}" data-umrs="{tree["umrs"]}" '
        f'data-verified-on="{metadata["verifiedOn"]}">Generated on {metadata["builtOn"]} from parent '
        f"<code>{tree['parent']}</code> · UMRS <code>{tree['umrs']}</code>. "
        f"Status evidence reviewed on {metadata['verifiedOn']}; a later build does not advance that review. "
        "Recheck the D-row and newest ADR rollout before external use.</p>"
    )
    path = SITE / "functions.html"
    updated = re.sub(
        r'<p class="sources__commit".*?</p>',
        replacement,
        path.read_text(encoding="utf-8"),
        count=1,
        flags=re.DOTALL,
    )
    path.write_text(updated, encoding="utf-8")


def main() -> None:
    chapters = load_chapters()
    subprocess.run(["node", str(SITE / "build.js")], cwd=REPO, check=True)
    prune_stale_pages()
    sync_function_provenance()
    route_map = source_route_map()
    sequence = navigation_sequence(chapters)
    pages = [build_section_index(key, sequence, chapters) for key in SECTION_ORDER]
    pages.extend(build_chapter(chapter, route_map, sequence, chapters) for chapter in chapters)
    write_search_index(pages)
    subprocess.run([sys.executable, str(SITE / "validate_manual.py")], cwd=REPO, check=True)
    print(
        f"Built {len(ROUTES)} bilingual Markdown chapters + {len(SECTION_ORDER)} bilingual section guides + home + function catalogue"
    )


if __name__ == "__main__":
    try:
        main()
    except TranslationError as error:
        raise SystemExit(str(error)) from error
