(() => {
  "use strict";

  const state = { catalogues: {}, sections: [], query: "", status: "", owner: "" };
  const t = (key, fallback) => window.R4I18N ? window.R4I18N.t(key) : fallback;
  const language = () => window.R4I18N ? window.R4I18N.current() : "en";
  const statusLabels = {
    Implemented: "Implemented",
    Partial: "Partial",
    Absent: "Planned · absent",
    Contradicts: "Target conflict",
    Consistent: "Policy aligned",
  };
  const targetLabels = {
    Implemented: "Boundary / what comes next",
    Consistent: "Boundary / what comes next",
    Partial: "Remaining / target",
    Absent: "Remaining / target",
    Contradicts: "Remaining / target",
  };

  const el = (tag, className, content) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  };

  function searchText(fn) {
    return [fn.id, fn.title, fn.owner, fn.summary, fn.surface, fn.qualifier, ...fn.now, ...fn.next, ...fn.flow].join(" ").toLowerCase();
  }

  function list(items) {
    const listNode = el("ul", "boundary-list");
    listNode.lang = language();
    items.forEach((item) => listNode.appendChild(el("li", "", item)));
    return listNode;
  }

  function boundary(label, items, extraClass = "") {
    const card = el("div", `boundary ${extraClass}`.trim());
    card.appendChild(el("h4", "", label));
    card.appendChild(list(items));
    return card;
  }

  function flowList(fn) {
    const flow = el("ol", "function-flow");
    flow.lang = language();
    flow.setAttribute("aria-label", `${fn.title} · ${t("functions.path", "Function path")}`);
    fn.flow.forEach((step, index) => {
      const item = el("li", "");
      item.appendChild(el("span", "function-flow__number", String(index + 1)));
      item.appendChild(el("span", "", step));
      flow.appendChild(item);
    });
    return flow;
  }

  function copyLinkButton(fn) {
    const copy = el("button", "copy-link", t("functions.copy", "Copy link"));
    copy.type = "button";
    copy.dataset.target = fn.id;
    copy.addEventListener("click", async () => {
      const url = new URL(window.location.href);
      url.hash = fn.id;
      try {
        await navigator.clipboard.writeText(url.toString());
        copy.textContent = t("functions.copied", "Copied");
      } catch (_error) {
        window.location.hash = fn.id;
        copy.textContent = t("functions.linkInAddress", "Link in address bar");
      }
      window.setTimeout(() => { copy.textContent = t("functions.copy", "Copy link"); }, 1600);
    });
    return copy;
  }

  function functionFooter(fn) {
    const footer = el("div", "function-card__footer");
    const source = el("div", "function-card__source");
    source.appendChild(el("span", "", t("functions.source", "SURFACE / SOURCE")));
    source.appendChild(el("code", "", fn.surface));
    footer.appendChild(source);
    footer.appendChild(copyLinkButton(fn));
    return footer;
  }

  function functionCard(fn) {
    const article = el("details", "function-card");
    article.id = fn.id;
    article.lang = language();
    article.dataset.status = fn.status;
    article.dataset.owner = fn.owner;
    article.dataset.search = searchText(fn);

    const summary = el("summary", "function-card__summary");
    const heading = el("div", "function-card__heading");
    const meta = el("div", "function-card__meta");
    meta.appendChild(el("span", "function-id", fn.id));
    meta.appendChild(el("span", `status status--${fn.status.toLowerCase()}`, t(`status.${fn.status}`, statusLabels[fn.status])));
    meta.appendChild(el("span", "owner", fn.owner));
    heading.appendChild(meta);
    heading.appendChild(el("h3", "", fn.title));
    heading.appendChild(el("p", "function-card__description", fn.summary));
    summary.appendChild(heading);
    summary.appendChild(el("span", "summary-action", t("functions.currentTarget", "Current + target")));
    article.appendChild(summary);

    const body = el("div", "function-card__body");
    body.appendChild(flowList(fn));
    const boundaries = el("div", "function-card__boundaries");
    boundaries.appendChild(boundary(fn.status === "Absent" ? t("functions.currentBaseline", "Current baseline") : t("functions.currentTree", "Current · in the tree"), fn.now));
    boundaries.appendChild(boundary(t("functions.remaining", targetLabels[fn.status]), fn.next, "boundary--target"));
    body.appendChild(boundaries);
    body.appendChild(functionFooter(fn));
    if (fn.qualifier) body.appendChild(el("p", "function-card__qualifier", fn.qualifier));
    article.appendChild(body);
    return article;
  }

  function sectionNavigation(section) {
    const navLink = el("a", "", section.title);
    navLink.href = `#section-${section.key}`;
    navLink.lang = language();
    navLink.appendChild(el("span", "", String(section.functions.length)));
    return navLink;
  }

  function sectionNode(section) {
    const sectionRoot = el("section", "function-section");
    sectionRoot.id = `section-${section.key}`;
    sectionRoot.lang = language();
    const header = el("div", "function-section__header");
    const titleWrap = el("div", "");
    titleWrap.appendChild(el("p", "eyebrow eyebrow--light", section.range));
    titleWrap.appendChild(el("h2", "", section.title));
    titleWrap.appendChild(el("p", "", section.subtitle));
    header.appendChild(titleWrap);
    header.appendChild(el("span", "section-count", language() === "ja" ? `${section.functions.length} 件` : `${section.functions.length} functions`));
    sectionRoot.appendChild(header);
    const cards = el("div", "function-section__cards");
    section.functions.forEach((fn) => cards.appendChild(functionCard(fn)));
    sectionRoot.appendChild(cards);
    return sectionRoot;
  }

  function provenanceText(metadata) {
    if (language() === "ja") {
      return `${metadata.builtOn} に親コミット ${metadata.sourceTree.parent}・UMRS ${metadata.sourceTree.umrs} から生成。ステータス根拠の確認日は ${metadata.verifiedOn} で、後のビルドによって確認日が進むことはありません。外部で利用する前に D 行と最新の ADR ロールアウトを再確認してください。`;
    }
    return `Generated on ${metadata.builtOn} from parent ${metadata.sourceTree.parent} · UMRS ${metadata.sourceTree.umrs}. Status evidence reviewed on ${metadata.verifiedOn}; a later build does not advance that review. Recheck the D-row and newest ADR rollout before external use.`;
  }

  function renderProvenance() {
    const metadata = state.catalogues[language()];
    const node = document.querySelector(".sources__commit");
    if (metadata && node) node.textContent = provenanceText(metadata);
  }

  function render() {
    const functionsRoot = document.querySelector("#functions");
    const nav = document.querySelector("#section-nav");
    functionsRoot.replaceChildren();
    nav.replaceChildren();
    state.sections.forEach((section) => {
      nav.appendChild(sectionNavigation(section));
      functionsRoot.appendChild(sectionNode(section));
    });
    renderProvenance();
  }

  function matches(fn) {
    const statusMatch = !state.status || fn.status === state.status;
    const ownerMatch = !state.owner || fn.owner === state.owner;
    const textMatch = !state.query || searchText(fn).includes(state.query);
    return statusMatch && ownerMatch && textMatch;
  }

  function filterSection(section) {
    let sectionVisible = 0;
    section.functions.forEach((fn) => {
      const node = document.getElementById(fn.id);
      const show = matches(fn);
      node.hidden = !show;
      if (!show) return;
      sectionVisible += 1;
      if (state.query) node.open = true;
    });
    return sectionVisible;
  }

  function updateSectionFilter(section, sectionVisible) {
    const sectionRoot = document.getElementById(`section-${section.key}`);
    sectionRoot.hidden = sectionVisible === 0;
    sectionRoot.querySelector(".section-count").textContent = language() === "ja" ? `${sectionVisible} / ${section.functions.length} 件` : `${sectionVisible} / ${section.functions.length} functions`;
    const navLink = document.querySelector(`a[href="#section-${section.key}"]`);
    navLink.hidden = sectionVisible === 0;
    navLink.querySelector("span").textContent = String(sectionVisible);
  }

  function applyFilters() {
    let visible = 0;
    state.sections.forEach((section) => {
      const sectionVisible = filterSection(section);
      visible += sectionVisible;
      updateSectionFilter(section, sectionVisible);
    });
    const total = state.sections.flatMap((section) => section.functions).length;
    document.querySelector("#result-count").textContent = language() === "ja" ? `${total} 件中 ${visible} 件を表示` : `${visible} of ${total} functions shown`;
  }

  function resetFilters() {
    state.query = "";
    state.status = "";
    state.owner = "";
    document.querySelector("#search").value = "";
    document.querySelector("#status-filter").value = "";
    document.querySelector("#owner-filter").value = "";
    applyFilters();
  }

  async function fetchJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Catalogue request failed (${url}): ${response.status}`);
    return response.json();
  }

  function populateOwners() {
    const owners = [...new Set(state.sections.flatMap((section) => section.functions.map((fn) => fn.owner)))].sort();
    const ownerFilter = document.querySelector("#owner-filter");
    owners.forEach((owner) => {
      const option = el("option", "", owner);
      option.value = owner;
      ownerFilter.appendChild(option);
    });
    ownerFilter.addEventListener("change", (event) => {
      state.owner = event.target.value;
      applyFilters();
    });
  }

  function updateCounts() {
    Object.entries(state.catalogues.en.counts).forEach(([key, value]) => {
      const node = document.querySelector(`[data-stat="${key}"]`);
      if (node) node.textContent = String(value);
    });
  }

  function bindControls() {
    document.querySelector("#search").addEventListener("input", (event) => {
      state.query = event.target.value.trim().toLowerCase();
      applyFilters();
    });
    document.querySelector("#status-filter").addEventListener("change", (event) => {
      state.status = event.target.value;
      applyFilters();
    });
    document.querySelector("#planned-only").addEventListener("click", () => {
      state.status = "Absent";
      document.querySelector("#status-filter").value = "Absent";
      applyFilters();
      document.querySelector("#result-count").focus();
    });
    document.querySelector("#reset-filters").addEventListener("click", resetFilters);
    document.querySelector("#expand-all").addEventListener("click", () => {
      document.querySelectorAll(".function-card:not([hidden])").forEach((node) => { node.open = true; });
    });
    document.querySelector("#collapse-all").addEventListener("click", () => {
      document.querySelectorAll(".function-card").forEach((node) => { node.open = false; });
    });
  }

  function openLinkedCard() {
    if (!window.location.hash) return;
    const target = document.getElementById(window.location.hash.slice(1));
    if (target && target.classList.contains("function-card")) target.open = true;
  }

  async function start() {
    const [canonical, japanese] = await Promise.all([fetchJson("./catalogue.json"), fetchJson("./catalogue.ja.json")]);
    state.catalogues = { en: canonical, ja: japanese };
    state.sections = state.catalogues[language()].sections;
    updateCounts();
    populateOwners();
    render();
    bindControls();
    applyFilters();
    openLinkedCard();
  }

  document.addEventListener("r4:language", () => {
    if (!state.sections.length) return;
    state.sections = state.catalogues[language()].sections;
    render();
    applyFilters();
  });

  start().catch((error) => {
    console.error(error);
    document.querySelector("#result-count").textContent = t("functions.loadFailed", "Could not load the catalogue. Serve this directory over HTTP and try again.");
  });
})();
