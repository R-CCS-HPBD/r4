// F-16: `/work status` and `/work cancel` use the existing workflow bridge.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-status-cancel-"));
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
  async request(method, params = {}) {
    this.calls.push([method, params]);
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return typeof handler === "function" ? await handler(params, this) : (handler ?? {});
  }
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
  on() { return this; }
}

async function run(command, handlers = {}) {
  const posts = [];
  const bridge = new FakeBridge(handlers);
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.status" || method === "workflow.cancel");
  return { calls, lines: card?.lines ?? [], posts };
}

test("/work status requests the execution and prints its real state and progress", async () => {
  const result = await run("/work status exec-42", {
    "workflow.status": {
      execution_id: "exec-42",
      workflow_name: "example-track",
      status: "running",
      progress: 0.5,
      error: null,
    },
  });
  assert.deepEqual(result.calls, [["workflow.status", { execution_id: "exec-42" }]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "exec-42 · running · 50%" }]);
});

test("/work status prints a server-reported execution error without inventing success", async () => {
  const result = await run("/work status exec-failed", {
    "workflow.status": {
      execution_id: "exec-failed",
      workflow_name: "example-track",
      status: "failed",
      progress: 1,
      error: "step fit failed: endpoint unavailable",
    },
  });
  assert.deepEqual(result.calls, [["workflow.status", { execution_id: "exec-failed" }]]);
  assert.deepEqual(result.lines, [{ kind: "error", text: "exec-failed · failed · 100% — step fit failed: endpoint unavailable" }]);
});

test("/work cancel requests cancellation and prints the returned cancelled state", async () => {
  const result = await run("/work cancel exec-42", {
    "workflow.cancel": {
      execution_id: "exec-42",
      workflow_name: "example-track",
      status: "cancelled",
      progress: 0.5,
      error: null,
      ok: true,
    },
  });
  assert.deepEqual(result.calls, [["workflow.cancel", { execution_id: "exec-42" }]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "exec-42 · cancelled · 50%" }]);
});

test("/work status and cancel expose bridge failures without a success claim", async () => {
  for (const [verb, method] of [["status", "workflow.status"], ["cancel", "workflow.cancel"]]) {
    const result = await run(`/work ${verb} exec-42`, {
      [method]: new Error("request " + method + " failed: permission denied"),
    });
    assert.deepEqual(result.calls, [[method, { execution_id: "exec-42" }]]);
    assert.deepEqual(result.lines, [{ kind: "error", text: `workflow ${verb} failed: request ${method} failed: permission denied` }]);
    assert.equal(result.lines.some((line) => /cancelled|succeeded/.test(line.text)), false);
  }
});

test("/work status and cancel reject missing and extra arguments before any bridge call", async () => {
  for (const verb of ["status", "cancel"]) {
    for (const command of [`/work ${verb}`, `/work ${verb} exec-42 extra`, `/work ${verb} exec-42 --wait`]) {
      const result = await run(command);
      assert.deepEqual(result.calls, []);
      assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /work status|cancel <execution>" }]);
    }
  }
});
