const pptxgen = require("pptxgenjs");
const { BUILD_META } = require("./r4_umrs_function_catalogue_meta.js");
const { applyTheme } = require(process.env.PPTX_APPLY_THEME || "./apply_r4_theme.js");
const { CORE_SECTIONS, EXTRA_SECTION } = require("./r4_umrs_function_catalogue_data.js");

const OUT = process.argv[2] || "website/slides/r4-umrs-function-catalogue.pptx";
const ALL_SECTIONS = [...CORE_SECTIONS, EXTRA_SECTION];
const CORE = CORE_SECTIONS.flatMap((section) => section.functions);
const ALL = [...CORE, ...EXTRA_SECTION.functions];

const THEME = {
  name: "R4 Scientific Function Catalogue",
  headFontFace: "Cambria",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "171716",
    lt1: "F7F9F8",
    dk2: "4A4740",
    lt2: "E7EEEB",
    accent1: "0C7C72",
    accent2: "7BCB9D",
    accent3: "C96C42",
    accent4: "FFBA41",
    accent5: "688FA8",
    accent6: "7A9B91",
    hlink: "0C7C72",
    folHlink: "425653",
  },
};

const { text, box, pill, bullets } = require("./r4_umrs_function_catalogue_primitives.js");

function statusStyle(status, C, commitment = "") {
  if (commitment === "proposal") return { label: "PROPOSED", fill: C.accent5, color: C.text1 };
  if (commitment === "open-question") return { label: "OPEN QUESTION", fill: C.accent5, color: C.text1 };
  if (commitment === "open-suggestion") return { label: "OPEN SUGGESTION", fill: C.accent5, color: C.text1 };
  if (status === "Implemented") return { label: "IMPLEMENTED", fill: C.accent1, color: C.background1 };
  if (status === "Partial") return { label: "PARTIAL", fill: C.accent4, color: C.text1 };
  if (status === "Absent") return { label: "PLANNED · ABSENT", fill: C.accent5, color: C.text1 };
  if (status === "Contradicts") return { label: "TARGET CONFLICT", fill: C.accent3, color: C.text1 };
  return { label: "POLICY ALIGNED", fill: C.accent2, color: C.text1 };
}

function ownerColor(owner, C) {
  if (owner === "R4") return C.accent4;
  if (owner === "UMRS") return C.accent5;
  if (owner === "Scientific Catalog") return C.accent3;
  return C.accent6;
}

function ownerTextColor(owner, C) {
  if (owner === "R4") return C.text1;
  if (owner === "UMRS") return "42657A";
  if (owner === "Scientific Catalog") return "8C4529";
  return "435D54";
}

function onAccentColor(accent, C) {
  return accent === C.accent1 ? C.background1 : C.text1;
}

function flowHeading(fn) {
  if (fn.commitment) return "DECISION SPACE · NOT COMMITTED";
  if (fn.status === "Absent" || fn.status === "Contradicts") return "TARGET PATH · NOT AVAILABLE";
  if (fn.status === "Partial") return "CURRENT SLICE + TARGET PATH";
  if (fn.status === "Consistent") return "POLICY PATH · NO UNIVERSAL EXECUTION CLAIM";
  return "CURRENT FUNCTION PATH";
}

function cardTitle(slide, label, x, y, w, C, color) {
  text(slide, label, {
    x, y, w, h: 0.20, fontSize: 10.3, bold: true,
    color: color || C.text2, charSpacing: 0.8,
  });
}

function infoCard(slide, pptx, C, spec) {
  box(slide, pptx, spec.x, spec.y, spec.w, spec.h, spec.fill || C.background1, spec.line || C.background2, true, spec.objectName);
  cardTitle(slide, spec.label, spec.x + 0.22, spec.y + 0.18, spec.w - 0.44, C, spec.labelColor);
  bullets(slide, spec.items, spec.x + 0.22, spec.y + 0.53, spec.w - 0.44, spec.h - 0.70, C, {
    fontSize: spec.fontSize || 14.2,
  });
}

function flowNode(slide, pptx, C, x, y, w, h, number, label, accent, options = {}) {
  box(slide, pptx, x, y, w, h, options.fill || C.background1, accent, true, `step-${number}-${label}`);
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + 0.16, y: y + 0.16, w: 0.34, h: 0.34,
    fill: { color: accent }, line: { color: accent }, objectName: `step-${number}`,
  });
  text(slide, String(number), {
    x: x + 0.16, y: y + 0.185, w: 0.34, h: 0.23,
    fontSize: 10.5, bold: true, color: onAccentColor(accent, C), align: "center", valign: "mid",
  });
  text(slide, label, {
    x: x + 0.60, y: y + 0.11, w: w - 0.76, h: h - 0.22,
    fontSize: options.fontSize || 14.0, bold: true, color: C.text1,
    valign: "mid", breakLine: false, fit: "shrink",
  });
}

function chevron(slide, pptx, x, y, color, direction = "right") {
  slide.addShape(direction === "down" ? pptx.ShapeType.downArrow : pptx.ShapeType.chevron, {
    x, y, w: direction === "down" ? 0.24 : 0.22, h: direction === "down" ? 0.28 : 0.30,
    fill: { color }, line: { color, transparency: 100 }, objectName: "flow-connector",
  });
}

function verticalFlow(slide, pptx, C, fn, x, y, w, h) {
  const accent = ownerColor(fn.owner, C);
  box(slide, pptx, x, y, w, h, C.background2, C.background2, true, `${fn.id}-process-map`);
  cardTitle(slide, flowHeading(fn), x + 0.24, y + 0.20, w - 0.48, C, ownerTextColor(fn.owner, C));
  const nodeX = x + 0.25;
  const nodeW = w - 0.50;
  const ys = [y + 0.66, y + 1.72, y + 2.78];
  fn.flow.forEach((label, index) => {
    flowNode(slide, pptx, C, nodeX, ys[index], nodeW, 0.70, index + 1, label, accent, { fontSize: 13.6 });
    if (index < 2) chevron(slide, pptx, x + w / 2 - 0.12, ys[index] + 0.76, accent, "down");
  });
}

