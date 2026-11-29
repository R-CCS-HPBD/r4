(() => {
  "use strict";

  const STORAGE_KEY = "r4-manual-language";
  const messages = {
    en: {
      "nav.home": "Manual home",
      "nav.manual": "Documentation manual",
      "nav.menu": "Menu",
      "nav.skip": "Skip to chapter",
      "nav.skipFunctions": "Skip to functions",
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
      "functions.downloadPptx": "Download PowerPoint (English)",
      "functions.openPdf": "Open PDF deck (English)",
      "functions.referenceChapters": "All reference chapters",
      "functions.entries": "function entries",
      "functions.coreRows": "design-tracked D rows",
      "functions.additional": "additional functions + candidates",
      "functions.slides": "slides in the full deck",
      "functions.introTitle": "Current code and target behavior stay separate",
      "functions.introKicker": "HOW TO READ EACH ENTRY",
      "functions.introSearchTitle": "Search the manual’s capability register",
      "functions.introSearchText": "Use function names, commands, concepts or D/F identifiers. This search covers functions only; the top bar searches every manual page.",
      "functions.introCurrentTitle": "Read Current",
      "functions.introCurrentText": "Current describes source-tree evidence. It does not turn branch-only, unreleased or undeployed work into a live-production claim.",
      "functions.introTargetTitle": "Read Remaining / Target",
      "functions.introTargetText": "Target identifies missing execution rails, modalities, lifecycle parity, review, rollout or an explicitly open design decision.",
      "functions.translationNotice": "Japanese records are merged from locale JSON and checked for complete IDs and field shapes at build time. The canonical English records win on conflicts; this gate is not an independent human translation review.",
      "functions.statusImportant": "Code status ≠ deployment status.",
      "functions.statusQualifier": "Branch, release and live-front qualifiers are named where they matter.",
      "functions.loading": "Loading catalogue…",
      "functions.loadFailed": "Could not load both catalogues. Serve this directory over HTTP and try again.",
      "functions.totalsAria": "Catalogue totals",
      "functions.controlsAria": "Function controls",
      "functions.sectionsAria": "Function sections",
      "functions.statusMeanings": "Status meanings",
      "functions.sourcesKicker": "SOURCE AND REPRODUCIBILITY",
      "functions.sourcesTitle": "Regenerate from one function register",
      "functions.sourcesLede": "The function reference and slide deck consume the same canonical records. Japanese locale JSON is merged and validated separately. Both JSON bundles are content hand-offs for the future Next.js frontend.",
      "functions.canonicalStatus": "Canonical status",
      "functions.buildInputs": "Build inputs",
      "functions.targetDesign": "Target design",
      "functions.gapAnalysis": "D-row gap analysis",
      "functions.currentState": "Dated platform snapshot",
      "functions.adrRollout": "Newest ADR rollout records",
      "functions.sharedRecords": "Shared function records",
      "functions.pptxGenerator": "PowerPoint generator",
      "functions.jsonBuilder": "Static JSON builder",
      "functions.jsonBundle": "Canonical English JSON",
      "functions.jsonBundleJa": "Merged Japanese JSON",
      "functions.footerBack": "Back to reference chapters",
      "functions.footerHosting": "Hosting notes",
      "functions.noscript": "JavaScript is required for interactive filtering. Use the structured JSON catalogues or the English PDF deck.",
      "nav.search": "Search the manual…  ( / )",
      "search.noResults": "No manual pages match this search.",
      "search.unavailable": "Search is unavailable. Use the section navigation instead.",
      "search.copy": "Copy",
      "search.copyCode": "Copy code block",
      "search.copied": "Copied",
      "search.fallbackCopy": "Selected · Ctrl/Cmd-C",
      "chapters.all": "All chapters",
      "chapters.current": "Current section only",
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
      "functions.path": "Function path",
      "status.Implemented": "Implemented",
      "status.Partial": "Partial",
      "status.Absent": "Planned · absent",
      "status.Contradicts": "Target conflict",
      "status.Consistent": "Policy aligned",
      "status.ImplementedMeaning": "requirement met in code",
      "status.PartialMeaning": "useful slice; named remainder",
      "status.AbsentMeaning": "no satisfying implementation",
      "status.ContradictsMeaning": "current structure diverges",
      "status.ConsistentMeaning": "policy, not universal availability",
    },
    ja: {
      "nav.home": "マニュアルホーム",
      "nav.manual": "ドキュメンテーションマニュアル",
      "nav.menu": "メニュー",
      "nav.skip": "本文へ移動",
      "nav.skipFunctions": "機能一覧へ移動",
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
      "functions.downloadPptx": "PowerPoint をダウンロード（英語）",
      "functions.openPdf": "PDF スライドを開く（英語）",
      "functions.referenceChapters": "すべての参照章",
      "functions.entries": "機能項目",
      "functions.coreRows": "設計トラッキング D 行",
      "functions.additional": "追加機能・設計候補",
      "functions.slides": "付属スライドの総数",
      "functions.introTitle": "現在の実装と目標を区別して読む",
      "functions.introKicker": "各項目の読み方",
      "functions.introSearchTitle": "マニュアルの機能レジスタを検索",
      "functions.introSearchText": "機能名、コマンド、概念、D／F 識別子で検索できます。この検索は機能だけを対象とし、上部の検索バーはすべてのマニュアルページを対象とします。",
      "functions.introCurrentTitle": "現状を読む",
      "functions.introCurrentText": "『現状』はソースツリー上の根拠を示します。ブランチのみ・未リリース・未デプロイの作業を、本番環境で利用可能であると示すものではありません。",
      "functions.introTargetTitle": "残課題・目標を読む",
      "functions.introTargetText": "『目標』は、不足している実行経路、モダリティ、ライフサイクルの同等性、レビュー、ロールアウト、明示的に未決定の設計事項を示します。",
      "functions.translationNotice": "日本語レコードはロケール JSON から結合し、全 ID とフィールド構造をビルド時に検証しています。内容に相違がある場合は英語の正準レコードを優先します。この検証は独立した人間による翻訳レビューを示すものではありません。",
      "functions.statusImportant": "コード上の状態 ≠ デプロイ状態。",
      "functions.statusQualifier": "ブランチ・リリース・稼働フロントに関わる条件は、必要な箇所に明記しています。",
      "functions.loading": "カタログを読み込み中…",
      "functions.loadFailed": "英日両方のカタログを読み込めませんでした。このディレクトリを HTTP 経由で配信して再試行してください。",
      "functions.totalsAria": "カタログの集計",
      "functions.controlsAria": "機能の絞り込み",
      "functions.sectionsAria": "機能セクション",
      "functions.statusMeanings": "ステータスの意味",
      "functions.sourcesKicker": "ソースと再現性",
      "functions.sourcesTitle": "1 つの機能レジスタから再生成",
      "functions.sourcesLede": "機能リファレンスとスライドは同じ正準レコードを使用します。日本語ロケール JSON は別途検証して結合します。両方の JSON が将来の Next.js フロントエンドへのデータ引き継ぎになります。",
      "functions.canonicalStatus": "正準のステータス",
      "functions.buildInputs": "ビルド入力",
      "functions.targetDesign": "目標設計",
      "functions.gapAnalysis": "D 行ギャップ分析",
      "functions.currentState": "日付付きプラットフォームスナップショット",
      "functions.adrRollout": "最新の ADR ロールアウト記録",
      "functions.sharedRecords": "共有機能レコード",
      "functions.pptxGenerator": "PowerPoint ジェネレーター",
      "functions.jsonBuilder": "静的 JSON ビルダー",
      "functions.jsonBundle": "正準英語 JSON",
      "functions.jsonBundleJa": "結合済み日本語 JSON",
      "functions.footerBack": "参照章へ戻る",
      "functions.footerHosting": "ホスティングメモ",
      "functions.noscript": "対話的な絞り込みには JavaScript が必要です。構造化 JSON カタログまたは英語の PDF スライドをご利用ください。",
      "nav.search": "マニュアルを検索…（ / ）",
      "search.noResults": "検索に一致するページはありません。",
      "search.unavailable": "検索を利用できません。セクションナビゲーションをご利用ください。",
      "search.copy": "コピー",
      "search.copyCode": "コードブロックをコピー",
      "search.copied": "コピーしました",
      "search.fallbackCopy": "選択済み · Ctrl/Cmd-C",
      "chapters.all": "すべての章を表示",
      "chapters.current": "現在のセクションのみ",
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
      "functions.path": "機能の流れ",
      "status.Implemented": "実装済み",
      "status.Partial": "一部実装",
      "status.Absent": "計画中・未実装",
      "status.Contradicts": "目標との差異",
      "status.Consistent": "方針との整合",
      "status.ImplementedMeaning": "コード上で要件を満たす",
      "status.PartialMeaning": "利用可能な部分があり、残課題を明示",
      "status.AbsentMeaning": "要件を満たす実装なし",
      "status.ContradictsMeaning": "現在の構造が目標と異なる",
      "status.ConsistentMeaning": "方針との整合であり、どの環境でも利用可能という意味ではない",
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

  function applyManualLanguages(root) {
    root.querySelectorAll("[data-manual-lang]").forEach((element) => {
      element.hidden = element.dataset.manualLang !== language;
    });
  }

  function updateDocumentTitle() {
    if (document.body.dataset.pageHome === "true") {
      document.title = language === "ja" ? "R4 + UMRS · ドキュメンテーションマニュアル" : "R4 + UMRS · Documentation Manual";
      const skip = document.querySelector(".skip-link");
      if (skip) skip.href = language === "ja" ? "#manual-home-ja" : "#manual-home";
      return;
    }
    const title = language === "ja" ? document.body.dataset.titleJa : document.body.dataset.titleEn;
    if (title) document.title = `${title} · ${language === "ja" ? "R4 + UMRS マニュアル" : "R4 + UMRS Manual"}`;
  }

  function canonicalFragment(raw) {
    const existing = document.getElementById(raw);
    const boundary = existing && existing.closest("[data-manual-lang]");
    const fromJapanese = boundary && boundary.dataset.manualLang === "ja";
    return fromJapanese && raw.startsWith("ja-") ? raw.slice(3) : raw;
  }

  function alignChapterFragment() {
    if (!window.location.hash) return;
    const raw = decodeURIComponent(window.location.hash.slice(1));
    const canonical = canonicalFragment(raw);
    const japaneseId = `ja-${canonical}`;
    const targetId = language === "ja" && document.getElementById(japaneseId) ? japaneseId : canonical;
    const target = document.getElementById(targetId);
    if (target && !target.closest("[hidden]")) target.scrollIntoView();
  }

  function translateNavigation(root) {
    root.querySelectorAll("[data-i18n], [data-i18n-placeholder], [data-i18n-aria-label], [data-i18n-section]").forEach(translateElement);
    root.querySelectorAll(".doc-brand span").forEach((element) => { element.textContent = text("nav.manual"); });
    root.querySelectorAll(".doc-header__nav a").forEach((link) => {
      const path = link.getAttribute("href").replace(/^\.?\.\//, "").replace(/^\//, "");
      const prefix = Object.keys(navByPrefix).find((candidate) => path.includes(candidate));
      if (prefix) link.textContent = text(navByPrefix[prefix]);
    });
    root.querySelectorAll("#site-search").forEach((input) => { input.placeholder = text("nav.search"); });
    root.querySelectorAll("#nav-toggle").forEach((button) => { button.textContent = text("nav.menu"); });
    root.querySelectorAll(".skip-link").forEach((link) => { link.textContent = text(link.getAttribute("href") === "#catalogue" ? "nav.skipFunctions" : "nav.skip"); });
  }

  function apply(root = document) {
    document.documentElement.lang = language;
    document.body.dataset.language = language;
    applyManualLanguages(root);
    translateNavigation(root);
    root.querySelectorAll("#search").forEach((input) => {
      input.placeholder = text("functions.searchPlaceholder");
      const label = document.querySelector('label[for="search"]');
      if (label) label.textContent = text("functions.search");
    });
    root.querySelectorAll("[data-home-lang]").forEach((element) => { element.hidden = element.dataset.homeLang !== language; });
    updateDocumentTitle();
    alignChapterFragment();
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
