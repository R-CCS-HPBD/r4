// Dynamic build provenance plus a deliberately curated status-review date.
const { execFileSync } = require("node:child_process");

const root = require("node:path").resolve(__dirname, "../..");
const shortRevision = (revision, directory = root) => {
  try {
    return execFileSync("git", ["rev-parse", "--short", revision], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (_error) {
    return "unavailable";
  }
};

function parseDate(value, variableName) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${variableName} must use YYYY-MM-DD, received: ${value}`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${variableName} is not a valid calendar date: ${value}`);
  }
  return parsed;
}

function longDate(value) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  }).format(parseDate(value, "date"));
}

// Build timestamps never advance the status-review date by themselves.
const builtOn = process.env.R4_MANUAL_BUILD_DATE || new Date().toISOString().slice(0, 10);
parseDate(builtOn, "R4_MANUAL_BUILD_DATE");
// Update this only after an explicit source/status review, not in a CI rebuild.
const verifiedOn = process.env.R4_MANUAL_STATUS_VERIFIED_ON || "2026-12-03";
parseDate(verifiedOn, "R4_MANUAL_STATUS_VERIFIED_ON");

const BUILD_META = {
  builtOn,
  builtLong: longDate(builtOn),
  verifiedOn,
  verifiedLong: longDate(verifiedOn),
  sourceTree: {
    parent: shortRevision("HEAD"),
    umrs: shortRevision("HEAD:umrs"),
  },
  // 7 opening + 10 section/navigation dividers + 1 sources slide.
  nonFunctionSlides: 18,
};

module.exports = { BUILD_META };
