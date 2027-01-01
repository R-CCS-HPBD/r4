// F-16: native team changelog reads through the /teamup chat alias.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-teamup-logs-"));
const bundle = path.join(outDir, "host.cjs");
const localEsbuild = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
const buildArgs = ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`];
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, buildArgs, { cwd: rootDir, stdio: "pipe" });
} else {
  execFileSync("bun", ["build", ...buildArgs], { cwd: rootDir, stdio: "pipe" });
}
const { BridgeAgentHost } = createRequire(import.meta.url)(bundle);
test.after(() => rmSync(outDir, { recursive: true, force: true }));

const SESSION = {
  id: "s-1",
  name: "One",
  interaction_mode: "chat",
  venue: "local",
  web_access: { mode: "none", domains: [], source: "prompt" },
};

class FakeBridge extends EventEmitter {
  constructor(handlers) {
    super();
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.handlers = { list_sessions: () => ({ sessions: [] }), ...handlers };
  }

  get turnInFlight() {
    return false;
  }

  async ensureStarted() {}
  async reconnect() {}

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return typeof handler === "function" ? await handler(params, this) : handler ?? {};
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

test("/teamup logs uses the default limit and renders changelog entries verbatim", async () => {
  const entries = ["2026-01-01 [pm] keep  two spaces", "  indented entry  "];
  const result = await run("/teamup logs team-7", { "teamup.logs": { entries } });
  assert.deepEqual(result.calls, [{ method: "teamup.logs", params: { session_id: "team-7", limit: 12 }, timeoutMs: 30_000 }]);
  assert.deepEqual(result.lines, [{ kind: "info", text: `teamup logs team-7 (latest 2):\n${entries.join("\n")}` }]);
});

test("/teamup logs forwards an explicit positive bounded limit", async () => {
  const result = await run("/teamup logs team-7 7", { "teamup.logs": { entries: ["seven"] } });
  assert.deepEqual(result.calls, [{ method: "teamup.logs", params: { session_id: "team-7", limit: 7 }, timeoutMs: 30_000 }]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "teamup logs team-7 (latest 1):\nseven" }]);
});

test("/teamup logs rejects missing and invalid arguments without an RPC", async () => {
  for (const command of [
    "/teamup logs",
    "/teamup logs team-7 0",
    "/teamup logs team-7 -1",
    "/teamup logs team-7 nope",
    "/teamup logs team-7 1.5",
    "/teamup logs team-7 201",
    "/teamup logs team-7 2 extra",
  ]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /teamup logs <session-id> [limit]" }], command);
  }
});

test("/teamup logs reports RPC failures as an error card", async () => {
  const result = await run("/teamup logs team-7", { "teamup.logs": new Error("changelog unavailable") });
  assert.deepEqual(result.calls, [{ method: "teamup.logs", params: { session_id: "team-7", limit: 12 }, timeoutMs: 30_000 }]);
  assert.deepEqual(result.lines, [{ kind: "error", text: "teamup.logs failed: changelog unavailable" }]);
});
