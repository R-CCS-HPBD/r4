// Generate canonical and Japanese browser/Next.js-friendly content bundles.
// Run from the repository root: node website/build.js
const fs = require("node:fs");
const path = require("node:path");
const { CORE_SECTIONS, EXTRA_SECTION } = require("./slides/r4_umrs_function_catalogue_data.js");
const { BUILD_META } = require("./slides/r4_umrs_function_catalogue_meta.js");

const TRANSLATION_FIELDS = ["title", "summary", "now", "next", "flow", "qualifier"];
const ARRAY_FIELDS = ["now", "next", "flow"];
const LOCALE_ROOT = path.join(__dirname, "locales", "ja", "functions");
const JAPANESE_TEXT = /[\u3040-\u30ff\u3400-\u9fff]/u;

function fail(message) {
  throw new Error(message);
}

function assertText(value, label, japanese = false) {
  if (typeof value !== "string" || !value.trim()) fail(`${label}: expected a non-empty string`);
  if (japanese && !JAPANESE_TEXT.test(value)) fail(`${label}: Japanese prose is required; English fallback is not publishable`);
}

function readLocale(sectionKey) {
  const source = path.join(LOCALE_ROOT, `${sectionKey}.json`);
  if (!fs.existsSync(source)) fail(`${source}: missing Japanese function section`);
  try {
    return { source, value: JSON.parse(fs.readFileSync(source, "utf8")) };
  } catch (error) {
    fail(`${source}: invalid JSON: ${error.message}`);
  }
}

function validateArray(translated, canonical, label) {
  if (!Array.isArray(translated)) fail(`${label}: expected an array`);
  if (translated.length !== canonical.length) fail(`${label}: expected ${canonical.length} entries, found ${translated.length}`);
  translated.forEach((value, index) => assertText(value, `${label}[${index}]`));
}

function validateRecord(translated, canonical, source, id) {
  if (!translated || typeof translated !== "object" || Array.isArray(translated)) fail(`${source}: ${id}: expected an object`);
  const fields = Object.keys(translated).sort();
  const expected = [...TRANSLATION_FIELDS].sort();
  if (JSON.stringify(fields) !== JSON.stringify(expected)) fail(`${source}: ${id}: fields must be exactly ${expected.join(", ")}; found ${fields.join(", ")}`);
  assertText(translated.title, `${source}: ${id}.title`);
  assertText(translated.summary, `${source}: ${id}.summary`, true);
  ARRAY_FIELDS.forEach((field) => validateArray(translated[field], canonical[field], `${source}: ${id}.${field}`));
  if (typeof translated.qualifier !== "string") fail(`${source}: ${id}.qualifier: expected a string (empty is allowed)`);
}

function validateSection(locale, canonical) {
  const { source, value } = locale;
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${source}: expected a section object`);
  const fields = Object.keys(value).sort();
  if (JSON.stringify(fields) !== JSON.stringify(["functions", "subtitle", "title"])) fail(`${source}: section fields must be exactly functions, subtitle, title; found ${fields.join(", ")}`);
  assertText(value.title, `${source}: title`, true);
  assertText(value.subtitle, `${source}: subtitle`, true);
  if (!value.functions || typeof value.functions !== "object" || Array.isArray(value.functions)) fail(`${source}: functions must be an object keyed by function ID`);
  const expectedIds = canonical.functions.map((fn) => fn.id).sort();
  const actualIds = Object.keys(value.functions).sort();
  if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
    const missing = expectedIds.filter((id) => !actualIds.includes(id));
    const unexpected = actualIds.filter((id) => !expectedIds.includes(id));
    fail(`${source}: function IDs differ; missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }
  canonical.functions.forEach((fn) => validateRecord(value.functions[fn.id], fn, source, fn.id));
}

function loadJapaneseSections(canonicalSections) {
  const locales = {};
  const errors = [];
  canonicalSections.forEach((section) => {
    try {
      const locale = readLocale(section.key);
      validateSection(locale, section);
      locales[section.key] = locale.value;
    } catch (error) {
      errors.push(`- ${error.message}`);
    }
  });
  if (errors.length) fail(`Japanese function validation failed for ${errors.length} of ${canonicalSections.length} sections:\n${errors.join("\n")}`);
  return locales;
}

function mergeSection(section, translated) {
  return {
    ...section,
    title: translated.title,
    subtitle: translated.subtitle,
    functions: section.functions.map((fn) => ({ ...fn, ...translated.functions[fn.id] })),
  };
}

function canonicalOutput(coreCount, additionalCount, totalCount) {
  return {
    schemaVersion: "1.0",
    title: "R4 + UMRS Function Catalogue",
    counts: { core: coreCount, additional: additionalCount, functions: totalCount, slides: totalCount + BUILD_META.nonFunctionSlides },
    builtOn: BUILD_META.builtOn,
    verifiedOn: BUILD_META.verifiedOn,
    sourceTree: BUILD_META.sourceTree,
    statusNotice: "Statuses describe repository evidence, not a universal live-deployment claim. Check STATE.md and the newest ADR rollout before an operational demo.",
    sections: [...CORE_SECTIONS, EXTRA_SECTION],
  };
}

function japaneseOutput(canonical, locales) {
  return {
    ...canonical,
    title: "R4 + UMRS 機能カタログ",
    language: "ja",
    statusNotice: "ステータスはリポジトリ上の根拠を示すもので、すべての稼働環境で利用可能であるとは限りません。運用デモの前に STATE.md と最新の ADR ロールアウトを確認してください。",
    translation: {
      source: "website/locales/ja/functions",
      canonical: "website/catalogue.json",
      policy: "英語の正準レコードを優先します。完全性・配列長・安定識別子はビルド時に検証されますが、独立した人間によるレビューを示すものではありません。",
    },
    sections: canonical.sections.map((section) => mergeSection(section, locales[section.key])),
  };
}

function main() {
  const coreCount = CORE_SECTIONS.flatMap((section) => section.functions).length;
  const totalCount = coreCount + EXTRA_SECTION.functions.length;
  const canonical = canonicalOutput(coreCount, EXTRA_SECTION.functions.length, totalCount);
  const locales = loadJapaneseSections(canonical.sections);
  const japanese = japaneseOutput(canonical, locales);
  const canonicalDestination = path.join(__dirname, "catalogue.json");
  const japaneseDestination = path.join(__dirname, "catalogue.ja.json");
  fs.writeFileSync(canonicalDestination, `${JSON.stringify(canonical, null, 2)}\n`);
  fs.writeFileSync(japaneseDestination, `${JSON.stringify(japanese, null, 2)}\n`);
  console.log(`Wrote ${canonicalDestination} and ${japaneseDestination}: ${totalCount} canonical + ${totalCount} Japanese functions`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
