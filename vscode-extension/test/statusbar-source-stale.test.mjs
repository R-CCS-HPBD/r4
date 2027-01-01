// Persistent stale-source badge: exercise the pure model and the real
// StatusBar component without starting VS Code or an ACP process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-statusbar-source-stale-"));
const entry = path.join(outDir, "statusbar-source-stale-entry.ts");
const bundle = path.join(outDir, "statusbar-source-stale.cjs");
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const repoRequire = createRequire(path.join(rootDir, "..", "packages/r4-app/package.json"));
// The extension's dependencies are optional in a source-only checkout. Prefer
// the webview's installed dependencies, falling back to the sibling app's
// node_modules (the same esbuild-plus-node:test pattern as workflow-badge).
let esbuild;
try {
  esbuild = require.resolve("esbuild/bin/esbuild");
} catch {
  esbuild = repoRequire.resolve("esbuild/bin/esbuild");
}
process.env.NODE_PATH = [
  path.join(rootDir, "node_modules"),
  path.join(rootDir, "webview-ui/node_modules"),
  path.join(rootDir, "..", "packages/r4-app/node_modules"),
  process.env.NODE_PATH,
].filter(Boolean).join(path.delimiter);
Module._initPaths();

writeFileSync(entry, [
  `export { default as StatusBar } from ${JSON.stringify(path.join(rootDir, "webview-ui/src/components/StatusBar.tsx"))};`,
  `export { sourceStaleBadgeModel } from ${JSON.stringify(path.join(rootDir, "webview-ui/src/components/source-stale-badge.ts"))};`,
].join("\n"));
execFileSync(esbuild, [
  entry,
  "--bundle",
  "--platform=node",
  "--format=cjs",
  `--outfile=${bundle}`,
  "--alias:@=./webview-ui/src",
  "--external:react",
  "--external:react/jsx-runtime",
  "--external:./webview-ui/src/state/store",
  "--external:./webview-ui/src/lib/acp-bridge",
], { cwd: rootDir, stdio: "pipe" });

let state;
const posted = [];
const originalLoad = Module._load;
Module._load = function loadWithWebviewStubs(request, parent, isMain) {
  if (request === "./webview-ui/src/state/store") {
    return { useApp: () => state, useAppDispatch: () => () => {} };
  }
  if (request === "./webview-ui/src/lib/acp-bridge") {
    return { post: (message) => posted.push(message) };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { StatusBar, sourceStaleBadgeModel } = require(bundle);
Module._load = originalLoad;

const React = repoRequire("react");
const { renderToStaticMarkup } = repoRequire("react-dom/server");

function renderStatusBar(overrides = {}) {
  state = {
    budgets: {},
    connected: true,
    currentId: undefined,
    endpoints: [],
    extras: { policy: {}, teamArmed: {}, venue: {} },
    lastError: undefined,
    sourceStaleWarned: false,
    status: "ready",
    streaming: {},
    studio: { executions: [], workflowDescribes: {} },
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(StatusBar));
}

test("fresh state hides the badge and sourceStaleWarned produces its accessible model", () => {
  assert.equal(sourceStaleBadgeModel(false), null);
  assert.deepEqual(sourceStaleBadgeModel(true), {
    label: "⚠ Source stale",
    accessibleText: "Running agent source is stale; it differs from the source on disk.",
  });
});

test("StatusBar renders the warned model as a persistent non-interactive badge", () => {
  assert.doesNotMatch(renderStatusBar(), /data-testid="source-stale-badge"/);
  const markup = renderStatusBar({ sourceStaleWarned: true });
  assert.match(markup, /data-testid="source-stale-badge"/);
  assert.match(markup, /aria-label="Running agent source is stale; it differs from the source on disk\."/);
  assert.match(markup, /⚠ Source stale/);
  assert.doesNotMatch(markup, /<button[^>]+data-testid="source-stale-badge"/);
  assert.deepEqual(posted, []);
});

test("a later error replaces the meta slot without erasing the stale-source badge", () => {
  const markup = renderStatusBar({ sourceStaleWarned: true, lastError: "Later failure" });
  assert.match(markup, /data-testid="source-stale-badge"/);
  assert.match(markup, /class="r4-status-error" title="Later failure"/);
  assert.ok(markup.indexOf('data-testid="source-stale-badge"') < markup.indexOf('class="r4-status-error"'));
  assert.doesNotMatch(markup, /0 endpoint\(s\)/);
  assert.deepEqual(posted, []);
});
