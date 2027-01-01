// Bare /admin is a local, read-only alias for the governance overview.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const { BridgeRequestError } = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/bridge/wire.ts")).href
);

const LOCAL = {
  session: {
    id: "s-1",
    title: "local",
    model: "m-1",
    interaction_mode: "chat",
    message_count: 0,
    updated_at: 1,
    created_at: 1,
  },
  sandbox: { mode: "off", available: true },
  web: { mode: "off", available: true },
};

class FakeBridge extends EventEmitter {
  turnInFlight = false;
  calls = [];
  starts = 0;

  constructor(replies = {}) {
    super();
    this.replies = replies;
    this.initResult = LOCAL;
  }

  async ensureStarted() {
    this.starts += 1;
  }

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const reply = this.replies[method];
    if (typeof reply === "function") return reply(params);
    if (reply instanceof Error) throw reply;
    if (reply !== undefined) return reply;
    if (method === "send_message") return { response: "model turn", state: LOCAL };
    return {};
  }

  cancelTurn() {}
}

function makeHost(replies = {}) {
  const bridge = new FakeBridge(replies);
  const posted = [];
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  return {
    bridge,
    host,
    of(type) {
      return posted.filter((message) => message.type === type);
    },
    card() {
      return this.of("slashOutput").at(-1);
    },
    calls(method) {
      return bridge.calls.filter((call) => call.method === method);
    },
    assertNoAgentTurn() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
  };
}

const OVERVIEW = {
  ownership: {
    records: [{ resource_type: "dataset", resource_id: "d1", owner_id: "u1", tier: "project" }],
    count: 1,
  },
  quotas: {
    quotas: [{ project_id: "p1", resource_type: "dataset", resource_id: "d1", max_count: 5, warn_count: 4 }],
    count: 1,
  },
  audit: {
    rows: [{ timestamp: "2026-10-18T00:00:00Z", actor: "admin", action: "ownership.grant", detail: "d1" }],
    count: 1,
  },
};

const ADMIN_UNKNOWN_USAGE = 'admin: unknown subcommand "security" — use rag-stats | corpus-attrition; admin mutations are not supported in VS Code chat';

test("fresh bare /admin is claimed locally and renders one governance read without host startup or a model request", async () => {
  const ctx = makeHost({ get_governance_overview: OVERVIEW });
  await ctx.host.send("/admin", "a-model-that-is-not-selected");

  assert.equal(ctx.bridge.starts, 0, "the host must not pre-start the bridge for /admin");
  assert.deepEqual(ctx.bridge.calls, [
    { method: "get_governance_overview", params: {}, timeoutMs: 20_000 },
  ]);
  assert.equal(ctx.card().command, "/admin");
  assert.deepEqual(ctx.card().lines, [
    { kind: "info", text: "Ownership (1)" },
    { kind: "info", text: "  resource_type=dataset · resource_id=d1 · owner_id=u1 · tier=project" },
    { kind: "info", text: "Quotas (1)" },
    { kind: "info", text: "  project_id=p1 · resource_type=dataset · resource_id=d1 · max_count=5 · warn_count=4" },
    { kind: "info", text: "Recent audit (1)" },
    { kind: "info", text: "  timestamp=2026-10-18T00:00:00Z · actor=admin · action=ownership.grant · detail=d1" },
  ]);
  ctx.assertNoAgentTurn();
});

test("admin rag-stats renders relayed stats", async () => {
  const ctx = makeHost({
    "admin.rag_stats": { project_id: "p1", stats: { documents: 12, chunks: 48, nested: { ready: true } } },
  });
  await ctx.host.initialize();
  ctx.bridge.calls.length = 0;
  await ctx.host.send("/admin rag-stats p1");

  assert.deepEqual(ctx.bridge.calls, [
    { method: "admin.rag_stats", params: { project_id: "p1" }, timeoutMs: 15_000 },
  ]);
  assert.equal(ctx.card().command, "/admin rag-stats p1");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: 'rag/stats (p1):\n  documents 12\n  chunks 48\n  nested {"ready":true}',
  }]);
  ctx.assertNoAgentTurn();

  ctx.bridge.replies["admin.rag_stats"] = { project_id: null, stats: {} };
  await ctx.host.send("/admin rag-stats");
  assert.deepEqual(ctx.calls("admin.rag_stats").at(-1), {
    method: "admin.rag_stats", params: {}, timeoutMs: 15_000,
  });
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "rag/stats — empty" }]);
  ctx.assertNoAgentTurn();
});

