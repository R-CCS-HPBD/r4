// A tool card's status badge (hunt 43): a cancelled call reads "Stopped", not "Done".
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-tool-status-"));
const bundle = path.join(outDir, "tool-status.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  ["webview-ui/src/lib/tool-status.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`],
  { stdio: "inherit", cwd: rootDir },
);
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));
const { toolStatusBadge, toolGroupCounts } = createRequire(import.meta.url)(bundle);

test("a cancelled call is a warn 'Stopped' card, not a green 'Done'", () => {
  const badge = toolStatusBadge("cancelled");
  assert.equal(badge.label, "Stopped");
  assert.equal(badge.className, "r4-toolcard-badge r4-badge-warn");
});

test("the other statuses keep their labels and badges", () => {
  assert.deepEqual(toolStatusBadge("pending"), { label: "Running…", className: "r4-toolcard-badge r4-badge-warn" });
  assert.deepEqual(toolStatusBadge("completed"), { label: "Done", className: "r4-toolcard-badge r4-badge-ok" });
  assert.deepEqual(toolStatusBadge("error"), { label: "Failed", className: "r4-toolcard-badge r4-badge-error" });
});

test("a group counts stopped calls apart from running ones", () => {
  assert.deepEqual(toolGroupCounts(["completed", "cancelled", "error", "pending"]), {
    done: 1,
    failed: 1,
    stopped: 1,
    pending: 1,
  });
});

// The cards must actually use these helpers: the hunt-43 defect was an inline
// label in Transcript.tsx that mapped every non-pending, non-error status to
// "Done". Rendering the component needs the whole webview store, so this checks
// the wiring in the source instead.
const transcriptSrc = readFileSync(path.join(rootDir, "webview-ui/src/components/Transcript.tsx"), "utf8");

function componentBody(name) {
  const start = transcriptSrc.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is defined in Transcript.tsx`);
  const ends = ["\nfunction ", "\nconst "].map((m) => transcriptSrc.indexOf(m, start + 1)).filter((i) => i > 0);
  return transcriptSrc.slice(start, ends.length ? Math.min(...ends) : undefined);
}

test("the tool card header takes its label and badge from toolStatusBadge", () => {
  assert.match(componentBody("ToolCardHeader"), /toolStatusBadge\(status\)/);
  assert.doesNotMatch(transcriptSrc, /:\s*'Done'/, "no inline 'Done' fallback label is left in Transcript.tsx");
});

test("a tool call group counts and badges through toolGroupCounts / toolGroupBadge", () => {
  const body = componentBody("ToolCallGroup");
  assert.match(body, /toolGroupCounts\(/);
  assert.match(body, /toolGroupBadge\(/);
  assert.match(body, /stopped/);
});
