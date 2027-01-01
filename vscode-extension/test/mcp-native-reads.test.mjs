// Native /mcp health and /mcp tools reads use companion RPCs, not agent turns.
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
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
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

function makeHost(replies = {}) {
  const requests = [];
  const outputs = [];
  const bridge = new EventEmitter();
  bridge.sessionId = "session-test";
  bridge.ensureStarted = async () => {};
  bridge.request = async (method, params = {}) => {
    requests.push({ method, params });
    const reply = replies[method];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(params);
    if (method === "get_config") return { session_id: "session-test" };
    if (method === "list_sessions") return { sessions: [] };
    if (method === "list_models") return { models: [], current: "" };
    if (method === "list_slash_commands") return { commands: [] };
    if (method === "list_skills") return { skills: [] };
    if (method === "list_mcp_servers") return { servers: [] };
    if (method === "get_session_changes") return { changes: [] };
    return reply ?? {};
  };
  const host = new BridgeAgentHost(bridge, (message) => outputs.push(message));
  return {
    host,
    async send(line) {
      outputs.length = 0;
      await host.send(line);
    },
    calls(method) {
      return requests.filter((request) => request.method === method);
    },
    card() {
      const cards = outputs.filter((message) => message.type === "slashOutput");
      assert.equal(cards.length, 1, JSON.stringify(outputs));
      return cards[0];
    },
    assertNoAgentTurn() {
      assert.deepEqual(this.calls("send_message"), []);
      assert.deepEqual(this.calls("dispatch_slash_command"), []);
    },
  };
}

test("/mcp health renders the returned health without an agent turn", async () => {
  const ctx = makeHost({
    mcp_server_health: () => ({
      server: "alpha",
      server_id: "srv-1",
      url: "https://mcp.invalid/health",
      healthy: true,
      status: "healthy",
      registry_status: "registered",
      source: "probe",
      checked_at: "2026-01-02T03:04:05Z",
    }),
  });
  await ctx.host.initialize();
  await ctx.send("/mcp health alpha");

  assert.deepEqual(ctx.calls("mcp_server_health").map((call) => call.params), [{ server_id: "alpha" }]);
  assert.equal(ctx.card().lines[0].text, [
    "✓ alpha — healthy",
    "  status: healthy",
    "  server_id: srv-1",
    "  registry: registered",
    "  source: probe",
    "  url: https://mcp.invalid/health",
    "  checked: 2026-01-02T03:04:05Z",
  ].join("\n"));
  assert.deepEqual(ctx.calls("list_mcp_servers"), []);
  ctx.assertNoAgentTurn();
});

test("/mcp health reports RPC failures without an agent turn", async () => {
  const ctx = makeHost({ mcp_server_health: new Error("health probe unavailable") });
  await ctx.host.initialize();
  await ctx.send("/mcp health alpha");

  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp health: health probe unavailable" }]);
  assert.equal(ctx.calls("mcp_server_health").length, 1);
  ctx.assertNoAgentTurn();
});

test("/mcp tools renders bounded names and descriptions without an agent turn", async () => {
  const tools = Array.from({ length: 51 }, (_, index) => ({
    name: index === 0 ? ` ${"n".repeat(130)}\n` : `tool-${index}`,
    description: index === 0 ? ` ${"d".repeat(250)}\n` : `description ${index}`,
    server: "alpha",
    input_schema: {},
  }));
  const ctx = makeHost({ list_mcp_tools: () => ({ tools }) });
  await ctx.host.initialize();
  await ctx.send("/mcp tools alpha");

  assert.deepEqual(ctx.calls("list_mcp_tools").map((call) => call.params), [{ server: "alpha" }]);
  const text = ctx.card().lines[0].text;
  const lines = text.split("\n");
  assert.equal(lines[0], "MCP tools for alpha (51):");
  assert.equal(lines[1], `  • ${"n".repeat(119)}… — ${"d".repeat(239)}…`);
  assert.equal(lines.at(-1), "  … 1 more tools not shown");
  assert.equal(lines.length, 52);
  assert.equal(text.includes("tool-50"), false);
  ctx.assertNoAgentTurn();
});

test("/mcp tools reports empty and malformed replies honestly", async (t) => {
  await t.test("empty", async () => {
    const ctx = makeHost({ list_mcp_tools: { tools: [] } });
    await ctx.host.initialize();
    await ctx.send("/mcp tools alpha");
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "MCP tools for alpha: none" }]);
    ctx.assertNoAgentTurn();
  });
  await t.test("missing rows", async () => {
    const ctx = makeHost({ list_mcp_tools: {} });
    await ctx.host.initialize();
    await ctx.send("/mcp tools alpha");
    assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp tools: the bridge sent no MCP tool rows" }]);
    ctx.assertNoAgentTurn();
  });
  await t.test("malformed row", async () => {
    const ctx = makeHost({ list_mcp_tools: { tools: [{ description: "nameless" }] } });
    await ctx.host.initialize();
    await ctx.send("/mcp tools alpha");
    assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp tools: the bridge sent a malformed MCP tool row" }]);
    ctx.assertNoAgentTurn();
  });
});

test("/mcp tools reports RPC failures without an agent turn", async () => {
  const ctx = makeHost({ list_mcp_tools: new Error("tool registry unavailable") });
  await ctx.host.initialize();
  await ctx.send("/mcp tools alpha");

  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp tools: tool registry unavailable" }]);
  assert.equal(ctx.calls("list_mcp_tools").length, 1);
  ctx.assertNoAgentTurn();
});

test("missing native-read arguments print usage without RPCs or agent turns", async () => {
  const ctx = makeHost();
  await ctx.host.initialize();
  for (const [command, usage] of [
    ["/mcp health", "usage: /mcp health <server>"],
    ["/mcp tools", "usage: /mcp tools <server>"],
  ]) {
    await ctx.send(command);
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: usage }]);
    ctx.assertNoAgentTurn();
  }
  assert.deepEqual(ctx.calls("mcp_server_health"), []);
  assert.deepEqual(ctx.calls("list_mcp_tools"), []);
});
