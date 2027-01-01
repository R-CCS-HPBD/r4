// Live workflow badge: the real webview component and its pure model, bundled
// with the same esbuild pattern as the other VS Code unit tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-badge-"));
const bundle = path.join(outDir, "workflow-badge.cjs");
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const repoRequire = createRequire(path.join(rootDir, "..", "packages/r4-app/package.json"));
// The extension's dependencies are optional in a source-only checkout. Prefer
// the webview's installed React, then reuse the repository's app install.
const reactEntry = require.resolve("react", {
  paths: [rootDir, path.join(rootDir, "webview-ui"), path.join(rootDir, "..", "packages/r4-app")],
});
process.env.NODE_PATH = [path.dirname(path.dirname(reactEntry)), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();
const esbuild = require.resolve("esbuild/bin/esbuild", { paths: [rootDir, repoRequire.resolve.paths("esbuild")[0]] });
execFileSync(esbuild, [
  "webview-ui/src/components/WorkflowBadge.tsx",
  "--bundle",
  "--platform=node",
  "--format=cjs",
  "--loader:.tsx=tsx",
  "--alias:@=./webview-ui/src",
  "--external:react",
  "--external:react/jsx-runtime",
  `--outfile=${bundle}`,
], { cwd: rootDir, stdio: "inherit" });

const {
  executionIsLive,
  latestLiveExecution,
  stepProgress,
  workflowBadgeModel,
  openWorkflowExecution,
} = await import(bundle);

function execution(id, status, extra = {}) {
  return { execution_id: id, workflow_name: "pipe", status, ...extra };
}

const sevenSteps = [
  { name: "a", status: "succeeded" },
  { name: "b", status: "completed" },
  { name: "c", status: "skipped" },
  { name: "d", status: "running" },
  { name: "e", status: "pending" },
  { name: "f", status: "pending" },
  { name: "g", status: "pending" },
];

test("live status is the console whitelist and completed runs never produce a badge", () => {
  for (const status of ["queued", "submitted", "pending", "planned", "provisioning", "running", "waiting_approval"]) {
    assert.equal(executionIsLive(status), true, status);
  }
  for (const status of ["completed", "succeeded", "failed", "cancelled", "unknown", undefined]) {
    assert.equal(executionIsLive(status), false, status);
  }
  assert.equal(workflowBadgeModel([
    execution("finished", "completed", { started_at: 3 }),
    execution("failed", "failed", { started_at: 2 }),
  ]), null);
});

test("two live runs show the count and the latest run's completed/total steps", () => {
  const describes = { pipe: { steps: sevenSteps.map(({ name }) => ({ name })) } };
  const model = workflowBadgeModel([
    execution("older", "running", { started_at: 1, steps: [{ status: "running" }] }),
    execution("latest", "running", { started_at: 2, steps: sevenSteps.slice(0, 3) }),
  ], describes);
  assert.deepEqual(model, { executionId: "latest", label: "▶ 2 workflows · ◐ 3/7" });
  assert.equal(latestLiveExecution([
    execution("older", "running", { started_at: 1 }),
    execution("latest", "running", { started_at: 2 }),
  ]).execution_id, "latest");
});

test("a stale live row is not selected or counted", () => {
  assert.equal(workflowBadgeModel([
    execution("stale", "running", { _stale: true, steps: sevenSteps }),
  ]), null);
  assert.equal(workflowBadgeModel([
    execution("stale", "running", { _stale: true, started_at: 3 }),
    execution("live", "running", { started_at: 2, steps: sevenSteps }),
  ]).executionId, "live");
});

test("no live execution hides the badge, including a completed latest row", () => {
  assert.equal(workflowBadgeModel([]), null);
  assert.equal(workflowBadgeModel([
    execution("live", "running", { started_at: 1 }),
    execution("done", "completed", { started_at: 99 }),
  ]).executionId, "live");
});

test("partial step rows use the definition total and an unknown total is marked", () => {
  const row = execution("run", "running", { steps: [{ status: "succeeded" }, { status: "running" }] });
  assert.deepEqual(stepProgress(row), { done: 1, total: 2, totalKnown: false });
  assert.deepEqual(workflowBadgeModel([row]), {
    executionId: "run",
    label: "▶ 1 workflow · ◐ 1/2+",
  });
});

test("a versioned run can use the Studio's existing unversioned describe cache", () => {
  const row = execution("run", "running", {
    workflow_name: "pipe",
    workflow_version: "1.2.0",
    steps: [{ name: "one", status: "succeeded" }],
  });
  assert.deepEqual(stepProgress(row, { pipe: { workflow_name: "pipe", steps: [{}, {}, {}] } }), {
    done: 1,
    total: 3,
    totalKnown: true,
  });
});

test("activation opens the Studio execution graph and focuses the latest live execution in order", () => {
  const events = [];
  openWorkflowExecution((event) => events.push(event), "latest");
  assert.deepEqual(events, [
    { type: "ui/tab", tab: "studio" },
    { type: "ui/studioPanel", panel: "executions" },
    { type: "ui/focusExecution", executionId: "latest" },
  ]);
});
