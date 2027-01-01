// Native /mcp enable and disable controls use the existing bridge RPC and
// the console's shared toggle reply renderer, never a companion turn.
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

const MCP_CATALOG_ROW = {
  name: "mcp",
  help: "MCP server management",
  category: "tools",
  takesArgs: true,
  subcommands: ["list", "health", "tools", "connect", "status", "register"],
};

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
    if (method === "list_slash_commands") return { commands: [MCP_CATALOG_ROW] };
    if (method === "list_skills") return { skills: [] };
    if (method === "list_mcp_servers") return { servers: [] };
    if (method === "get_session_changes") return { changes: [] };
    if (method === "dispatch_slash_command") {
      return { output: [{ kind: "info", text: `forwarded ${params.command}` }] };
    }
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

test("/mcp enable and disable each make one native toggle request", async () => {
  for (const enabled of [true, false]) {
    const verb = enabled ? "enable" : "disable";
    const ctx = makeHost({
      set_mcp_server_enabled: {
        servers: [],
        applied: true,
        exposure: enabled
          ? { proxy: { state: "running" }, registration: { state: "registered" } }
          : undefined,
      },
    });
    await ctx.host.initialize();
    await ctx.send(`/mcp ${verb} alpha`);

    assert.deepEqual(ctx.calls("set_mcp_server_enabled").map((call) => call.params), [
      { name: "alpha", enabled },
    ]);
    const expected = enabled
      ? "alpha enabled · proxy running · registration registered"
      : "alpha disabled";
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: expected }]);
    ctx.assertNoAgentTurn();
  }
});

test("/mcp toggle renders the shared refusal text", async () => {
  const ctx = makeHost({
    set_mcp_server_enabled: {
      servers: [],
      applied: false,
      reason: "no user-config entry named 'alpha'",
    },
  });
  await ctx.host.initialize();
  await ctx.send("/mcp disable alpha");

  assert.deepEqual(ctx.card().lines, [
    { kind: "info", text: "alpha not changed: no user-config entry named 'alpha'" },
  ]);
  assert.equal(ctx.calls("set_mcp_server_enabled").length, 1);
  ctx.assertNoAgentTurn();
});

test("unrelated /mcp argument forms still forward to the companion", async () => {
  const ctx = makeHost();
  await ctx.host.initialize();
  await ctx.send("/mcp connect alpha");

  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "forwarded /mcp connect alpha" }]);
  assert.deepEqual(ctx.calls("dispatch_slash_command").map((call) => call.params), [
    { command: "/mcp connect alpha" },
  ]);
  assert.deepEqual(ctx.calls("set_mcp_server_enabled"), []);
  assert.deepEqual(ctx.calls("send_message"), []);
});

test("missing or extra toggle arguments print usage without RPCs or agent turns", async () => {
  const ctx = makeHost();
  await ctx.host.initialize();
  for (const verb of ["enable", "disable"]) {
    for (const suffix of ["", " alpha extra"]) {
      await ctx.send(`/mcp ${verb}${suffix}`);
      assert.deepEqual(ctx.card().lines, [
        { kind: "info", text: `usage: /mcp ${verb} <server>` },
      ]);
      ctx.assertNoAgentTurn();
    }
  }
  assert.deepEqual(ctx.calls("set_mcp_server_enabled"), []);
});

test("toggle RPC failures become ordinary error cards", async () => {
  for (const verb of ["enable", "disable"]) {
    const ctx = makeHost({ set_mcp_server_enabled: new Error("toggle unavailable") });
    await ctx.host.initialize();
    await ctx.send(`/mcp ${verb} alpha`);

    assert.deepEqual(ctx.card().lines, [
      { kind: "error", text: `mcp ${verb}: toggle unavailable` },
    ]);
    assert.equal(ctx.calls("set_mcp_server_enabled").length, 1);
    ctx.assertNoAgentTurn();
  }
});