function horizontalFlow(slide, pptx, C, fn, x, y, w, h) {
  const accent = ownerColor(fn.owner, C);
  box(slide, pptx, x, y, w, h, C.background2, C.background2, true, `${fn.id}-process-map`);
  cardTitle(slide, flowHeading(fn), x + 0.24, y + 0.18, w - 0.48, C, ownerTextColor(fn.owner, C));
  const gap = 0.54;
  const nodeW = (w - 0.50 - 2 * gap) / 3;
  fn.flow.forEach((label, index) => {
    const nodeX = x + 0.25 + index * (nodeW + gap);
    flowNode(slide, pptx, C, nodeX, y + 0.55, nodeW, 0.72, index + 1, label, accent, { fontSize: 13.2 });
    if (index < 2) chevron(slide, pptx, nodeX + nodeW + 0.16, y + 0.76, accent);
  });
}

function radialFlow(slide, pptx, C, fn, x, y, w, h) {
  const accent = ownerColor(fn.owner, C);
  box(slide, pptx, x, y, w, h, C.background2, C.background2, true, `${fn.id}-capability-map`);
  cardTitle(slide, flowHeading(fn), x + 0.22, y + 0.20, w - 0.44, C, ownerTextColor(fn.owner, C));
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + 1.03, y: y + 1.37, w: 2.28, h: 1.30,
    fill: { color: accent }, line: { color: accent }, objectName: `${fn.id}-hub`,
  });
  text(slide, fn.id, {
    x: x + 1.03, y: y + 1.70, w: 2.28, h: 0.34,
    fontSize: 24, bold: true, color: onAccentColor(accent, C), align: "center", valign: "mid",
  });
  text(slide, fn.owner, {
    x: x + 1.03, y: y + 2.08, w: 2.28, h: 0.20,
    fontSize: 10.5, bold: true, color: onAccentColor(accent, C), align: "center",
  });
  const nodes = [
    { x: x + 0.36, y: y + 0.58, w: w - 0.72, n: 1, label: fn.flow[0] },
    { x: x + 0.28, y: y + 3.16, w: 1.82, n: 2, label: fn.flow[1] },
    { x: x + w - 2.10, y: y + 3.16, w: 1.82, n: 3, label: fn.flow[2] },
  ];
  nodes.forEach((node) => {
    box(slide, pptx, node.x, node.y, node.w, 0.68, C.background1, accent, true, `${fn.id}-satellite-${node.n}`);
    text(slide, node.label, {
      x: node.x + 0.10, y: node.y + 0.09, w: node.w - 0.20, h: 0.50,
      fontSize: node.n === 1 ? 12.8 : 11.7, bold: true, color: C.text1,
      align: "center", valign: "mid", fit: "shrink",
    });
  });
  slide.addShape(pptx.ShapeType.line, {
    x: x + w / 2, y: y + 1.26, w: 0, h: 0.13,
    line: { color: accent, width: 1.5, beginArrowType: "none", endArrowType: "triangle" },
  });
  slide.addShape(pptx.ShapeType.line, {
    x: x + 1.17, y: y + 2.73, w: 0.18, h: 0.40,
    line: { color: accent, width: 1.5, beginArrowType: "none", endArrowType: "triangle" },
  });
  slide.addShape(pptx.ShapeType.line, {
    x: x + w - 1.35, y: y + 2.73, w: 0.18, h: 0.40,
    line: { color: accent, width: 1.5, beginArrowType: "none", endArrowType: "triangle" },
  });
}

function functionSurface(slide, C, fn) {
  const kind = fn.surfaceKind || (fn.status === "Absent" ? "target" : "mixed");
  const label = kind === "evidence" ? "IMPLEMENTATION EVIDENCE" : kind === "target" ? "TARGET SURFACE · NOT AVAILABLE" : "SURFACE / SOURCE";
  cardTitle(slide, label, 0.62, 6.35, 2.70, C, ownerTextColor(fn.owner, C));
  text(slide, fn.surface, {
    x: 0.62, y: 6.61, w: 12.08, h: 0.26,
    fontSize: 11.2, color: C.text2, fit: "shrink",
  });
  if (fn.related) {
    cardTitle(slide, "COMPARE WITH", 3.55, 6.35, 1.25, C, C.text2);
    text(slide, fn.related.join(" · "), {
      x: 4.88, y: 6.33, w: 7.82, h: 0.23, fontSize: 11.2, bold: true, color: C.text1,
    });
  }
  if (fn.qualifier) {
    cardTitle(slide, "STATUS NOTE", 0.62, 6.91, 1.25, C, C.text2);
    text(slide, fn.qualifier, {
      x: 1.92, y: 6.87, w: 10.79, h: 0.28,
      fontSize: 11.0, color: C.text1, fit: "shrink",
    });
  }
}

