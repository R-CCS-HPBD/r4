// Give a deck pptxgenjs wrote its own theme colors and theme name.
// Derived from the local pptx skill's apply_theme.js (Apache License 2.0;
// see the repository-root LICENSE file), vendored so CI needs no host-specific path.
const fs = require("fs");
const crypto = require("node:crypto");

function loadJSZip() {
  try {
    return require(require.resolve("jszip", { paths: [require.resolve("pptxgenjs")] }));
  } catch {
    throw new Error(`pptxgenjs and jszip cannot be found from ${__filename}. Run with NODE_PATH set to the dependency folder. Nothing was changed.`);
  }
}

const SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const shown = (s) => JSON.stringify(String(s).slice(0, 80)).replace(/[\p{C}\u2028\u2029]/gu, (c) => "\\u{" + c.codePointAt(0).toString(16) + "}");
const DASHES = ["solid", "dot", "dash", "lgDash", "dashDot", "lgDashDot", "lgDashDotDot", "sysDash", "sysDot", "sysDashDot", "sysDashDotDot"];

function themeXml(xml, theme) {
  if (!theme || !theme.name) throw new Error("theme.name is required. Nothing was changed.");
  const name = String(theme.name).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const colors = theme.colors || theme;
  for (const key of SLOTS) {
    if (!/^[0-9A-Fa-f]{6}$/.test(String(colors[key]))) throw new Error(`theme.colors.${key} must be six hex digits with no '#'. Nothing was changed.`);
  }
  const scheme = `<a:clrScheme name="${name}">` + SLOTS.map((key) => `<a:${key}><a:srgbClr val="${String(colors[key]).toUpperCase()}"/></a:${key}>`).join("") + "</a:clrScheme>";
  const out = xml
    .replace(/<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/, () => scheme)
    .replace(/(<a:(?:theme|fontScheme)\b[^>]*?\bname=")[^"]*"/g, (_, head) => `${head}${name}"`);
  if (!out.includes(scheme)) throw new Error("ppt/theme/theme1.xml has no <a:clrScheme> to replace. Nothing was changed.");
  return out;
}

function sectionId(name) {
  const hex = crypto.createHash("sha256").update(name).digest("hex").slice(0, 32);
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}}`;
}

async function normalizePackage(zip, buildDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(buildDate)) throw new Error("R4_MANUAL_BUILD_DATE must use YYYY-MM-DD");
  const timestamp = `${buildDate}T00:00:00Z`;
  const core = "docProps/core.xml";
  const presentation = "ppt/presentation.xml";
  const [coreContent, slideContent] = await Promise.all([
    zip.file(core).async("string"),
    zip.file(presentation).async("string"),
  ]);
  const dated = coreContent.replace(/<dcterms:(created|modified)([^>]*)>[^<]*<\/dcterms:\1>/g, `<dcterms:$1$2>${timestamp}</dcterms:$1>`);
  zip.file(core, dated);
  const sections = slideContent.replace(/<p14:section name="([^"]*)" id="\{[^"]+\}">/g, (_, name) => `<p14:section name="${name}" id="${sectionId(name)}">`);
  zip.file(presentation, sections);
  Object.keys(zip.files).forEach((name) => { zip.files[name].date = new Date(`${buildDate}T00:00:00.000Z`); });
}

async function applyTheme(deckPath, theme, outPath = deckPath) {
  process.env.TZ = "UTC";
  const zip = await loadJSZip().loadAsync(fs.readFileSync(deckPath));
  const part = "ppt/theme/theme1.xml";
  if (!zip.file(part)) throw new Error(`${deckPath} has no ${part}. This helper expects a pptxgenjs deck. Nothing was changed.`);
  zip.file(part, themeXml(await zip.file(part).async("string"), theme));

  for (const name of Object.keys(zip.files)) {
    if (!name.endsWith(".xml")) continue;
    const xml = await zip.file(name).async("string");
    const bad = xml.match(/<a:srgbClr val="((?![0-9A-Fa-f]{6}")[^"]*)"/);
    if (bad) throw new Error(`${shown(name)} has an invalid <a:srgbClr> value ${shown(bad[1])}; six hex digits are required. Nothing was changed.`);
    const dash = [...xml.matchAll(/<a:prstDash val="([^"]*)"/g)].find((match) => !DASHES.includes(match[1].trim()));
    if (dash) throw new Error(`${shown(name)} has an invalid <a:prstDash> value ${shown(dash[1])}. Nothing was changed.`);
    if (xml.includes('<c:crossesAt val="autoZero"/>')) zip.file(name, xml.replaceAll('<c:crossesAt val="autoZero"/>', '<c:crosses val="autoZero"/>'));
  }
  for (const name of Object.keys(zip.files)) if (zip.files[name].dir) delete zip.files[name];
  const buildDate = process.env.R4_MANUAL_BUILD_DATE || new Date().toISOString().slice(0, 10);
  await normalizePackage(zip, buildDate);
  fs.writeFileSync(outPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

module.exports = { applyTheme };

if (require.main === module) {
  const [deck, themeFile, out] = process.argv.slice(2);
  if (!deck || !themeFile) {
    console.error("usage: node apply_r4_theme.js deck.pptx theme.json [out.pptx]");
    process.exit(2);
  }
  const theme = JSON.parse(fs.readFileSync(themeFile, "utf8"));
  applyTheme(deck, theme, out || deck).then(
    () => console.log(`Theme written to ${out || deck}`),
    (error) => { console.error(`Error: ${error.message}`); process.exit(1); }
  );
}