test("admin corpus-attrition renders a project report", async () => {
  const ctx = makeHost({
    "admin.corpus_attrition": { project_id: "p1", report: { before: 20, after: 14, removed: 6 } },
  });
  await ctx.host.initialize();
  ctx.bridge.calls.length = 0;
  await ctx.host.send("/admin corpus-attrition");
  assert.deepEqual(ctx.bridge.calls, []);
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "usage: /admin corpus-attrition <project-id>" }]);

  await ctx.host.send("/admin corpus-attrition p1");
  assert.deepEqual(ctx.bridge.calls, [
    { method: "admin.corpus_attrition", params: { project_id: "p1" }, timeoutMs: 20_000 },
  ]);
  assert.equal(ctx.card().command, "/admin corpus-attrition p1");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "corpus-attrition for p1:\n  before 20\n  after 14\n  removed 6",
  }]);
  ctx.assertNoAgentTurn();

  ctx.bridge.replies["admin.corpus_attrition"] = new BridgeRequestError("Authentication failed", "/connect");
  await ctx.host.send("/admin corpus-attrition p1");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "admin: Authentication failed\n  → /connect" }]);
  ctx.assertNoAgentTurn();
});

test("unsupported /admin subcommands and missing project ids return usage without any request", async () => {
  for (const [command, text] of [
    ["/admin security label i1 a1 correct", ADMIN_UNKNOWN_USAGE],
    ["/admin corpus-attrition", "usage: /admin corpus-attrition <project-id>"],
  ]) {
    const ctx = makeHost();
    await ctx.host.initialize();
    ctx.bridge.calls.length = 0;
    await ctx.host.send(command);

    assert.deepEqual(ctx.bridge.calls, [], `${command} must not reach the bridge`);
    assert.equal(ctx.card().command, command);
    assert.deepEqual(ctx.card().lines, [{ kind: "error", text }]);
    ctx.assertNoAgentTurn();
  }
});

test("/admin renders a governance RPC failure as an error", async () => {
  const ctx = makeHost({ get_governance_overview: new BridgeRequestError("Authentication failed", "/connect") });
  await ctx.host.initialize();
  ctx.bridge.calls.length = 0;
  await ctx.host.send("/admin");

  assert.deepEqual(ctx.bridge.calls, [
    { method: "get_governance_overview", params: {}, timeoutMs: 20_000 },
  ]);
  assert.deepEqual(ctx.card().lines, [
    { kind: "error", text: "admin: Authentication failed\n  → /connect" },
  ]);
  ctx.assertNoAgentTurn();
});

test("native admin help describes the governance overview and both corpus reads", async () => {
  const ctx = makeHost({
    list_slash_commands: {
      commands: [{ name: "admin", help: "bridge help must not replace native help", category: "endpoint", subcommands: ["rag-stats"] }],
    },
  });
  await ctx.host.initialize();
  ctx.bridge.calls.length = 0;
  await ctx.host.send("/help admin");

  assert.deepEqual(ctx.bridge.calls, []);
  assert.equal(ctx.card().command, "/help admin");
  assert.match(ctx.card().lines[0].text, /read-only governance overview/);
  assert.match(ctx.card().lines[0].text, /rag-stats \[project-id\]/);
  assert.match(ctx.card().lines[0].text, /corpus-attrition <project-id>/);
  assert.match(ctx.card().lines[0].text, /admin mutations \(including security label\) remain unsupported/);
  assert.doesNotMatch(ctx.card().lines[0].text, /bridge help/);
  ctx.assertNoAgentTurn();
});

test("the parity row records the native reads and their remaining mutations", () => {
  const matrix = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
  const row = matrix.rows.find((candidate) => candidate.id === "slash:/admin");
  assert.equal(row.status, "partial");
  assert.equal(row.evidence, "vscode-extension/src/bridge/chat-verbs.ts");
  assert.match(row.note, /chat-admin-verb\.test\.mjs/);
  assert.match(row.note, /rag-stats/);
  assert.match(row.note, /corpus-attrition/);
  assert.match(row.note, /security label/);
  assert.match(row.note, /mutations.*remain unimplemented/);
  assert.equal(matrix.missing_max, 29);
  assert.ok(matrix.rows.filter((candidate) => candidate.status === "missing").length <= matrix.missing_max);
});