function addFunctionSlide(pptx, section, fn, index, C) {
  const slide = pptx.addSlide({ masterName: "FUNCTION", sectionTitle: section.title });
  slide.background = { color: C.background1 };
  slide.addText(`${fn.id} · ${fn.owner.toUpperCase()} · ${section.title.toUpperCase()}`, { placeholder: "kicker" });
  slide.addText(fn.title, { placeholder: "title" });
  slide.addText(fn.summary, { placeholder: "summary" });
  const style = statusStyle(fn.status, C, fn.commitment);
  pill(slide, pptx, 10.69, 0.18, 2.02, 0.32, style.label, style.fill, style.color, `${fn.id}-${style.label}`);

  const currentLabel = fn.status === "Absent" ? "CURRENT BASELINE" : "CURRENT · IN THE TREE";
  const targetLabel = fn.status === "Implemented" || fn.status === "Consistent" ? "BOUNDARY / WHAT COMES NEXT" : "REMAINING / TARGET";
  const variant = index % 3;
  if (variant === 0) {
    infoCard(slide, pptx, C, {
      x: 0.62, y: 2.15, w: 6.35, h: 2.18, label: currentLabel, items: fn.now,
      objectName: `${fn.id}-current`,
    });
    infoCard(slide, pptx, C, {
      x: 0.62, y: 4.59, w: 6.35, h: 1.66, label: targetLabel, items: fn.next,
      fill: C.background2, labelColor: ownerTextColor(fn.owner, C), objectName: `${fn.id}-target`,
    });
    verticalFlow(slide, pptx, C, fn, 7.25, 2.15, 5.46, 4.10);
  } else if (variant === 1) {
    horizontalFlow(slide, pptx, C, fn, 0.62, 2.15, 12.09, 1.60);
    infoCard(slide, pptx, C, {
      x: 0.62, y: 4.02, w: 7.05, h: 2.23, label: currentLabel, items: fn.now,
      objectName: `${fn.id}-current`,
    });
    infoCard(slide, pptx, C, {
      x: 7.92, y: 4.02, w: 4.79, h: 2.23, label: targetLabel, items: fn.next,
      fill: C.background2, labelColor: ownerTextColor(fn.owner, C), objectName: `${fn.id}-target`,
    });
  } else {
    radialFlow(slide, pptx, C, fn, 0.62, 2.15, 4.35, 4.10);
    infoCard(slide, pptx, C, {
      x: 5.22, y: 2.15, w: 7.49, h: 2.18, label: currentLabel, items: fn.now,
      objectName: `${fn.id}-current`,
    });
    infoCard(slide, pptx, C, {
      x: 5.22, y: 4.59, w: 7.49, h: 1.66, label: targetLabel, items: fn.next,
      fill: C.background2, labelColor: ownerTextColor(fn.owner, C), objectName: `${fn.id}-target`,
    });
  }
  functionSurface(slide, C, fn);
  slide.addNotes(`${fn.id} — ${fn.title}\n\n${fn.summary}\n\nCurrent:\n- ${fn.now.join("\n- ")}\n\nRemaining / target:\n- ${fn.next.join("\n- ")}\n\nStatus: ${fn.status}${fn.qualifier ? ` (${fn.qualifier})` : ""}\nSurface / source: ${fn.surface}\nPrimary status source: docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md (${fn.id.startsWith("D-") ? fn.id : "see named ADR/plan"}).\nStatuses describe repository evidence, not a universal live-deployment claim.`);
}

function addSectionDivider(pptx, section, number, C) {
  pptx.addSection({ title: section.title });
  const slide = pptx.addSlide({ masterName: "SECTION", sectionTitle: section.title });
  slide.background = { color: C.text1 };
  slide.addText(`SECTION ${String(number).padStart(2, "0")} · ${section.range}`, { placeholder: "kicker" });
  slide.addText(section.title, { placeholder: "title" });
  slide.addText(section.subtitle, { placeholder: "summary" });
  pill(slide, pptx, 10.75, 1.06, 1.87, 0.39, `${section.functions.length} FUNCTIONS`, C.accent2, C.text1, `${section.key}-count`);
  const columnCount = section.functions.length > 16 ? 3 : 2;
  const split = Math.ceil(section.functions.length / columnCount);
  const columnWidth = columnCount === 3 ? 4.00 : 6.10;
  const rowStep = columnCount === 3 ? 0.32 : 0.46;
  const columns = Array.from({ length: columnCount }, (_, index) => section.functions.slice(index * split, (index + 1) * split));
  columns.forEach((functions, column) => {
    const x = 0.68 + column * columnWidth;
    functions.forEach((fn, row) => {
      const y = 3.34 + row * rowStep;
      const dot = columnCount === 3 ? 0.15 : 0.18;
      slide.addShape(pptx.ShapeType.ellipse, {
        x, y: y + 0.035, w: dot, h: dot,
        fill: { color: ownerColor(fn.owner, C) }, line: { color: ownerColor(fn.owner, C) },
        objectName: `${fn.id}-index-dot`,
      });
      text(slide, fn.id, { x: x + 0.25, y, w: 0.52, h: 0.22, fontSize: columnCount === 3 ? 8.8 : 10.5, bold: true, color: C.accent2 });
      text(slide, fn.title, { x: x + 0.80, y: y - 0.015, w: columnWidth - 1.02, h: 0.27, fontSize: columnCount === 3 ? 10.3 : 12.3, color: C.background1, fit: "shrink" });
    });
  });
  slide.addNotes(`${section.title}\n${section.subtitle}\n\nThis section introduces ${section.functions.length} functions: ${section.functions.map((fn) => `${fn.id} ${fn.title}`).join("; ")}.`);
}

