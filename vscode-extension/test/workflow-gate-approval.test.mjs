// F-16: `/work approve` resolves workflow manual-approval gates through the bridge.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-gate-approval-"));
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
const APPROVAL_USAGE = "usage: /work approve <execution> <step> [--reject]";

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
  bridge.calls.length = 0;
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  return { calls: bridge.calls, lines: card?.lines ?? [], posts };
}

test("/work approve sends the gate decision and renders the returned execution status", async () => {
  const result = await run("/work approve exec-42 review", {
    "workflow.approve_gate": {
      execution_id: "exec-42",
      workflow_name: "example-track",
      status: "running",
      progress: 0.75,
      error: null,
      ok: true,
    },
  });

  assert.deepEqual(result.calls, [["workflow.approve_gate", {
    execution_id: "exec-42",
    step_name: "review",
    approved: true,
  }]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "exec-42 · running · 75%" }]);
});

test("/work approve --reject preserves a multi-word step and sends approved false", async () => {
  const result = await run("/work approve exec-42 manual review board --reject", {
    "workflow.approve_gate": {
      execution_id: "exec-42",
      workflow_name: "example-track",
      status: "cancelled",
      progress: 0.75,
      error: null,
      ok: true,
    },
  });

  assert.deepEqual(result.calls, [["workflow.approve_gate", {
    execution_id: "exec-42",
    step_name: "manual review board",
    approved: false,
  }]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "exec-42 · cancelled · 75%" }]);
});

test("/work approve rejects missing, extra, and unknown arguments without a bridge request", async () => {
  for (const command of [
    "/work approve",
    "/work approve exec-42",
    "/work approve exec-42 --reject",
    "/work approve --reject review",
    "/work approve exec-42 review --reject extra",
    "/work approve exec-42 review --reject --force",
    "/work approve exec-42 review --unknown",
  ]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: APPROVAL_USAGE }], command);
  }
});

test("/work approve exposes bridge failures without an approval success line", async () => {
  for (const [command, stepName, approved] of [
    ["/work approve exec-42 review", "review", true],
    ["/work approve exec-42 manual review --reject", "manual review", false],
  ]) {
    const result = await run(command, {
      "workflow.approve_gate": new Error("request workflow.approve_gate failed: permission denied"),
    });

    assert.deepEqual(result.calls, [["workflow.approve_gate", {
      execution_id: "exec-42",
      step_name: stepName,
      approved,
    }]]);
    assert.deepEqual(result.lines, [{
      kind: "error",
      text: "workflow approve failed: request workflow.approve_gate failed: permission denied",
    }]);
    assert.equal(result.lines.some((line) => line.kind === "info"), false);
  }
});
