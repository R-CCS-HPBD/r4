// F-16: `/work logs` reads the CLI's workflow log projection through the bridge.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-logs-"));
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
}

async function run(command, handlers = {}) {
  const posts = [];
  const bridge = new FakeBridge(handlers);
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.logs");
  return { calls, lines: card?.lines ?? [], posts };
}

test("/work logs sends execution, step and tail and prints the returned lines", async () => {
  const result = await run("/work logs ex-1 --step fit --tail 20", {
    "workflow.logs": {
      lines: [
        { kind: "info", text: "── fit  failed  2.8s" },
        { kind: "info", text: "   fit failed" },
        { kind: "info", text: "note: logs are best-effort" },
      ],
      notice: null,
    },
  });
  assert.deepEqual(result.calls, [["workflow.logs", { execution_id: "ex-1", step: "fit", tail: 20 }]]);
  assert.deepEqual(result.lines, [
    { kind: "info", text: "── fit  failed  2.8s" },
    { kind: "info", text: "   fit failed" },
    { kind: "info", text: "note: logs are best-effort" },
  ]);
});

test("/work logs defaults and flag order reach the RPC unchanged", async () => {
  const all = await run("/work logs ex-1", { "workflow.logs": { lines: [{ kind: "info", text: "── fit  running" }] } });
  assert.deepEqual(all.calls, [["workflow.logs", { execution_id: "ex-1" }]]);

  const filtered = await run("/work logs --tail 0 --step fit ex-1", {
    "workflow.logs": { lines: ["── fit  failed", "   all lines"] },
  });
  assert.deepEqual(filtered.calls, [["workflow.logs", { execution_id: "ex-1", step: "fit", tail: 0 }]]);
});

test("/work logs prints the empty-log notice", async () => {
  const result = await run("/work logs ex-empty", {
    "workflow.logs": { lines: [], notice: "No logs recorded for this execution." },
  });
  assert.deepEqual(result.lines, [{ kind: "info", text: "No logs recorded for this execution." }]);
});

test("/work logs makes unknown steps and transport failures visible", async () => {
  const unknown = await run("/work logs ex-1 --step missing", {
    "workflow.logs": () => { throw new Error("Unknown step: missing"); },
  });
  assert.deepEqual(unknown.lines, [{ kind: "error", text: "workflow logs failed: Unknown step: missing" }]);

  const transport = await run("/work logs ex-1", {
    "workflow.logs": new Error("request workflow.logs timed out after 30000ms"),
  });
  assert.deepEqual(transport.lines, [{ kind: "error", text: "workflow logs failed: request workflow.logs timed out after 30000ms" }]);
});

test("/work logs validates its arguments without calling the bridge", async () => {
  for (const [command, message] of [
    ["/work logs", "usage: /work logs <execution> [--step NAME] [--tail N]"],
    ["/work logs ex-1 --step", "usage: /work logs <execution> [--step NAME] [--tail N]"],
    ["/work logs ex-1 --tail nope", "--tail must be a non-negative integer"],
    ["/work logs ex-1 --tail -1", "--tail must be a non-negative integer"],
    ["/work logs ex-1 extra", "usage: /work logs <execution> [--step NAME] [--tail N]"],
  ]) {
    const result = await run(command);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(result.lines, [{ kind: "error", text: message }]);
  }
});
