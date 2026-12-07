(() => {
  "use strict";

  const figures = Array.from(document.querySelectorAll("[data-mermaid-figure]"));
  if (!figures.length) return;

  const COPY = {
    en: {
      error: "This diagram could not be rendered. Open Diagram source below to read it.",
      loading: "Rendering the diagram…",
      fit: "Fit width",
      readable: "Readable size",
      fullscreen: "Full screen",
      exitFullscreen: "Exit full screen",
      scroll: "scroll horizontally for more",
    },
    ja: {
      error: "この図を描画できませんでした。下の「図のソース」を開いて確認してください。",
      loading: "図を描画しています…",
      fit: "幅に合わせる",
      readable: "読みやすいサイズ",
      fullscreen: "全画面",
      exitFullscreen: "全画面を終了",
      scroll: "横にスクロールして確認",
    },
  };

  function copyFor(figure) {
    return COPY[figure.dataset.mermaidLanguage || "en"];
  }

  function showFailure(figure, error) {
    const canvas = figure.querySelector(".mermaid-canvas");
    const details = figure.querySelector(".mermaid-details");
    canvas.classList.add("mermaid-canvas--error");
    canvas.textContent = copyFor(figure).error;
    details.open = true;
    figure.dataset.renderState = "error";
    console.error("Manual diagram rendering failed", error);
  }

  function addFitControl(figure) {
    const button = figure.querySelector(".diagram-fit");
    const copy = copyFor(figure);
    button.hidden = false;
    button.setAttribute("aria-label", `${copy.fit}: ${figure.dataset.diagramLabel || "diagram"}`);
    button.addEventListener("click", () => {
      const fit = figure.classList.toggle("mermaid-figure--fit");
      const action = fit ? copy.readable : copy.fit;
      button.textContent = action;
      button.setAttribute("aria-label", `${action}: ${figure.dataset.diagramLabel || "diagram"}`);
    });
  }

  function addFullscreenControl(figure) {
    if (typeof figure.requestFullscreen !== "function") return;
    const button = figure.querySelector(".diagram-expand");
    button.hidden = false;
    button.setAttribute("aria-label", `${copyFor(figure).fullscreen}: ${figure.dataset.diagramLabel || "diagram"}`);
    button.addEventListener("click", async () => {
      try {
        if (document.fullscreenElement === figure) {
          await document.exitFullscreen();
        } else {
          await figure.requestFullscreen();
        }
      } catch (error) {
        console.error("Full-screen diagram view failed", error);
      }
    });
  }

  function remapFragmentReferences(value, idMap) {
    return value.replace(/#([A-Za-z_][\w:.-]*)/g, (reference, identifier) => {
      return idMap.has(identifier) ? `#${idMap.get(identifier)}` : reference;
    });
  }

  function namespaceGraphicIds(graphic, index) {
    const idMap = new Map();
    const idElements = [graphic, ...graphic.querySelectorAll("[id]")];
    idElements.forEach((element) => {
      const original = element.id;
      const replacement = `mermaid-${index}-${original}`;
      idMap.set(original, replacement);
      element.id = replacement;
    });
    graphic.querySelectorAll("style").forEach((element) => {
      element.textContent = remapFragmentReferences(element.textContent, idMap);
    });
    const allElements = [graphic, ...graphic.querySelectorAll("*")];
    allElements.forEach((element) => {
      Array.from(element.attributes).forEach((attribute) => {
        if (attribute.value.includes("#")) {
          attribute.value = remapFragmentReferences(attribute.value, idMap);
        }
        if (attribute.name === "aria-labelledby" || attribute.name === "aria-describedby") {
          attribute.value = attribute.value.split(/\s+/).map((id) => idMap.get(id) || id).join(" ");
        }
      });
    });
  }

  function labelGraphic(figure, canvas, graphic) {
    const authoredTitle = graphic.querySelector(":scope > title")?.textContent.trim();
    const authoredDescription = graphic.querySelector(":scope > desc")?.textContent.trim();
    const label = authoredTitle || figure.dataset.diagramLabel || "Architecture diagram";
    figure.dataset.diagramLabel = label;
    graphic.setAttribute("role", "img");
    graphic.setAttribute("aria-label", label);
    graphic.setAttribute("aria-details", figure.querySelector(".mermaid-details").id);
    if (authoredDescription && !graphic.hasAttribute("aria-describedby")) {
      graphic.setAttribute("aria-description", authoredDescription);
    }
    canvas.setAttribute("aria-label", `${label}; ${copyFor(figure).scroll}`);
  }

  async function renderFigure(figure, index) {
    const canvas = figure.querySelector(".mermaid-canvas");
    const source = figure.querySelector(".mermaid-source").textContent.trim();
    canvas.textContent = copyFor(figure).loading;
    try {
      const { svg, bindFunctions } = await window.mermaid.render(`manual-mermaid-${index}`, source);
      canvas.innerHTML = svg;
      const graphic = canvas.querySelector("svg");
      namespaceGraphicIds(graphic, index);
      labelGraphic(figure, canvas, graphic);
      graphic.removeAttribute("style");
      const naturalWidth = graphic.viewBox.baseVal.width;
      const readableWidth = Math.max(650, Math.ceil(naturalWidth * 0.75));
      graphic.style.setProperty("--diagram-readable-width", `${readableWidth}px`);
      if (bindFunctions) bindFunctions(canvas);
      figure.dataset.renderState = "rendered";
      addFitControl(figure);
      addFullscreenControl(figure);
    } catch (error) {
      document.getElementById(`manual-mermaid-${index}`)?.remove();
      showFailure(figure, error);
    }
  }

  function updateFullscreenControls() {
    figures.forEach((figure) => {
      const button = figure.querySelector(".diagram-expand");
      const active = document.fullscreenElement === figure;
      const copy = copyFor(figure);
      const action = active ? copy.exitFullscreen : copy.fullscreen;
      button.textContent = action;
      button.setAttribute("aria-label", `${action}: ${figure.dataset.diagramLabel || "diagram"}`);
    });
  }

  async function renderAll() {
    if (!window.mermaid) {
      figures.forEach((figure) => showFailure(figure, new Error("Local Mermaid bundle is unavailable")));
      return;
    }
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize"],
      theme: "base",
      fontFamily: "Calibri, Carlito, system-ui, sans-serif",
      fontSize: 16,
      flowchart: { htmlLabels: true, curve: "basis", nodeSpacing: 38, rankSpacing: 52 },
      sequence: { actorMargin: 55, messageMargin: 42, boxMargin: 12 },
      themeVariables: {
        background: "#ffffff",
        primaryColor: "#fff4da",
        primaryBorderColor: "#b97a12",
        primaryTextColor: "#171716",
        secondaryColor: "#e7eff5",
        secondaryBorderColor: "#688fa8",
        secondaryTextColor: "#171716",
        tertiaryColor: "#e7eeeb",
        tertiaryBorderColor: "#7a9b91",
        tertiaryTextColor: "#171716",
        lineColor: "#4a6760",
        textColor: "#171716",
        mainBkg: "#fff4da",
        nodeBorder: "#b97a12",
        clusterBkg: "#f7f9f8",
        clusterBorder: "#7a9b91",
        edgeLabelBackground: "#ffffff",
        actorBkg: "#e7eff5",
        actorBorder: "#688fa8",
        actorTextColor: "#171716",
        signalColor: "#171716",
        signalTextColor: "#171716",
        labelBoxBkgColor: "#fff4da",
        labelBoxBorderColor: "#b97a12",
        labelTextColor: "#171716",
        loopTextColor: "#171716",
        noteBkgColor: "#fff4da",
        noteBorderColor: "#b97a12",
        noteTextColor: "#171716"
      }
    });
    for (const [index, figure] of figures.entries()) {
      await renderFigure(figure, index + 1);
    }
  }

  document.addEventListener("fullscreenchange", updateFullscreenControls);
  renderAll();
})();