function addCover(pptx, C) {
  pptx.addSection({ title: "Opening" });
  const slide = pptx.addSlide({ masterName: "COVER", sectionTitle: "Opening" });
  slide.background = { color: C.text1 };
  slide.addText("R4 + UMRS", { placeholder: "eyebrow" });
  slide.addText("Function catalogue", { placeholder: "title" });
  slide.addText("Researcher experience · infrastructure backbone · Scientific Catalog", { placeholder: "subtitle" });
  pill(slide, pptx, 0.72, 3.17, 2.42, 0.40, "80 DESIGN-TRACKED", C.accent2, C.text1, "core-count");
  pill(slide, pptx, 3.30, 3.17, 2.42, 0.40, `${EXTRA_SECTION.functions.length} ADDITIONAL`, C.accent5, C.background1, "extra-count");
  text(slide, "Current, partial and planned functions — one capability per slide", {
    x: 0.72, y: 3.84, w: 6.60, h: 0.64, fontSize: 20, bold: true, color: C.background1,
  });
  text(slide, `Reference deck · status reviewed ${BUILD_META.verifiedLong}\nGenerated from parent ${BUILD_META.sourceTree.parent} · ${BUILD_META.builtOn}\nUMRS ${BUILD_META.sourceTree.umrs}`, {
    x: 0.72, y: 5.40, w: 5.80, h: 0.86, fontSize: 13.0, color: C.background2, breakLine: false,
  });
  const nodes = [
    { x: 8.22, y: 1.05, d: 2.10, label: "R4", sub: "researcher", fill: C.accent4, ink: C.text1 },
    { x: 9.93, y: 3.03, d: 2.35, label: "UMRS", sub: "infrastructure", fill: C.accent5, ink: C.background1 },
    { x: 7.33, y: 4.45, d: 2.50, label: "CATALOG", sub: "knowledge", fill: C.accent3, ink: C.background1 },
  ];
  slide.addShape(pptx.ShapeType.line, { x: 9.35, y: 2.67, w: 1.20, h: 0.86, line: { color: C.accent2, width: 2, dash: "dash" } });
  slide.addShape(pptx.ShapeType.line, { x: 9.02, y: 4.58, w: 1.15, h: 0.24, line: { color: C.accent2, width: 2, dash: "dash" } });
  slide.addShape(pptx.ShapeType.line, { x: 8.03, y: 2.85, w: 0.34, h: 1.72, line: { color: C.accent2, width: 2, dash: "dash" } });
  nodes.forEach((node) => {
    slide.addShape(pptx.ShapeType.ellipse, {
      x: node.x, y: node.y, w: node.d, h: node.d,
      fill: { color: node.fill }, line: { color: C.background2, width: 1.0 },
      objectName: `${node.label}-cover-node`,
    });
    text(slide, node.label, {
      x: node.x, y: node.y + node.d * 0.35, w: node.d, h: 0.42,
      fontSize: node.label === "CATALOG" ? 18 : 25, bold: true, color: node.ink,
      align: "center", valign: "mid",
    });
    text(slide, node.sub, {
      x: node.x, y: node.y + node.d * 0.57, w: node.d, h: 0.30,
      fontSize: 11.2, color: node.ink, align: "center",
    });
  });
  slide.addNotes(`R4 + UMRS function catalogue. This is a comprehensive reference deck, not a short pitch. It covers all 80 design-tracked gap rows and ${EXTRA_SECTION.functions.length} additional implementation and design-candidate entries. Every function separates current evidence from remaining target work. Status is source-tree evidence and does not assert that every deployment has converged.`);
}

function addArchitecture(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · SYSTEM MAP", { placeholder: "kicker" });
  slide.addText("R4 + UMRS operate; the Catalog learns", { placeholder: "title" });
  slide.addText("One researcher surface, one infrastructure authority and one portable knowledge asset—not a three-service protocol chain.", { placeholder: "summary" });
  const cards = [
    { x: 0.68, title: "R4", sub: "Researcher-facing", body: "Console · CLI · SDK\nAgent harness · skills · teams\nSessions · projects · loop client", color: C.accent4, textColor: C.text1 },
    { x: 8.86, title: "UMRS", sub: "Infrastructure authority", body: "Identity · transport · durable jobs\nScheduling · models · sandboxes\nStorage · knowledge · registries", color: C.accent5 },
  ];
  cards.forEach((card) => {
    box(slide, pptx, card.x, 2.15, 3.78, 1.86, C.background1, card.color, true, `${card.title}-architecture-card`);
    text(slide, card.title, { x: card.x + 0.22, y: 2.37, w: 3.34, h: 0.36, fontSize: 23, bold: true, color: card.textColor || card.color });
    text(slide, card.sub, { x: card.x + 0.22, y: 2.79, w: 3.34, h: 0.22, fontSize: 11.3, bold: true, color: C.text2 });
    text(slide, card.body, { x: card.x + 0.22, y: 3.12, w: 3.34, h: 0.68, fontSize: 13.0, color: C.text1, breakLine: false });
  });
  slide.addShape(pptx.ShapeType.line, {
    x: 4.62, y: 2.83, w: 4.08, h: 0,
    line: { color: C.accent1, width: 2, beginArrowType: "triangle", endArrowType: "triangle" },
  });
  text(slide, "HTTPS + JWT control   ·   ZeroMQ + CurveZMQ/ZAP data", {
    x: 4.52, y: 3.05, w: 4.28, h: 0.54, fontSize: 11.7, bold: true, color: C.text1, align: "center", fit: "shrink",
  });
  const lower = [
    { x: 0.68, title: "Custom MCP", body: "Lab instruments, codes and HPC tools become governed agent calls.", color: C.accent4 },
    { x: 4.77, title: "Scientific Catalog", body: "Portable, versioned knowledge asset\nSource · vectors · graph · skills · MCP refs", color: C.accent3 },
    { x: 8.86, title: "Durable planes", body: "S3 objects · Postgres metadata\npgvector embeddings · audit / lineage", color: C.accent6 },
  ];
  lower.forEach((card) => {
    box(slide, pptx, card.x, 4.55, 3.78, 1.36, C.background2, card.color, true, `${card.title}-architecture-support`);
    slide.addShape(pptx.ShapeType.ellipse, { x: card.x + 0.20, y: 4.79, w: 0.32, h: 0.32, fill: { color: card.color }, line: { color: card.color } });
    text(slide, card.title, { x: card.x + 0.65, y: 4.76, w: 2.90, h: 0.28, fontSize: 16, bold: true, color: C.text1 });
    text(slide, card.body, { x: card.x + 0.22, y: 5.20, w: 3.34, h: 0.51, fontSize: 12.4, color: C.text1, breakLine: false, fit: "shrink" });
  });
  text(slide, "CATALOG  ingest / retrieve   ·   propose → review → establish   ·   export / import", {
    x: 0.68, y: 6.38, w: 11.96, h: 0.30, fontSize: 12.2, bold: true, color: C.text1, align: "center",
  });
  slide.addNotes("System map from docs/R4-UMRS-DESIGN.md and docs/R4-UMRS-PLATFORM-OVERVIEW.md. R4 and UMRS are the operational pair. R4 deliberately has no scheduler, bucket or database authority. The Scientific Catalog is a portable knowledge object used by both—not an intermediate runtime service and not the operational data-asset index.");
}

