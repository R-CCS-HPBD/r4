// F-16: `/work executions` reads one bounded workflow execution page.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-executions-"));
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
  on() { return this; }
}

async function run(command, handlers = {}) {
  const posts = [];
  const bridge = new FakeBridge(handlers);
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.executions.list");
  return { calls, lines: card?.lines ?? [], posts };
}

test("workflow executions lists one bounded page", async () => {
  const result = await run("/work executions --status running --limit 2 --cursor cursor-1", {
    "workflow.executions.list": {
      status: "ok",
      count: 2,
      executions: [
        {
          execution_id: "exec-123",
          workflow_name: "alignment",
          status: "running",
          submitted_at: 1700000000,
          started_at: 1700000001,
          finished_at: null,
        },
        {
          execution_id: "exec-789",
          workflow_name: "report",
          status: "failed",
          submitted_at: 1700000200,
          started_at: 1700000201,
          finished_at: 1700000202,
        },
      ],
      next_cursor: "cursor-2",
    },
  });

  assert.deepEqual(result.calls, [[
    "workflow.executions.list",
    { status: "running", limit: 2, cursor: "cursor-1" },
    30_000,
  ]]);
  assert.deepEqual(result.lines, [{
    kind: "info",
    text: [
      "workflow executions (2)",
      "exec-123 · alignment · running",
      "  submitted_at: 1700000000 · started_at: 1700000001 · finished_at: -",
      "exec-789 · report · failed",
      "  submitted_at: 1700000200 · started_at: 1700000201 · finished_at: 1700000202",
      "next_cursor: cursor-2",
    ].join("\n"),
  }]);
});

test("workflow executions renders an empty page with the bounded default", async () => {
  const result = await run("/work executions", {
    "workflow.executions.list": { status: "ok", count: 0, executions: [], next_cursor: null },
  });

  assert.deepEqual(result.calls, [["workflow.executions.list", { limit: 50 }, 30_000]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "No executions found." }]);
});

test("workflow executions preserves a bridge failure without inventing rows", async () => {
  const result = await run("/work executions --limit 1", {
    "workflow.executions.list": new Error("request workflow.executions.list failed: permission denied"),
  });

  assert.deepEqual(result.calls, [["workflow.executions.list", { limit: 1 }, 30_000]]);
  assert.deepEqual(result.lines, [{
    kind: "error",
    text: "workflow executions failed: request workflow.executions.list failed: permission denied",
  }]);
});

test("workflow executions rejects invalid limits and positional arguments before an RPC", async () => {
  for (const command of [
    "/work executions --limit 0",
    "/work executions --limit 101",
    "/work executions --limit 501",
    "/work executions --limit nope",
    "/work executions --limit 1.5",
    "/work executions --limit -1",
    "/work executions --limit",
    "/work executions unexpected",
    "/work executions --status running extra",
    "/work executions --unknown value",
  ]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.equal(result.lines[0]?.kind, "error", command);
  }
});
