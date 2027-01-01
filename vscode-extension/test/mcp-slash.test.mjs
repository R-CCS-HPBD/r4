// Bare /mcp and its native read forms are local; other argument-bearing forms
// belong to the companion (slash_catalog.manifest.json: bare-local-args-forward).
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
const { HOST_VERBS } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);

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
const MCP_CATALOG_ROW = {
  name: "mcp",
  help: "MCP server management",
  category: "tools",
  takesArgs: true,
  subcommands: ["list", "health", "tools", "connect", "status", "register"],
};

class FakeBridge extends EventEmitter {
  turnInFlight = false;
  calls = [];

  constructor(replies = {}) {
    super();
    this.replies = replies;
    this.initResult = LOCAL;
  }

  async ensureStarted() {}

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const reply = this.replies[method];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(params);
    if (reply !== undefined) return reply;
    if (method === "list_slash_commands") return { commands: [MCP_CATALOG_ROW] };
    if (method === "dispatch_slash_command") {
      return { handled: true, output: [{ text: `forwarded ${params.command}` }] };
    }
    return {};
  }
}

function makeHost(replies = {}) {
  const bridge = new FakeBridge(replies);
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message));
  return {
    bridge,
    host,
    posts,
    card() {
      return posts.filter((message) => message.type === "slashOutput").at(-1);
    },
    calls(method) {
      return bridge.calls.filter((call) => call.method === method);
    },
    assertNoAgentTurn() {
      assert.equal(this.calls("send_message").length, 0);
      assert.equal(this.calls("confirm_plan").length, 0);
    },
  };
}

const HEALTH = {
  server: "alpha",
  server_id: "srv-alpha",
  url: "https://mcp.invalid/alpha",
  healthy: true,
  status: "healthy",
  registry_status: "registered",
  source: "registry",
  checked_at: "2026-10-18T00:00:00+00:00",
};

test("bare /mcp renders inventory, health, declared-only rows, and probe errors", async () => {
  const ctx = makeHost({
    list_mcp_servers: {
      servers: [
        {
          name: "alpha",
          server_id: "srv-alpha",
          status: "registered",
          source: "registry",
          agent_visible: true,
          url: HEALTH.url,
          description: "Alpha tools",
        },
        {
          name: "declared",
          status: "declared",
          source: "user-config:settings",
          agent_visible: false,
          type: "stdio",
          enabled: false,
          hint: "register it",
        },
        {
          name: "down",
          server_id: "srv-down",
          status: "unavailable",
          source: "registry",
          agent_visible: true,
        },
      ],
    },
    mcp_server_health: ({ server_id }) => {
      if (server_id === "srv-down") throw new Error("probe timed out");
      return HEALTH;
    },
  });
  await ctx.host.initialize();
  await ctx.host.send("/mcp");

  assert.deepEqual(ctx.card().lines, [
    { kind: "info", text: "MCP servers (3):" },
    { kind: "info", text: "  alpha — registered · registry · agent visible" },
    { kind: "info", text: `    ${HEALTH.url}` },
    { kind: "info", text: "    Alpha tools" },
    { kind: "info", text: `    health: healthy · status: healthy · registry: registered · checked: ${HEALTH.checked_at}` },
    { kind: "info", text: "  declared — declared · user-config:settings · declared only · stdio · disabled" },
    { kind: "info", text: "    register it" },
    { kind: "info", text: "    health: unavailable — declared-only server has no server_id" },
    { kind: "info", text: "  down — unavailable · registry · agent visible" },
    { kind: "error", text: "    health: unavailable — probe timed out" },
  ]);
  assert.deepEqual(ctx.calls("mcp_server_health").map((call) => call.params), [
    { server_id: "srv-alpha" },
    { server_id: "srv-down" },
  ]);
  assert.equal(ctx.calls("list_mcp_tools").length, 0);
  assert.equal(ctx.calls("dispatch_slash_command").length, 0);
  assert.doesNotMatch(ctx.card().lines.map((line) => line.text).join("\n"), /latency|tool count|tools:/i);
  ctx.assertNoAgentTurn();
});

test("bare /mcp renders an honest empty inventory", async () => {
  const ctx = makeHost({ list_mcp_servers: { servers: [] } });
  await ctx.host.initialize();
  await ctx.host.send("/mcp");

  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "MCP: no servers registered on this gateway or declared locally" }]);
  assert.equal(ctx.calls("mcp_server_health").length, 0);
  assert.equal(ctx.calls("list_mcp_tools").length, 0);
  ctx.assertNoAgentTurn();
});

test("non-native /mcp forms with arguments reach the companion unchanged", async () => {
  const ctx = makeHost();
  await ctx.host.initialize();
  const catalog = ctx.posts.filter((message) => message.type === "slashCatalog").at(-1);
  assert.ok(catalog.commands.some((command) => command.name === "mcp"));
  assert.equal(HOST_VERBS.some((command) => command.name === "mcp"), false);

  for (const line of [
    "/mcp list",
    "/mcp connect alpha",
    "/mcp status",
    "/mcp register alpha",
    "/mcp something else",
  ]) {
    await ctx.host.send(line);
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: `forwarded ${line}` }]);
  }
  assert.deepEqual(ctx.calls("dispatch_slash_command").map((call) => call.params), [
    { command: "/mcp list" },
    { command: "/mcp connect alpha" },
    { command: "/mcp status" },
    { command: "/mcp register alpha" },
    { command: "/mcp something else" },
  ]);
  assert.equal(ctx.calls("list_mcp_servers").length, 0);
  assert.equal(ctx.calls("mcp_server_health").length, 0);
  assert.equal(ctx.calls("list_mcp_tools").length, 0);
  ctx.assertNoAgentTurn();
});

test("inventory RPC failures are shown as errors, not an empty inventory", async () => {
  const ctx = makeHost({ list_mcp_servers: new Error("MCP registry unavailable") });
  await ctx.host.initialize();
  await ctx.host.send("/mcp");

  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp: MCP registry unavailable" }]);
  assert.equal(ctx.calls("mcp_server_health").length, 0);
  ctx.assertNoAgentTurn();
});

test("malformed inventory replies are errors rather than a fake empty state", async () => {
  const ctx = makeHost({ list_mcp_servers: {} });
  await ctx.host.initialize();
  await ctx.host.send("/mcp");

  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "mcp: the bridge sent no MCP server rows" }]);
  ctx.assertNoAgentTurn();
});