function addStatusGuide(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · READING GUIDE", { placeholder: "kicker" });
  slide.addText("How to read the status badges", { placeholder: "title" });
  slide.addText("Each function slide keeps current repository evidence separate from target paths. Proposals and open questions carry their own non-commitment labels.", { placeholder: "summary" });
  const items = [
    { status: "Implemented", title: "Implemented", body: "The design requirement is met by code in the tree; tests and deployment can still vary." },
    { status: "Partial", title: "Partial", body: "A useful slice exists. The slide names the missing modality, venue, rollout or execution rail." },
    { status: "Absent", title: "Planned · absent", body: "No implementation satisfies the target yet. A baseline or adjacent mechanism may still exist." },
    { status: "Contradicts", title: "Target conflict", body: "Current structure differs from the target; an ADR-backed direction and/or its migration remains." },
    { status: "Consistent", title: "Policy aligned", body: "The implementation matches a policy rather than marking a feature as universally available." },
  ];
  items.forEach((item, index) => {
    const x = 0.62 + index * 2.45;
    const style = statusStyle(item.status, C);
    box(slide, pptx, x, 2.23, 2.22, 2.78, C.background1, style.fill, true, `${item.status}-legend`);
    slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.78, y: 2.49, w: 0.66, h: 0.66, fill: { color: style.fill }, line: { color: style.fill } });
    text(slide, String(index + 1), { x: x + 0.78, y: 2.66, w: 0.66, h: 0.23, fontSize: 13, bold: true, color: style.color, align: "center" });
    text(slide, item.title, { x: x + 0.15, y: 3.36, w: 1.92, h: 0.42, fontSize: 15.0, bold: true, color: C.text1, align: "center", fit: "shrink" });
    text(slide, item.body, { x: x + 0.18, y: 3.92, w: 1.86, h: 0.88, fontSize: 12.2, color: C.text2, align: "left", fit: "shrink" });
  });
  box(slide, pptx, 0.62, 5.38, 12.02, 1.13, C.background2, C.background2, true, "status-caveat");
  text(slide, "CODE STATUS ≠ DEPLOYMENT STATUS", { x: 0.88, y: 5.62, w: 3.75, h: 0.24, fontSize: 12.2, bold: true, color: C.accent3 });
  text(slide, "“In the tree” means repository evidence. Branch, release and live-front qualifiers are called out where they matter; check STATE.md and the newest ADR rollout before an operational demo.", {
    x: 4.26, y: 5.56, w: 8.06, h: 0.54, fontSize: 13.3, color: C.text1,
  });
  slide.addNotes("Status definitions follow docs/README.md §3 and the gap-analysis legend. This deck deliberately uses Planned · absent in the badge to make unimplemented functions obvious. Target conflict corresponds to the canonical Contradicts status. Policy aligned corresponds to Consistent.");
}

function addCoverage(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · COVERAGE", { placeholder: "kicker" });
  slide.addText("The complete design checklist — plus recent feature packs", { placeholder: "title" });
  slide.addText(`The core catalogue accounts for every D-row from D-01 through D-80. ${EXTRA_SECTION.functions.length} additional entries cover daily surfaces, backend functions, accepted ADR work and explicitly open design questions.`, { placeholder: "summary" });
  const order = ["Implemented", "Partial", "Absent", "Contradicts", "Consistent"];
  const counts = Object.fromEntries(order.map((status) => [status, CORE.filter((fn) => fn.status === status).length]));
  order.forEach((status, index) => {
    const style = statusStyle(status, C);
    const x = 0.62 + index * 2.45;
    box(slide, pptx, x, 2.18, 2.22, 1.32, C.background2, style.fill, true, `${status}-summary-count`);
    text(slide, String(counts[status]), { x: x + 0.14, y: 2.35, w: 1.94, h: 0.55, fontSize: 34, bold: true, color: C.text1, align: "center" });
    text(slide, style.label, { x: x + 0.12, y: 3.04, w: 1.98, h: 0.18, fontSize: 9.6, bold: true, color: C.text2, align: "center", fit: "shrink" });
  });
  const barX = 0.62;
  const barW = 12.02;
  let offset = 0;
  order.forEach((status) => {
    const width = barW * counts[status] / CORE.length;
    const style = statusStyle(status, C);
    slide.addShape(pptx.ShapeType.rect, {
      x: barX + offset, y: 3.82, w: width, h: 0.26,
      fill: { color: style.fill }, line: { color: style.fill }, objectName: `${status}-coverage-segment`,
    });
    offset += width;
  });
  text(slide, "NINE FUNCTION FAMILIES · INDEX GUIDES SPLIT FOR READABILITY", { x: 0.62, y: 4.45, w: 5.20, h: 0.20, fontSize: 10.5, bold: true, color: C.text2, charSpacing: 0.7 });
  ALL_SECTIONS.forEach((section, index) => {
    const column = index % 3;
    const row = Math.floor(index / 3);
    const x = 0.62 + column * 4.10;
    const y = 4.85 + row * 0.67;
    slide.addShape(pptx.ShapeType.ellipse, { x, y: y + 0.04, w: 0.22, h: 0.22, fill: { color: C.accent6 }, line: { color: C.accent6 } });
    text(slide, section.title, { x: x + 0.34, y, w: 3.50, h: 0.24, fontSize: 13.1, bold: true, color: C.text1, fit: "shrink" });
    text(slide, section.range, { x: x + 0.34, y: y + 0.28, w: 3.50, h: 0.18, fontSize: 10.3, color: C.text2 });
  });
  slide.addNotes(`Core gap-row count: ${counts.Implemented} Implemented, ${counts.Partial} Partial, ${counts.Absent} Absent, ${counts.Contradicts} Contradicts, ${counts.Consistent} Consistent; total ${CORE.length}. Additional feature-pack slides: ${EXTRA_SECTION.functions.length}. Total function slides: ${ALL.length}.`);
}

