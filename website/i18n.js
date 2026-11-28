(() => {
  "use strict";

  const STORAGE_KEY = "r4-manual-language";
  const messages = {
    en: {
      "nav.home": "Manual home",
      "nav.manual": "Documentation manual",
      "nav.menu": "Menu",
      "nav.skip": "Skip to chapter",
      "nav.primary": "Primary manual navigation",
      "nav.chapters": "Manual chapters",
      "nav.breadcrumb": "Breadcrumb",
      "nav.searchAria": "Search the R4 and UMRS manual",
      "nav.start": "Get started",
      "nav.guide": "Researcher guide",
      "nav.research": "Research & knowledge",
      "nav.reference": "CLI · SDK · API",
      "nav.operations": "Operations",
      "nav.functions": "Functions",
      "nav.sectionGuide": "Section guide",
      "functions.catalogue": "Function catalogue",
      "functions.heroKicker": "REFERENCE · IMPLEMENTED + PARTIAL + PLANNED",
      "functions.heroLede": "One capability per entry, with current repository evidence separated from the remaining execution, modality, rollout or design target.",
      "functions.downloadPptx": "Download PowerPoint",
      "functions.openPdf": "Open PDF deck",
      "functions.referenceChapters": "All reference chapters",
      "functions.entries": "function entries",
      "functions.coreRows": "design-tracked D rows",
      "functions.additional": "additional functions + candidates",
      "functions.slides": "slides in the full deck",
      "functions.introTitle": "Current code and target behavior stay separate",
      "functions.introKicker": "HOW TO READ EACH ENTRY",
      "nav.search": "Search the manual…  ( / )",
      "search.noResults": "No manual pages match this search.",
      "search.unavailable": "Search is unavailable. Use the section navigation instead.",
      "search.copy": "Copy",
      "search.copyCode": "Copy code block",
      "search.copied": "Copied",
      "search.fallbackCopy": "Selected · Ctrl/Cmd-C",
      "chapters.all": "All chapters",
      "chapters.current": "Current section only",
      "toc.title": "On this page",
      "toc.empty": "Use the chapter headings to navigate.",
      "source.original": "Original source",
      "source.readCare": "Read with care",
      "source.englishNotice": "Japanese UI is shown, but this chapter’s reviewed body text is currently available only in English.",
      "source.previous": "← Previous",
      "source.next": "Next →",
      "functions.search": "Search functions only",
      "functions.searchPlaceholder": "Try RAG, sandbox, D-32…",
      "functions.status": "Status",
      "functions.owner": "Owner",
      "functions.allStatuses": "All statuses",
      "functions.allOwners": "All owners",
      "functions.plannedOnly": "Show planned only",
      "functions.reset": "Reset",
      "functions.expand": "Expand visible",
      "functions.collapse": "Collapse all",
      "functions.currentTarget": "Current + target",
      "functions.currentBaseline": "Current baseline",
      "functions.currentTree": "Current · in the tree",
      "functions.remaining": "Remaining / target",
      "functions.source": "SURFACE / SOURCE",
      "functions.copy": "Copy link",
      "functions.copied": "Copied",
      "functions.linkInAddress": "Link in address bar",
      "functions.englishNotice": "The function record remains in English so implementation boundaries are not altered by automatic translation.",
      "functions.path": "Function path",
      "status.Implemented": "Implemented",
      "status.Partial": "Partial",
      "status.Absent": "Planned · absent",
      "status.Contradicts": "Target conflict",
      "status.Consistent": "Policy aligned",
    },
    ja: {
      "nav.home": "マニュアルホーム",
      "nav.manual": "ドキュメンテーションマニュアル",
      "nav.menu": "メニュー",
      "nav.skip": "本文へ移動",
      "nav.primary": "マニュアルのメインナビゲーション",
      "nav.chapters": "マニュアルの章",
      "nav.breadcrumb": "パンくずリスト",
      "nav.searchAria": "R4 と UMRS のマニュアルを検索",
      "nav.start": "はじめに",
      "nav.guide": "研究者ガイド",
      "nav.research": "研究・ナレッジ",
      "nav.reference": "CLI・SDK・API",
      "nav.operations": "運用・デプロイ",
      "nav.functions": "機能カタログ",
      "nav.sectionGuide": "セクションガイド",
      "functions.catalogue": "機能カタログ",
      "functions.heroKicker": "リファレンス・実装済み・一部実装・計画中",
      "functions.heroLede": "各機能について、ソースツリー上の現状と、残っている実行・モダリティ・ロールアウト・設計課題を区別して確認できます。",
      "functions.downloadPptx": "PowerPoint をダウンロード",
      "functions.openPdf": "PDF を開く",
      "functions.referenceChapters": "すべての参照章",
      "functions.entries": "機能項目",
      "functions.coreRows": "設計トラッキング D 行",
      "functions.additional": "追加機能・設計候補",
      "functions.slides": "付属スライドの総数",
      "functions.introTitle": "現在の実装と目標を区別して読む",
      "functions.introKicker": "各項目の読み方",
      "nav.search": "マニュアルを検索…（ / ）",
      "search.noResults": "検索に一致するページはありません。",
      "search.unavailable": "検索を利用できません。セクションナビゲーションをご利用ください。",
      "search.copy": "コピー",
      "search.copyCode": "コードブロックをコピー",
      "search.copied": "コピーしました",
      "search.fallbackCopy": "選択済み · Ctrl/Cmd-C",
      "chapters.all": "すべての章を表示",
      "chapters.current": "現在のセクションのみ",
      "toc.title": "このページの内容",
      "toc.empty": "見出しから移動できます。",
      "source.original": "原文",
      "source.readCare": "注意点",
      "source.englishNotice": "ナビゲーションは日本語ですが、この章の本文はレビュー済みの英語原文を表示しています。",
      "source.previous": "← 前のページ",
      "source.next": "次のページ →",
      "functions.search": "機能だけを検索",
      "functions.searchPlaceholder": "RAG、sandbox、D-32 など…",
      "functions.status": "ステータス",
      "functions.owner": "担当領域",
      "functions.allStatuses": "すべてのステータス",
      "functions.allOwners": "すべての担当領域",
      "functions.plannedOnly": "計画項目のみ表示",
      "functions.reset": "リセット",
      "functions.expand": "表示項目を展開",
      "functions.collapse": "すべて折りたたむ",
      "functions.currentTarget": "現状と目標",
      "functions.currentBaseline": "現在の基盤",
      "functions.currentTree": "現状・ソースツリー",
      "functions.remaining": "残課題・目標",
      "functions.source": "参照・ソース",
      "functions.copy": "リンクをコピー",
      "functions.copied": "コピーしました",
      "functions.linkInAddress": "アドレスバーに表示",
      "functions.englishNotice": "実装上の境界を機械翻訳で変えないため、機能の説明本文は英語原文を表示しています。",
      "functions.path": "機能の流れ",
      "status.Implemented": "実装済み",
      "status.Partial": "一部実装",
      "status.Absent": "計画中・未実装",
      "status.Contradicts": "目標との差異",
      "status.Consistent": "方針との整合",
    },
  };
  const sections = {
    start: ["Get started", "はじめに"],
    concepts: ["Concepts & architecture", "概念・アーキテクチャ"],
    guide: ["Researcher guide", "研究者ガイド"],
    research: ["Research & knowledge", "研究・ナレッジ"],
    reference: ["CLI, SDK & API reference", "CLI・SDK・API リファレンス"],
    operations: ["Operations & deployment", "運用・デプロイ"],
    developers: ["Architecture & contributors", "アーキテクチャ・開発者"],
    status: ["Current state & design gaps", "現状と設計ギャップ"],
    functions: ["Additional functions and design candidates", "追加機能と設計候補"],
    foundations: ["Platform foundations", "プラットフォームの基盤"],
    compute: ["Compute, models and data", "計算・モデル・データ"],
    mcp: ["Tools, MCP and Hatch", "ツール・MCP・Hatch"],
    r4: ["R4 researcher experience", "R4 研究者環境"],
    catalog: ["Scientific Catalog", "サイエンティフィックカタログ"],
    extended: ["Extended agent platform", "拡張エージェントプラットフォーム"],
    media: ["Media, intake and review", "メディア・取り込み・レビュー"],
    "feature-packs": ["Additional functions and design candidates", "追加機能と設計候補"],
  };
  const navByPrefix = {
    "start/": "nav.start",
    "guide/": "nav.guide",
    "research/": "nav.research",
    "reference/": "nav.reference",
    "operations/": "nav.operations",
    "functions.html": "nav.functions",
  };
  const requestedLanguage = new URLSearchParams(window.location.search).get("lang");
  let language = requestedLanguage === "ja" ? "ja" : "en";
  if (requestedLanguage !== "ja" && requestedLanguage !== "en") {
    try {
      language = localStorage.getItem(STORAGE_KEY) === "ja" ? "ja" : "en";
    } catch (_error) {
      language = "en";
    }
  }

  function text(key) {
    return messages[language][key] || messages.en[key] || key;
  }

  function section(key, fallback = "") {
    const pair = sections[key];
    if (!pair) {
      const matching = Object.entries(sections).find(([, titles]) => titles[0] === key);
      if (matching && language === "ja") return matching[1][1];
      return fallback || key;
    }
    return language === "ja" ? pair[1] : pair[0];
  }

  function translateElement(element) {
    const key = element.dataset.i18n;
    if (key) element.textContent = text(key);
    const placeholder = element.dataset.i18nPlaceholder;
    if (placeholder) element.placeholder = text(placeholder);
    const ariaLabel = element.dataset.i18nAriaLabel;
    if (ariaLabel) element.setAttribute("aria-label", text(ariaLabel));
    const sectionKey = element.dataset.i18nSection;
    if (sectionKey) element.textContent = section(sectionKey, element.textContent);
  }

  function apply(root = document) {
    document.documentElement.lang = language;
    document.body.dataset.language = language;
    root.querySelectorAll("[data-i18n], [data-i18n-placeholder], [data-i18n-aria-label], [data-i18n-section]").forEach(translateElement);
    root.querySelectorAll(".doc-brand span").forEach((element) => { element.textContent = text("nav.manual"); });
    root.querySelectorAll(".doc-header__nav a").forEach((link) => {
      const path = link.getAttribute("href").replace(/^\.?\.\//, "").replace(/^\//, "");
      const prefix = Object.keys(navByPrefix).find((candidate) => path.includes(candidate));
      if (prefix) link.textContent = text(navByPrefix[prefix]);
    });
    root.querySelectorAll("#site-search").forEach((input) => { input.placeholder = text("nav.search"); });
    root.querySelectorAll("#nav-toggle").forEach((button) => { button.textContent = text("nav.menu"); });
    root.querySelectorAll(".skip-link").forEach((link) => { link.textContent = text("nav.skip"); });
    root.querySelectorAll("#search").forEach((input) => {
      input.placeholder = text("functions.searchPlaceholder");
      const label = document.querySelector('label[for="search"]');
      if (label) label.textContent = text("functions.search");
    });
    root.querySelectorAll("[data-home-lang]").forEach((element) => { element.hidden = element.dataset.homeLang !== language; });
    root.querySelectorAll("[data-ja-only]").forEach((element) => { element.hidden = language !== "ja"; });
    if (document.body.dataset.pageHome === "true") {
      document.title = language === "ja" ? "R4 + UMRS · ドキュメンテーションマニュアル" : "R4 + UMRS · Documentation Manual";
      const skip = document.querySelector(".skip-link");
      if (skip) skip.href = language === "ja" ? "#manual-home-ja" : "#manual-home";
    }
    document.dispatchEvent(new CustomEvent("r4:language", { detail: { language } }));
  }

  function setLanguage(next) {
    language = next === "ja" ? "ja" : "en";
    try {
      localStorage.setItem(STORAGE_KEY, language);
    } catch (_error) {
      // The selection still works for this page when storage is unavailable.
    }
    apply();
  }

  function languageButtons(root = document) {
    root.querySelectorAll("[data-language-choice]").forEach((button) => {
      const selected = button.dataset.languageChoice === language;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  }

  document.addEventListener("r4:language", () => languageButtons());
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("[data-language-choice]").forEach((button) => {
      button.addEventListener("click", () => setLanguage(button.dataset.languageChoice));
    });
    window.R4I18N = { t: text, section, apply, setLanguage, current: () => language, languageButtons };
    apply();
    languageButtons();
  });
})();
