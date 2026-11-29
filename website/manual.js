(() => {
  "use strict";
  document.documentElement.classList.add("js");
  const body = document.body;
  const root = body.dataset.root || ".";
  const searchInput = document.querySelector("#site-search");
  const results = document.querySelector("#site-search-results");
  let searchIndex = null;
  let searchRevision = 0;
  const t = (key, fallback) => window.R4I18N ? window.R4I18N.t(key) : fallback;
  const language = () => window.R4I18N ? window.R4I18N.current() : "en";
  const sectionName = (page) => language() === "ja" ? page.sectionJa : page.section;
  const pageTitle = (page) => language() === "ja" ? page.titleJa : page.title;
  const pagePreview = (page) => language() === "ja" ? page.previewJa : page.preview;
  const pageSearchText = (page) => `${page.search || ""} ${page.searchJa || ""}`.toLowerCase();

  function joinRoot(path) {
    return root === "." ? `./${path}` : `${root}/${path}`;
  }

  async function loadIndex() {
    if (searchIndex) return searchIndex;
    const response = await fetch(joinRoot("search-index.json"));
    if (!response.ok) throw new Error(`Manual search index failed: ${response.status}`);
    searchIndex = await response.json();
    return searchIndex;
  }

  function showMatches(matches, query) {
    results.replaceChildren();
    if (!query) return;
    if (!matches.length) {
      const empty = document.createElement("div");
      empty.className = "search-empty";
      empty.dataset.i18n = "search.noResults";
      empty.textContent = t("search.noResults", "No manual pages match this search.");
      results.appendChild(empty);
      return;
    }
    matches.slice(0, 10).forEach((page) => {
      const link = document.createElement("a");
      link.href = joinRoot(page.url);
      const title = document.createElement("strong");
      title.textContent = pageTitle(page);
      title.lang = language();
      const meta = document.createElement("span");
      meta.textContent = `${sectionName(page)} · ${pagePreview(page)}`;
      meta.lang = language();
      link.append(title, meta);
      results.appendChild(link);
    });
  }

  if (searchInput && results) {
    searchInput.addEventListener("input", async () => {
      const revision = ++searchRevision;
      const query = searchInput.value.trim().toLowerCase();
      if (query.length < 2) {
        results.replaceChildren();
        return;
      }
      try {
        const pages = await loadIndex();
        if (revision !== searchRevision || query !== searchInput.value.trim().toLowerCase()) return;
        const terms = query.split(/\s+/);
        const matches = pages.filter((page) => terms.every((term) => pageSearchText(page).includes(term)));
        showMatches(matches, query);
      } catch (error) {
        if (revision !== searchRevision || query !== searchInput.value.trim().toLowerCase()) return;
        console.error(error);
        results.replaceChildren();
        const message = document.createElement("div");
        message.className = "search-empty";
        message.dataset.i18n = "search.unavailable";
        message.textContent = t("search.unavailable", "Search is unavailable. Use the section navigation instead.");
        results.appendChild(message);
      }
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        searchRevision += 1;
        searchInput.value = "";
        results.replaceChildren();
        searchInput.blur();
      }
    });
  }

  const toggle = document.querySelector("#nav-toggle");
  const navigation = document.querySelector("#doc-navigation");
  if (toggle && navigation) {
    toggle.addEventListener("click", () => {
      const open = navigation.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", String(open));
    });
  }

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (event.key === "/" && !editing && searchInput) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  const chapterNavigation = document.querySelector(".manual-sidebar");
  if (chapterNavigation) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mobile-chapters-toggle";
    button.textContent = t("chapters.all", "All chapters");
    chapterNavigation.id = chapterNavigation.id || "manual-chapters";
    button.setAttribute("aria-controls", chapterNavigation.id);
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => {
      const expanded = chapterNavigation.classList.toggle("show-all");
      button.textContent = expanded ? t("chapters.current", "Current section only") : t("chapters.all", "All chapters");
      button.setAttribute("aria-expanded", String(expanded));
    });
    chapterNavigation.parentNode.insertBefore(button, chapterNavigation);
  }

  document.querySelectorAll(".manual-article pre").forEach((pre) => {
    const code = pre.querySelector("code");
    if (!code) return;
    const button = document.createElement("button");
    button.className = "code-copy";
    button.type = "button";
    button.textContent = t("search.copy", "Copy");
    button.dataset.i18nAriaLabel = "search.copyCode";
    button.setAttribute("aria-label", t("search.copyCode", "Copy code block"));
    const feedback = document.createElement("span");
    feedback.className = "visually-hidden code-copy-status";
    feedback.setAttribute("role", "status");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = t("search.copied", "Copied");
        feedback.textContent = t("search.copied", "Copied");
        window.setTimeout(() => { button.textContent = t("search.copy", "Copy"); }, 1600);
      } catch (_error) {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
        button.textContent = t("search.fallbackCopy", "Selected · Ctrl/Cmd-C");
        feedback.textContent = t("search.fallbackCopy", "Selected · Ctrl/Cmd-C");
      }
    });
    pre.append(button, feedback);
  });

  document.addEventListener("r4:language", () => {
    document.querySelectorAll(".code-copy").forEach((button) => {
      button.textContent = t("search.copy", "Copy");
    });
    const chapterButton = document.querySelector(".mobile-chapters-toggle");
    if (chapterButton && chapterNavigation) {
      const expanded = chapterNavigation.classList.contains("show-all");
      chapterButton.textContent = expanded ? t("chapters.current", "Current section only") : t("chapters.all", "All chapters");
    }
    if (searchInput && searchInput.value.trim().length > 1) {
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
})();