function addFirstRun(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · FIRST USE", { placeholder: "kicker" });
  slide.addText("First run: project knowledge to a cited answer", { placeholder: "title" });
  slide.addText("A current, linear path—no local project init, no invented standalone research command and no accidental reuse of a token's old project.", { placeholder: "summary" });
  box(slide, pptx, 0.62, 2.14, 7.22, 4.22, C.text1, C.text1, true, "first-run-commands");
  cardTitle(slide, "SIX COMMAND LINES · RUN FROM YOUR WORKSTATION", 0.90, 2.40, 6.65, C, C.accent2);
  text(slide, "r4 auth status && r4 health && r4 model list\nr4 project create mylab\nr4 project register mylab && r4 project switch mylab\nr4 project import ./papers\nr4 rag docs list --project mylab\nr4 rag query \"What are the key findings?\" --project mylab", {
    x: 0.90, y: 2.92, w: 6.65, h: 2.42, fontFace: "Courier New", fontSize: 13.0,
    color: C.background1, breakLine: false, fit: "shrink", valign: "mid",
  });
  text(slide, "F-13 setup + health  →  D-31 durable project  →  D-38 import  →  F-15 cited retrieval", {
    x: 0.90, y: 5.74, w: 6.65, h: 0.30, fontSize: 12.0, bold: true, color: C.accent2, fit: "shrink",
  });
  infoCard(slide, pptx, C, {
    x: 8.10, y: 2.14, w: 4.61, h: 1.36, label: "PREREQUISITES",
    items: ["Install r4 and have an administrator-issued token or working OIDC setup.", "Have a ./papers directory with material you may upload."], fontSize: 11.4,
  });
  infoCard(slide, pptx, C, {
    x: 8.10, y: 3.72, w: 4.61, h: 1.30, label: "OBSERVABLE OUTCOME",
    items: ["mylab is selected, its documents are listed, and the answer cites project evidence."], fontSize: 11.6,
  });
  infoCard(slide, pptx, C, {
    x: 8.10, y: 5.24, w: 4.61, h: 1.12, label: "CONTINUE · D-25 / D-26",
    items: ["Run r4 tui install once, then r4 console."], fontSize: 11.8, fill: C.background2,
  });
  slide.addNotes("First-use journey verified against current CLI registration. project create is local; register creates the durable UMRS project; switch makes later commands target it explicitly. project import runs ingest, understand, embed and verify, so project init must not follow. The rag query is the evidence-producing checkpoint. Continue into Console v3 only after the cited answer works. Authentication can instead use a complete provider/client OIDC setup or an administrator-issued JWT on SSH hosts.");
}

function addComparisons(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · CHOOSE BY TASK", { placeholder: "kicker" });
  slide.addText("Near-neighbor functions are not interchangeable", { placeholder: "title" });
  slide.addText("Use the comparison rows below before opening detailed slides. Every detailed slide also names related IDs where confusion is common.", { placeholder: "summary" });
  const cards = [
    { x: 0.68, y: 2.16, label: "KNOWLEDGE + LINEAGE", items: ["D-39 Scientific Catalog = portable, versioned knowledge bundle.", "F-01 data assets = operational object index + lineage.", "F-21 scientific memory = research derivation history.", "F-26 = legacy per-bucket KNN, not the default retrieval journey."] },
    { x: 6.82, y: 2.16, label: "WORKFLOW IDENTITY + TIMING", items: ["D-08 = workflow DAG semantics and execution.", "F-09 = immutable version/digest identity of a definition.", "F-18 = local schedule records only; no executing worker.", "F-31 = proposed MCP template contract, not current execution."] },
    { x: 0.68, y: 4.43, label: "MODELS + EXECUTION", items: ["D-10 = sandboxed model serving; D-11 = inference APIs.", "D-63 = select a registered backend; D-67 = ready svc-* roles.", "F-22 = registry/staging/certification; F-23 = target conversion.", "F-28 = sealed source + lease inference; F-30 = open admission policy."] },
    { x: 6.82, y: 4.43, label: "AGENT ORCHESTRATION", items: ["D-29 = one research-team engine seam.", "F-11 = declarative plan data on that seam, not a second engine.", "D-32 = server research loop; D-45 = publication helpers only.", "D-52 = replay/trace evidence, not permission or execution."] },
  ];
  cards.forEach((card) => infoCard(slide, pptx, C, { ...card, w: 5.84, h: 1.98, fontSize: 12.0 }));
  slide.addNotes("Comparison guide for common near-neighbor choices. A Scientific Catalog is portable domain knowledge, while data assets are the operational object index and scientific memory records the research derivation. Legacy per-bucket KNN is not the default K3/pgvector path. Workflow semantics, immutable identity and local schedule records are separate concerns. The detailed records link related IDs for navigation.");
}

function addJourneys(pptx, C) {
  const slide = pptx.addSlide({ masterName: "CONTENT", sectionTitle: "Opening" });
  slide.background = { color: C.background1 };
  slide.addText("OPENING · USING THE REFERENCE APPENDIX", { placeholder: "kicker" });
  slide.addText("Four routes through the same platform", { placeholder: "title" });
  slide.addText("The function list is broad by design; these paths connect the individual slides into practical stories for different audiences.", { placeholder: "summary" });
  const journeys = [
    { n: "01", title: "Ask, build and remember", body: "Console + agent + skills + context + local memory", refs: "D-25–D-31 · F-08 / F-10", color: C.accent4 },
    { n: "02", title: "Run and share compute", body: "Author + pin → durable run → sandbox → storage → identity + access", refs: "D-08/F-09 → D-07 → D-12/D-13 → D-16–D-18 → D-52/D-59", color: C.accent5 },
    { n: "03", title: "Learn under supervision", body: "Ingest + loop + proposals + budgets + provenance", refs: "D-38 → D-32 → D-35/D-36 → D-43/D-52", color: C.accent3 },
    { n: "04", title: "Target journey: video intake to review", body: "Intake + hashes + consent → lineage + signing → review gate → media access", refs: "D-75/D-76/D-78 → D-72/D-73 → D-80 → D-71/D-79", color: C.accent3 },
  ];
  journeys.forEach((journey, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = 0.62 + column * 6.18;
    const y = 2.18 + row * 2.15;
    box(slide, pptx, x, y, 5.90, 1.86, C.background2, C.background2, true, `journey-${journey.n}`);
    slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.23, y: y + 0.26, w: 0.60, h: 0.60, fill: { color: journey.color }, line: { color: journey.color } });
    text(slide, journey.n, { x: x + 0.23, y: y + 0.42, w: 0.60, h: 0.21, fontSize: 11.5, bold: true, color: onAccentColor(journey.color, C), align: "center" });
    text(slide, journey.title, { x: x + 1.02, y: y + 0.24, w: 4.56, h: 0.36, fontSize: 20, bold: true, color: C.text1, fit: "shrink" });
    text(slide, journey.body, { x: x + 1.02, y: y + 0.78, w: 4.54, h: 0.45, fontSize: 13.8, color: C.text1 });
    text(slide, journey.refs, { x: x + 1.02, y: y + 1.40, w: 4.54, h: 0.20, fontSize: 11.2, bold: true, color: C.text1, fit: "shrink" });
  });
  text(slide, "Start with the architecture and status guide, then jump by section—this catalogue is built for navigation, not a single uninterrupted talk.", {
    x: 0.62, y: 6.60, w: 12.00, h: 0.28, fontSize: 13.0, italic: true, color: C.text2, align: "center",
  });
  slide.addNotes("Suggested reference-appendix paths. Researchers first take the preceding F-13 first-run slide, then D-25. Operators follow D-08/F-09 into D-07, sandboxes, storage and access. Knowledge leads follow D-38 and the supervised loop. The media route is explicitly a target journey: its mixed implemented, partial, absent and conflicting records must not be presented as a current quickstart.");
}

