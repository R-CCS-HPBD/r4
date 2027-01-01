// F-16: `/work delete` confirms before using the workflow deletion bridge RPC.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-work-delete-"));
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
const DELETE_RESULT = {
  status: "ok",
  workflow_name: "demo",
  version: "1.2.0",
  removed: 1,
  versions: ["1.2.0"],
  files_deferred: 0,
  message: "Workflow 'demo' version 1.2.0 deleted",
};

class FakeBridge extends EventEmitter {
  constructor(handlers, events) {
    super();
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.events = events;
    this.handlers = { list_sessions: () => ({ sessions: [] }), ...handlers };
  }
  get turnInFlight() { return false; }
  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}) {
    this.calls.push([method, params]);
    if (method === "workflow.delete") this.events.push("rpc");
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return typeof handler === "function" ? await handler(params, this) : (handler ?? {});
  }
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
  on() { return this; }
}

async function run(command, handlers = {}, confirmation = async () => true) {
  const posts = [];
  const events = [];
  const bridge = new FakeBridge(handlers, events);
  const confirmations = [];
  const hooks = confirmation
    ? {
        confirm: async (message, action) => {
          confirmations.push([message, action]);
          events.push("confirm");
          return confirmation(message, action);
        },
      }
    : {};
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), hooks);
  await host.initialize();
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.delete");
  return { calls, confirmations, events, lines: card?.lines ?? [], posts };
}

test("/work delete confirms, sends the parsed name and version, and prints the result", async () => {
  const result = await run("/work delete demo@1.2.0", { "workflow.delete": DELETE_RESULT });

  assert.deepEqual(result.confirmations, [["Delete version 1.2.0 of workflow 'demo'?", "Delete"]]);
  assert.deepEqual(result.events, ["confirm", "rpc"]);
  assert.deepEqual(result.calls, [["workflow.delete", { workflow_name: "demo", version: "1.2.0" }]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: DELETE_RESULT.message }]);
});

test("/work delete without a version deletes every version only after confirmation", async () => {
  const result = await run("/work delete demo", {
    "workflow.delete": { ...DELETE_RESULT, version: null, message: "Workflow 'demo' deleted" },
  });

  assert.deepEqual(result.confirmations, [["Delete workflow 'demo' (every version)?", "Delete"]]);
  assert.deepEqual(result.calls, [["workflow.delete", { workflow_name: "demo" }]]);
  assert.equal(result.lines[0].text, "Workflow 'demo' deleted");
});

test("cancelling confirmation sends no deletion RPC and reports a non-destructive notice", async () => {
  const result = await run("/work delete demo@1.2.0", { "workflow.delete": DELETE_RESULT }, async () => false);

  assert.equal(result.confirmations.length, 1);
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.events, ["confirm"]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "workflow delete cancelled; nothing was deleted" }]);
});

test("a host without a confirmation hook fails closed", async () => {
  const result = await run("/work delete demo", { "workflow.delete": DELETE_RESULT }, null);

  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.lines, [{ kind: "info", text: "workflow delete cancelled; nothing was deleted" }]);
});

test("malformed delete references print usage without confirmation or RPC", async () => {
  for (const command of [
    "/work delete",
    "/work delete demo extra",
    "/work delete @1.2.0",
    "/work delete demo@",
    "/work delete demo@1.2.0@2.0.0",
  ]) {
    const result = await run(command, { "workflow.delete": DELETE_RESULT });
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.confirmations, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /work delete NAME[@VERSION]" }], command);
  }
});

test("a deletion failure is rendered without claiming success", async () => {
  const result = await run("/work delete demo", {
    "workflow.delete": new Error("request workflow.delete failed: permission denied"),
  });

  assert.deepEqual(result.calls, [["workflow.delete", { workflow_name: "demo" }]]);
  assert.deepEqual(result.lines, [{ kind: "error", text: "workflow delete failed: request workflow.delete failed: permission denied" }]);
});
