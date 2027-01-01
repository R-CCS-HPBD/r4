// F-16: `/work export` uses the companion's verified, non-overwriting export.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-work-export-"));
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
const EXPORT_RESULT = {
  ok: true,
  workflow_name: "demo",
  path: "/tmp/r4-exports/demo.zip",
  files: 7,
  excluded: 2,
};
const EXPORT_USAGE = "usage: /work export NAME[@VERSION] [--dest-dir DIR]";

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
  const calls = bridge.calls.filter(([method]) => method === "workflow.export");
  return { calls, lines: card?.lines ?? [] };
}

test("/work export sends the workflow name and reports the archive path and manifest counts", async () => {
  const result = await run("/work export demo", { "workflow.export": EXPORT_RESULT });

  assert.deepEqual(result.calls, [["workflow.export", { workflow_name: "demo" }]]);
  assert.deepEqual(result.lines, [{
    kind: "info",
    text: "workflow exported: /tmp/r4-exports/demo.zip\nfiles: 7 · excluded: 2",
  }]);
});

test("/work export parses NAME@VERSION into separate bridge parameters", async () => {
  const result = await run("/work export demo@1.2.0", {
    "workflow.export": { ...EXPORT_RESULT, path: "/tmp/r4-exports/demo-1.2.0.zip", files: 4, excluded: 0 },
  });

  assert.deepEqual(result.calls, [["workflow.export", { workflow_name: "demo", version: "1.2.0" }]]);
  assert.match(result.lines[0].text, /\/tmp\/r4-exports\/demo-1\.2\.0\.zip/);
  assert.match(result.lines[0].text, /files: 4 · excluded: 0/);
});

test("/work export forwards --dest-dir without interpreting the destination", async () => {
  const result = await run("/work export demo@1.2.0 --dest-dir /tmp/r4-exports", { "workflow.export": EXPORT_RESULT });

  assert.deepEqual(result.calls, [[
    "workflow.export",
    { workflow_name: "demo", version: "1.2.0", dest_dir: "/tmp/r4-exports" },
  ]]);
});

test("missing names and malformed export options print usage without a request", async () => {
  for (const command of [
    "/work export",
    "/work export demo extra",
    "/work export @1.2.0",
    "/work export demo@",
    "/work export demo@1.2.0@2.0.0",
    "/work export demo --dest-dir",
    "/work export demo --dest-dir --other",
    "/work export demo --unknown /tmp/r4-exports",
    "/work export demo --dest-dir /tmp/r4-exports extra",
  ]) {
    const result = await run(command, { "workflow.export": EXPORT_RESULT });
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: EXPORT_USAGE }], command);
  }
});

test("a bridge export failure is rendered without claiming an archive was saved", async () => {
  const result = await run("/work export demo", {
    "workflow.export": new Error("request workflow.export failed: destination is not writable"),
  });

  assert.deepEqual(result.calls, [["workflow.export", { workflow_name: "demo" }]]);
  assert.deepEqual(result.lines, [{
    kind: "error",
    text: "workflow export failed: request workflow.export failed: destination is not writable",
  }]);
});
