// F-16: native, read-only workflow execution DAGs in VS Code chat.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = path.join(rootDir, "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-graph-"));
const bundle = path.join(outDir, "host.cjs");
const localEsbuild = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
const buildArgs = ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`];
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, buildArgs, { cwd: rootDir, stdio: "pipe" });
} else {
  execFileSync("bun", ["build", ...buildArgs], { cwd: rootDir, stdio: "pipe" });
}
const require = createRequire(import.meta.url);
const { BridgeAgentHost } = require(bundle);
const SESSION = { session_id: "session-1", title: "Workflow graph test" };

test.after(() => rmSync(outDir, { recursive: true, force: true }));

class FakeBridge extends EventEmitter {
  initResult = { session: SESSION };
  turnInFlight = false;
  calls = [];
  handlers;

  constructor(handlers) {
    super();
    this.handlers = handlers;
  }

  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return handler ?? {};
  }

  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
}

async function run(command, handlers = {}) {
  const posts = [];
  const bridge = new FakeBridge(handlers);
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  bridge.calls.length = 0;
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  return { calls: bridge.calls, lines: card?.lines ?? [] };
}

const DETAIL = {
  execution: {
    execution_id: "exec-42",
    workflow_name: "demo",
    workflow_version: "2.1.0",
    results: {
      steps: {
        prepare: { status: "succeeded" },
        left: { status: "running" },
        right: { status: "failed" },
        merge: { status: "waiting_approval" },
      },
    },
  },
};
const PACKAGE = {
  workflow_name: "demo",
  steps: [
    { name: "prepare" },
    { name: "left", depends_on: ["prepare"] },
    { name: "right", depends_on: ["prepare"] },
    { name: "merge", depends_on: ["left", "right"] },
  ],
};

test("the execution DAG bundle contains no Solid, store, or Bun-only module", () => {
  const graphEntry = path.join(repoDir, "packages/r4-tui-v3/src/lib/workflow-exec-graph.ts");
  const graphBundle = path.join(outDir, "graph.cjs");
  const metafile = path.join(outDir, "graph-meta.json");
  const args = [graphEntry, "--bundle", "--platform=node", "--format=cjs", `--outfile=${graphBundle}`, `--metafile=${metafile}`];
  if (existsSync(localEsbuild)) {
    execFileSync(localEsbuild, args, { cwd: repoDir, stdio: "pipe" });
  } else {
    execFileSync("bun", ["build", ...args], { cwd: repoDir, stdio: "pipe" });
  }
  const metadata = JSON.parse(readFileSync(metafile, "utf8"));
  const inputs = Object.keys(metadata.inputs);
  assert.equal(inputs.some((input) => /(?:^|[/\\])(?:solid-js|stores)(?:[/\\])/.test(input)), false, inputs.join("\n"));
  assert.equal(inputs.some((input) => /(?:^|[/\\])bun(?::|[/\\])/.test(input)), false, inputs.join("\n"));
  const output = readFileSync(graphBundle, "utf8");
  assert.equal(/require\(["'](?:solid-js|bun:)/.test(output), false);
  assert.equal(output.includes("agent-runtime"), false);
});

test("/work graph reads detail and the run's exact package and renders declared topology with live glyphs", async () => {
  const result = await run("/work graph exec-42", {
    "workflow.detail": DETAIL,
    "workflow.package": PACKAGE,
  });
  assert.deepEqual(result.calls, [
    ["workflow.detail", { execution_id: "exec-42" }, 30_000],
    ["workflow.package", { workflow_name: "demo", version: "2.1.0" }, 30_000],
  ]);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].kind, "info");
  const text = result.lines[0].text;
  assert.match(text, /^graph \(4 steps · ✔ 1 ◐ 1 ✖ 1 ◌ 1\)/);
  assert.match(text, /✔ prepare/);
  assert.match(text, /◐ left/);
  assert.match(text, /✖ right/);
  assert.match(text, /◌ merge/);
  assert.match(text, /┌.*┐/);
  assert.match(text, /▼/);
  assert.equal(text.includes("linear"), false);
});

test("/workflow graph is a native read alias and preserves the execution's version", async () => {
  const result = await run("/workflow graph exec-42", {
    "workflow.detail": DETAIL,
    "workflow.package": PACKAGE,
  });
  assert.deepEqual(result.calls.map(([method]) => method), ["workflow.detail", "workflow.package"]);
  assert.equal(result.calls.some(([method]) => method === "dispatch_slash_command"), false);
  assert.match(result.lines[0].text, /^graph \(4 steps/);
});

test("a package without a version uses the existing optional-version contract", async () => {
  const result = await run("/work graph exec-unversioned", {
    "workflow.detail": { execution: { workflow_name: "demo", results: { steps: { only: { status: "running" } } } } },
    "workflow.package": { steps: [{ name: "only" }] },
  });
  assert.deepEqual(result.calls[1], ["workflow.package", { workflow_name: "demo" }, 30_000]);
  assert.match(result.lines[0].text, /◐ only/);
});

test("package failure is surfaced without hiding a usable live graph", async () => {
  const result = await run("/work graph exec-42", {
    "workflow.detail": DETAIL,
    "workflow.package": new Error("request workflow.package failed: unavailable"),
  });
  assert.deepEqual(result.calls.map(([method]) => method), ["workflow.detail", "workflow.package"]);
  assert.deepEqual(result.lines[0], { kind: "error", text: "workflow package failed: request workflow.package failed: unavailable" });
  assert.equal(result.lines[1].kind, "info");
  assert.match(result.lines[1].text, /^graph \(4 steps .*linear \(no definition\)\)/);
  assert.match(result.lines[1].text, /✔ prepare/);
  assert.match(result.lines[1].text, /◌ merge/);
});

test("an absent package or execution steps never fabricates graph data", async () => {
  const noPackage = await run("/work graph exec-live", {
    "workflow.detail": { execution: { results: { steps: [{ name: "live", status: "running" }] } } },
  });
  assert.deepEqual(noPackage.calls.map(([method]) => method), ["workflow.detail"]);
  assert.match(noPackage.lines[0].text, /^graph \(1 steps · ◐ 1\)/);
  assert.match(noPackage.lines[0].text, /◐ live/);

  const empty = await run("/work graph exec-empty", {
    "workflow.detail": { execution: { workflow_name: "demo" } },
    "workflow.package": { workflow_name: "demo", steps: [] },
  });
  assert.deepEqual(empty.lines, [{
    kind: "info",
    text: "no graph available: the execution has no steps and no workflow definition is available",
  }]);
});

test("a definition can render declared pending steps before execution rows arrive", async () => {
  const result = await run("/work graph exec-declared", {
    "workflow.detail": { execution: { workflow_name: "demo", workflow_version: "2.1.0" } },
    "workflow.package": PACKAGE,
  });
  assert.match(result.lines[0].text, /^graph \(4 steps · ○ 4\)/);
  assert.match(result.lines[0].text, /○ prepare/);
  assert.match(result.lines[0].text, /○ merge/);
});

test("missing, extra, and malformed graph arguments produce usage without an RPC", async () => {
  for (const command of [
    "/work graph",
    "/work graph exec-42 extra",
    "/work graph --wait",
    "/work graph exec-42 --wait",
    "/workflow graph",
    "/workflow graph exec-42 extra",
  ]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /work graph <execution>" }], command);
  }
});

test("detail failure is surfaced without a package read or success claim", async () => {
  const result = await run("/work graph exec-42", {
    "workflow.detail": new Error("request workflow.detail failed: denied"),
  });
  assert.deepEqual(result.calls, [["workflow.detail", { execution_id: "exec-42" }, 30_000]]);
  assert.deepEqual(result.lines, [{ kind: "error", text: "workflow graph failed: request workflow.detail failed: denied" }]);
  assert.equal(result.lines.some((line) => line.text.startsWith("graph (")), false);
});

test("unrelated and mutating /workflow forms retain their existing dispatch", async () => {
  for (const command of ["/workflow list", "/workflow run demo", "/workflow cancel exec-42"]) {
    const result = await run(command, {
      dispatch_slash_command: {
        handled: true,
        output: [{ kind: "info", text: "backend response" }],
        state: { session: SESSION },
      },
    });
    assert.deepEqual(result.calls.filter(([method]) => method === "dispatch_slash_command"), [["dispatch_slash_command", { command }, Infinity]], command);
    assert.equal(result.calls.some(([method]) => method.startsWith("workflow.")), false, command);
    assert.deepEqual(result.lines, [{ kind: "info", text: "backend response" }], command);
  }
});