function addSources(pptx, C) {
  pptx.addSection({ title: "Closing" });
  const slide = pptx.addSlide({ masterName: "SOURCES", sectionTitle: "Closing" });
  slide.background = { color: C.text1 };
  slide.addText("SOURCES · REPRODUCIBILITY", { placeholder: "kicker" });
  slide.addText("A deck designed to be regenerated", { placeholder: "title" });
  slide.addText("The content file mirrors the canonical capability register; the generator supplies layouts, status badges and speaker notes.", { placeholder: "summary" });
  const sources = [
    ["Target design", "docs/R4-UMRS-DESIGN.md"],
    ["Status by D-row", "docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md"],
    ["Current platform map", "docs/R4-UMRS-PLATFORM-OVERVIEW.md"],
    ["Rollout + live qualifiers", "STATE.md · docs/adr/README.md"],
    ["Recent additional functions", "ADR-089…116 · open design questions · Globus plan 2026-11-17"],
  ];
  sources.forEach(([label, value], index) => {
    const y = 2.12 + index * 0.58;
    slide.addShape(pptx.ShapeType.ellipse, { x: 0.70, y: y + 0.04, w: 0.20, h: 0.20, fill: { color: C.accent2 }, line: { color: C.accent2 } });
    text(slide, label, { x: 1.04, y, w: 2.46, h: 0.26, fontSize: 13.2, bold: true, color: C.accent2 });
    text(slide, value, { x: 3.38, y, w: 5.60, h: 0.28, fontSize: 13.1, color: C.background1, fit: "shrink" });
  });
  box(slide, pptx, 9.28, 2.12, 3.38, 3.43, C.dk2 || C.text2, C.text2, true, "regeneration-card");
  cardTitle(slide, "SOURCE FILES", 9.55, 2.39, 2.82, C, C.accent2);
  text(slide, "website/slides/\n  r4_umrs_function_catalogue_data.js\n  r4_umrs_function_catalogue_primitives.js\n  build_r4_umrs_function_catalogue.js", {
    x: 9.55, y: 2.88, w: 2.82, h: 1.15, fontSize: 10.5, color: C.background1, breakLine: false, fit: "shrink",
  });
  cardTitle(slide, "REBUILD", 9.55, 4.27, 2.82, C, C.accent2);
  text(slide, "node website/slides/\nbuild_r4_umrs_function_catalogue.js", {
    x: 9.55, y: 4.65, w: 2.82, h: 0.58, fontSize: 12.0, color: C.background1, breakLine: false,
  });
  text(slide, `Status evidence reviewed on ${BUILD_META.verifiedOn}. Generated from parent ${BUILD_META.sourceTree.parent} / UMRS ${BUILD_META.sourceTree.umrs} on ${BUILD_META.builtOn}. A later build does not imply a fresh status review.`, {
    x: 0.70, y: 5.68, w: 8.10, h: 0.70, fontSize: 12.3, color: C.background2, fit: "shrink",
  });
  text(slide, "R4 · UMRS · Scientific Knowledge on Institutional Infrastructure", {
    x: 0.70, y: 6.57, w: 11.96, h: 0.30, fontSize: 14.0, bold: true, color: C.accent2,
  });
  slide.addNotes("Canonical source precedence follows docs/README.md: code and validators, newest dated ADR rollout, gap analysis, overview, then plans. The deck generator and its structured content file are committed beside the PPTX for future updates.");
}

