// F-16: `/work results` renders legacy and native workflow results read-only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-work-results-"));
const bundle = path.join(outDir, "host.cjs");
const localEsbuild = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
const buildArgs = ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`];
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, buildArgs, { cwd: rootDir, stdio: "pipe" });
} else {
  execFileSync("bun", ["build", ...buildArgs], { cwd: rootDir, stdio: "pipe" });
}
const { BridgeAgentHost } = createRequire(import.meta.url)(bundle);
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const SESSION = { id: "s-1", name: "Session", interaction_mode: "chat", venue: "local", web_access: { mode: "none", domains: [], source: "prompt" } };

class FakeBridge extends EventEmitter {
  constructor(handlers) {
    super();
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.handlers = { list_sessions: () => ({ sessions: [] }), ...handlers };
  }
  get turnInFlight() { return false; }
  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return typeof handler === "function" ? await handler(params, this) : (handler ?? {});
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
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.results");
  return { calls, lines: card?.lines ?? [], posts };
}

test("/work results requests native results and renders the legacy fallback", async () => {
  const result = await run("/work results exec-legacy", {
    "workflow.results": {
      execution_id: "exec-legacy",
      status: "succeeded",
      artifacts: [{ key: "artifact.json" }],
      outputs: { steps: { prepare: { output_keys: ["prepare.json"] } }, final: { answer: 42 } },
    },
  });

  assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-legacy", native: true }, 30_000]]);
  assert.deepEqual(result.lines, [{
    kind: "info",
    text: [
      "workflow results",
      "execution: exec-legacy",
      "status: succeeded",
      "artifacts: 1 item(s)",
      "steps: 1 step result(s)",
      'final: {"answer":42}',
    ].join("\n"),
  }]);
});

test("/work results renders native outputs, provenance and bounded counts", async () => {
  const outputs = Array.from({ length: 12 }, (_, index) => ({
    bucket: "results",
    key: `runs/exec-native/${index + 1}.csv`,
    role: "final",
  }));
  const result = await run("/work results exec-native", {
    "workflow.results": {
      schema_version: "1.0",
      execution_id: "exec-native",
      status: "succeeded",
      project_id: "project-7",
      job_id: "job-7",
      attempt_id: "attempt-2",
      attempt_no: 2,
      partial: false,
      models: Array.from({ length: 11 }, (_, index) => ({ name: `model-${index + 1}`, version: "1.0" })),
      inputs: Array.from({ length: 11 }, (_, index) => ({ bucket: "inputs", key: `sample-${index + 1}.csv`, parameter: "sample", step: "prepare" })),
      outputs,
      outputs_total: 15,
    },
  });

  assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-native", native: true }, 30_000]]);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].kind, "info");
  const lines = result.lines[0].text.split("\n");
  assert.ok(lines.includes("execution: exec-native"));
  assert.ok(lines.includes("output 1: results/runs/exec-native/1.csv"));
  assert.ok(lines.includes("role: final"));
  assert.ok(lines.includes("output 10: results/runs/exec-native/10.csv"));
  assert.ok(lines.includes("more outputs: 5 not shown"));
  assert.equal(lines.some((line) => line.startsWith("output 11:")), false);
  assert.ok(lines.includes("project: project-7"));
  assert.ok(lines.includes("job: job-7"));
  assert.ok(lines.includes("attempt: attempt-2"));
  assert.ok(lines.includes("attempt number: 2"));
  assert.ok(lines.includes("partial: false"));
  assert.ok(lines.includes("model 1: model-1 (version: 1.0)"));
  assert.ok(lines.includes("input 1: bucket=inputs key=sample-1.csv parameter=sample step=prepare"));
  assert.ok(lines.includes("more models: 1 not shown"));
  assert.ok(lines.includes("more inputs: 1 not shown"));
});

test("/work results reports an empty result without inventing rows", async () => {
  const result = await run("/work results exec-empty", { "workflow.results": {} });

  assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-empty", native: true }, 30_000]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "No results returned for this execution." }]);
});

test("/work results surfaces a bridge failure without fabricating a result", async () => {
  const result = await run("/work results exec-failed", {
    "workflow.results": new Error("request workflow.results failed: permission denied"),
  });

  assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-failed", native: true }, 30_000]]);
  assert.deepEqual(result.lines, [{
    kind: "error",
    text: "workflow results failed: request workflow.results failed: permission denied",
  }]);
  assert.equal(result.lines.some((line) => /succeeded|output 1:/.test(line.text)), false);
});

test("/work results rejects missing and extra arguments before any bridge call", async () => {
  for (const command of ["/work results", "/work results exec-1 extra", "/work results exec-1 --legacy"]) {
    const result = await run(command);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /work results <execution>" }]);
  }
});
