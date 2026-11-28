// Generate the browser/Next.js-friendly content bundle from the canonical slide data.
// Run from the repository root: node website/build.js
const fs = require("node:fs");
const path = require("node:path");
const { CORE_SECTIONS, EXTRA_SECTION } = require("./slides/r4_umrs_function_catalogue_data.js");
const { BUILD_META } = require("./slides/r4_umrs_function_catalogue_meta.js");

const coreCount = CORE_SECTIONS.flatMap((section) => section.functions).length;
const totalCount = coreCount + EXTRA_SECTION.functions.length;
const output = {
  schemaVersion: "1.0",
  title: "R4 + UMRS Function Catalogue",
  counts: { core: coreCount, additional: EXTRA_SECTION.functions.length, functions: totalCount, slides: totalCount + BUILD_META.nonFunctionSlides },
  builtOn: BUILD_META.builtOn,
  verifiedOn: BUILD_META.verifiedOn,
  sourceTree: BUILD_META.sourceTree,
  statusNotice: "Statuses describe repository evidence, not a universal live-deployment claim. Check STATE.md and the newest ADR rollout before an operational demo.",
  sections: [...CORE_SECTIONS, EXTRA_SECTION],
};

const destination = path.join(__dirname, "catalogue.json");
fs.writeFileSync(destination, `${JSON.stringify(output, null, 2)}\n`);
console.log(`Wrote ${destination}: ${coreCount} core + ${EXTRA_SECTION.functions.length} additional entries = ${totalCount} functions`);
