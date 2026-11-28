(() => {
  "use strict";

  const state = { sections: [], query: "", status: "", owner: "" };
  const t = (key, fallback) => window.R4I18N ? window.R4I18N.t(key) : fallback;
  const language = () => window.R4I18N ? window.R4I18N.current() : "en";
  const sectionTitle = (section) => window.R4I18N ? window.R4I18N.section(section.key, section.title) : section.title;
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

  function list(items) {
    const listNode = el("ul", "boundary-list");
    listNode.lang = "en";
    items.forEach((item) => listNode.appendChild(el("li", "", item)));
    return listNode;
  }

  function boundary(label, items, extraClass = "") {
    const card = el("div", `boundary ${extraClass}`.trim());
    card.appendChild(el("h4", "", label));
    card.appendChild(list(items));
    return card;
  }

  function functionCard(fn) {
    const article = el("details", "function-card");
    article.id = fn.id;
    article.dataset.status = fn.status;
    article.dataset.owner = fn.owner;
    article.dataset.search = [fn.id, fn.title, fn.owner, fn.summary, fn.surface, fn.qualifier, ...fn.now, ...fn.next, ...fn.flow].join(" ").toLowerCase();

    const summary = el("summary", "function-card__summary");
    const heading = el("div", "function-card__heading");
    const meta = el("div", "function-card__meta");
    meta.appendChild(el("span", "function-id", fn.id));
    meta.appendChild(el("span", `status status--${fn.status.toLowerCase()}`, t(`status.${fn.status}`, statusLabels[fn.status])));
    meta.appendChild(el("span", "owner", fn.owner));
    heading.appendChild(meta);
    const title = el("h3", "", fn.title);
    title.lang = "en";
    const description = el("p", "function-card__description", fn.summary);
    description.lang = "en";
    heading.append(title, description);
    summary.appendChild(heading);
    summary.appendChild(el("span", "summary-action", t("functions.currentTarget", "Current + target")));
    article.appendChild(summary);

    const body = el("div", "function-card__body");
    const flow = el("ol", "function-flow");
    flow.setAttribute("aria-label", `${fn.title} · ${t("functions.path", "Function path")}`);
    fn.flow.forEach((step, index) => {
      const item = el("li", "");
      item.lang = "en";
      item.appendChild(el("span", "function-flow__number", String(index + 1)));
      item.appendChild(el("span", "", step));
      flow.appendChild(item);
    });
    const sourceNote = el("div", "language-source-note", t("functions.englishNotice", "This function entry is in English."));
    sourceNote.dataset.jaOnly = "";
    sourceNote.dataset.i18n = "functions.englishNotice";
    sourceNote.hidden = language() !== "ja";
    body.appendChild(sourceNote);
    body.appendChild(flow);

    const boundaries = el("div", "function-card__boundaries");
    boundaries.appendChild(boundary(fn.status === "Absent" ? t("functions.currentBaseline", "Current baseline") : t("functions.currentTree", "Current · in the tree"), fn.now));
    boundaries.appendChild(boundary(t("functions.remaining", targetLabels[fn.status]), fn.next, "boundary--target"));
    body.appendChild(boundaries);

    const footer = el("div", "function-card__footer");
    const source = el("div", "function-card__source");
    source.appendChild(el("span", "", t("functions.source", "SURFACE / SOURCE")));
    source.appendChild(el("code", "", fn.surface));
    footer.appendChild(source);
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
    footer.appendChild(copy);
    body.appendChild(footer);
    if (fn.qualifier) {
      const qualifier = el("p", "function-card__qualifier", fn.qualifier);
      qualifier.lang = "en";
      body.appendChild(qualifier);
    }
    article.appendChild(body);
    return article;
  }

  function render() {
    const functionsRoot = document.querySelector("#functions");
    const nav = document.querySelector("#section-nav");
    state.sections.forEach((section) => {
      const navLink = el("a", "", sectionTitle(section));
      navLink.href = `#section-${section.key}`;
      const count = el("span", "", String(section.functions.length));
      navLink.appendChild(count);
      nav.appendChild(navLink);

      const sectionNode = el("section", "function-section");
      sectionNode.id = `section-${section.key}`;
      const header = el("div", "function-section__header");
      const titleWrap = el("div", "");
      titleWrap.appendChild(el("p", "eyebrow eyebrow--light", section.range));
      titleWrap.appendChild(el("h2", "", sectionTitle(section)));
      const subtitle = el("p", "", section.subtitle);
      subtitle.lang = "en";
      titleWrap.appendChild(subtitle);
      header.appendChild(titleWrap);
      header.appendChild(el("span", "section-count", language() === "ja" ? `${section.functions.length} 件` : `${section.functions.length} functions`));
      sectionNode.appendChild(header);
      const cards = el("div", "function-section__cards");
      section.functions.forEach((fn) => cards.appendChild(functionCard(fn)));
      sectionNode.appendChild(cards);
      functionsRoot.appendChild(sectionNode);
    });
  }

  function matches(fn) {
    const statusMatch = !state.status || fn.status === state.status;
    const ownerMatch = !state.owner || fn.owner === state.owner;
    const textMatch = !state.query || [fn.id, fn.title, fn.owner, fn.summary, fn.surface, fn.qualifier, ...fn.now, ...fn.next, ...fn.flow].join(" ").toLowerCase().includes(state.query);
    return statusMatch && ownerMatch && textMatch;
  }

  function applyFilters() {
    let visible = 0;
    state.sections.forEach((section) => {
      let sectionVisible = 0;
      section.functions.forEach((fn) => {
        const node = document.getElementById(fn.id);
        const show = matches(fn);
        node.hidden = !show;
        if (show) {
          visible += 1;
          sectionVisible += 1;
          if (state.query) node.open = true;
        }
      });
      const sectionNode = document.getElementById(`section-${section.key}`);
      sectionNode.hidden = sectionVisible === 0;
      sectionNode.querySelector(".section-count").textContent = language() === "ja" ? `${sectionVisible} / ${section.functions.length} 件` : `${sectionVisible} / ${section.functions.length} functions`;
      const navLink = document.querySelector(`a[href="#section-${section.key}"]`);
      navLink.hidden = sectionVisible === 0;
      navLink.querySelector("span").textContent = String(sectionVisible);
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

  async function start() {
    const response = await fetch("./catalogue.json");
    if (!response.ok) throw new Error(`Catalogue request failed: ${response.status}`);
    const catalogue = await response.json();
    state.sections = catalogue.sections;
    Object.entries(catalogue.counts).forEach(([key, value]) => {
      const node = document.querySelector(`[data-stat="${key}"]`);
      if (node) node.textContent = String(value);
    });
    render();

    const owners = [...new Set(state.sections.flatMap((section) => section.functions.map((fn) => fn.owner)))].sort();
    const ownerFilter = document.querySelector("#owner-filter");
    owners.forEach((owner) => {
      const option = el("option", "", owner);
      option.value = owner;
      ownerFilter.appendChild(option);
    });

    document.querySelector("#search").addEventListener("input", (event) => {
      state.query = event.target.value.trim().toLowerCase();
      applyFilters();
    });
    document.querySelector("#status-filter").addEventListener("change", (event) => {
      state.status = event.target.value;
      applyFilters();
    });
    ownerFilter.addEventListener("change", (event) => {
      state.owner = event.target.value;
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

    applyFilters();
    if (window.location.hash) {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target && target.classList.contains("function-card")) target.open = true;
    }
  }

  document.addEventListener("r4:language", () => {
    if (!state.sections.length) return;
    document.querySelector("#functions").replaceChildren();
    document.querySelector("#section-nav").replaceChildren();
    render();
    applyFilters();
    document.querySelectorAll("[data-ja-only]").forEach((element) => {
      element.hidden = language() !== "ja";
    });
  });

  start().catch((error) => {
    console.error(error);
    document.querySelector("#result-count").textContent = "Could not load the catalogue. Serve this directory over HTTP and try again.";
  });
})();