async function build() {
  const pptx = new pptxgen();
  pptx.defineLayout({ name: "R4_WIDE", width: 13.333, height: 7.5 });
  pptx.layout = "R4_WIDE";
  pptx.author = "R4 / UMRS";
  pptx.company = "RIKEN R-CCS";
  pptx.subject = "Complete R4 and UMRS function catalogue, including planned capabilities";
  pptx.title = "R4 + UMRS Function Catalogue";
  pptx.lang = "en-US";
  pptx.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace, lang: "en-US" };
  const C = pptx.SchemeColor;

  const footer = {
    text: `R4 + UMRS · Function catalogue · status review ${BUILD_META.verifiedOn} · source-tree evidence`,
    options: { x: 0.62, y: 7.23, w: 10.85, h: 0.14, fontSize: 9.2, color: C.text2, margin: 0 },
  };
  const darkFooter = {
    text: `R4 + UMRS · Function catalogue · status review ${BUILD_META.verifiedOn}`,
    options: { x: 0.62, y: 7.23, w: 10.85, h: 0.14, fontSize: 9.2, color: C.background2, margin: 0 },
  };

  pptx.defineSlideMaster({
    title: "COVER", background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "eyebrow", type: "body", x: 0.72, y: 0.68, w: 5.50, h: 0.32, fontSize: 16, bold: true, color: C.accent2, charSpacing: 1.3, margin: 0 }, text: "R4 + UMRS" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.72, y: 1.20, w: 6.65, h: 0.82, fontSize: 46, bold: true, color: C.background1, margin: 0 }, text: "Function catalogue" } },
      { placeholder: { options: { name: "subtitle", type: "body", x: 0.72, y: 2.22, w: 6.80, h: 0.55, fontSize: 16.5, color: C.background2, margin: 0 }, text: "Researcher · infrastructure · knowledge" } },
      { text: darkFooter },
    ],
    slideNumber: { x: 12.12, y: 7.20, w: 0.50, h: 0.17, fontSize: 9.5, color: C.background2 },
  });
  pptx.defineSlideMaster({
    title: "CONTENT", background: { color: C.background1 },
    objects: [
      { placeholder: { options: { name: "kicker", type: "body", x: 0.62, y: 0.22, w: 9.70, h: 0.20, fontSize: 10.3, bold: true, color: C.accent1, charSpacing: 0.65, margin: 0 }, text: "SECTION" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.62, y: 0.53, w: 12.08, h: 0.60, fontSize: 36, bold: true, color: C.text1, margin: 0, fit: "shrink" }, text: "Title" } },
      { placeholder: { options: { name: "summary", type: "body", x: 0.62, y: 1.31, w: 12.08, h: 0.60, fontSize: 17.2, color: C.text2, margin: 0, fit: "shrink" }, text: "Summary" } },
      { text: footer },
    ],
    slideNumber: { x: 12.12, y: 7.20, w: 0.50, h: 0.17, fontSize: 9.5, color: C.text2 },
  });
  pptx.defineSlideMaster({
    title: "FUNCTION", background: { color: C.background1 },
    objects: [
      { placeholder: { options: { name: "kicker", type: "body", x: 0.62, y: 0.22, w: 9.75, h: 0.20, fontSize: 10.3, bold: true, color: C.accent1, charSpacing: 0.65, margin: 0 }, text: "D-00 · FUNCTION" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.62, y: 0.53, w: 12.08, h: 0.60, fontSize: 36, bold: true, color: C.text1, margin: 0, fit: "shrink" }, text: "Function" } },
      { placeholder: { options: { name: "summary", type: "body", x: 0.62, y: 1.31, w: 12.08, h: 0.60, fontSize: 17.2, color: C.text2, margin: 0, fit: "shrink" }, text: "Function summary" } },
      { text: footer },
    ],
    slideNumber: { x: 12.12, y: 7.20, w: 0.50, h: 0.17, fontSize: 9.5, color: C.text2 },
  });
  pptx.defineSlideMaster({
    title: "SECTION", background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "kicker", type: "body", x: 0.68, y: 0.73, w: 8.60, h: 0.28, fontSize: 13.0, bold: true, color: C.accent2, charSpacing: 0.8, margin: 0 }, text: "SECTION" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.68, y: 1.32, w: 11.90, h: 0.74, fontSize: 42, bold: true, color: C.background1, margin: 0, fit: "shrink" }, text: "Section" } },
      { placeholder: { options: { name: "summary", type: "body", x: 0.68, y: 2.28, w: 11.90, h: 0.55, fontSize: 18.0, color: C.background2, margin: 0 }, text: "Section summary" } },
      { text: darkFooter },
    ],
    slideNumber: { x: 12.12, y: 7.20, w: 0.50, h: 0.17, fontSize: 9.5, color: C.background2 },
  });
  pptx.defineSlideMaster({
    title: "SOURCES", background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "kicker", type: "body", x: 0.70, y: 0.60, w: 8.60, h: 0.24, fontSize: 11.5, bold: true, color: C.accent2, charSpacing: 0.8, margin: 0 }, text: "SOURCES" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.70, y: 1.08, w: 11.90, h: 0.66, fontSize: 38, bold: true, color: C.background1, margin: 0 }, text: "Sources" } },
      { placeholder: { options: { name: "summary", type: "body", x: 9.28, y: 0.28, w: 3.38, h: 0.52, fontSize: 11.5, color: C.background2, margin: 0, fit: "shrink" }, text: "Regeneration" } },
      { text: darkFooter },
    ],
    slideNumber: { x: 12.12, y: 7.20, w: 0.50, h: 0.17, fontSize: 9.5, color: C.background2 },
  });

  addCover(pptx, C);
  addArchitecture(pptx, C);
  addStatusGuide(pptx, C);
  addCoverage(pptx, C);
  addFirstRun(pptx, C);
  addComparisons(pptx, C);
  addJourneys(pptx, C);

  let functionIndex = 0;
  ALL_SECTIONS.forEach((section, sectionIndex) => {
    if (section.key === "feature-packs") {
      [section.functions.slice(0, 16), section.functions.slice(16)].forEach((functions, half) => {
        const part = {
          ...section,
          title: `${section.title} · ${half === 0 ? "A" : "B"}`,
          range: `${functions[0].id} — ${functions[functions.length - 1].id}`,
          functions,
        };
        addSectionDivider(pptx, part, sectionIndex + 1, C);
        functions.forEach((fn) => {
          addFunctionSlide(pptx, part, fn, functionIndex, C);
          functionIndex += 1;
        });
      });
      return;
    }
    addSectionDivider(pptx, section, sectionIndex + 1, C);
    section.functions.forEach((fn) => {
      addFunctionSlide(pptx, section, fn, functionIndex, C);
      functionIndex += 1;
    });
  });

  addSources(pptx, C);

  if (functionIndex !== 112 || CORE.length !== 80 || EXTRA_SECTION.functions.length !== 32) {
    throw new Error(`Coverage assertion failed: ${CORE.length} core / ${functionIndex} total functions`);
  }
  await pptx.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log(`Wrote ${OUT} with ${functionIndex + BUILD_META.nonFunctionSlides} slides (${functionIndex} function slides).`);
}

build().catch((error) => {
  console.error(error);
  process.exit(1);
});
