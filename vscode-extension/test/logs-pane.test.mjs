// The System tab's session log slice uses the existing companion bridge, never a turn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vscodeStubUrl = pathToFileURL(path.join(rootDir, "test", "vscode-stub.cjs")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: vscodeStubUrl, shortCircuit: true };
    if (specifier.startsWith(".") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}/index.ts`, context);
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

const { R4AgentViewProvider } = await import(pathToFileURL(path.join(rootDir, "src", "agent-view.ts")).href);
const systemTabSource = readFileSync(path.join(rootDir, "webview-ui", "src", "components", "SystemTab.tsx"), "utf8");

function makeContext(logReply) {
  const bridgeCalls = [];
  const acpCalls = [];
  const posted = [];
  const bridge = {
    initResult: {},
    turnInFlight: false,
    async ensureStarted() {},
    async reconnect() {},
    async request(method, params = {}, timeoutMs) {
      bridgeCalls.push({ method, params, timeoutMs });
      if (method !== "get_event_log") return {};
      if (logReply instanceof Error) throw logReply;
      return logReply;
    },
    on() {},
    off() {},
    respondApproval() {},
    respondAskUser() {},
    cancelTurn() {},
    async shutdown() {},
  };
  const client = {
    async request(method, params = {}) {
      acpCalls.push({ method, params });
      if (method === "skills/list") return { skills: [{ name: "skill", active: true }], session_bound: true };
      if (method === "commands/list") return { commands: [{ name: "logs", help: "Session events", category: "session" }] };
      if (method === "mcp/servers") return { servers: [{ name: "server", server_id: "srv" }] };
      if (method === "mcp/tools") return { tools: [{ name: "tool", server: "srv" }] };
      return {};
    },
  };
  const provider = new R4AgentViewProvider(
    () => { throw new Error("the ACP supervisor must not start for an existing client"); },
    () => undefined,
    async () => undefined,
  );
  provider.client = client;
  provider.bridge = bridge;
  provider.viewedSessionId = "session-1";
  provider.view = { webview: { postMessage: (message) => posted.push(message) } };
  return { provider, bridgeCalls, acpCalls, posted };
}

async function refresh(context) {
  await context.provider.refreshSystem();
  return context.posted.findLast((message) => message.type === "systemState");
}

function assertNoAgentTurn(context) {
  const methods = [...context.bridgeCalls, ...context.acpCalls].map((call) => call.method);
  assert.equal(methods.some((method) => ["send_message", "session/new", "sessions/new", "chat"].includes(method)), false);
}

function assertOtherSlices(state) {
  assert.equal(state.skills.length, 1);
  assert.equal(state.commands.length, 1);
  assert.equal(state.mcpServers.length, 1);
  assert.equal(state.mcpTools.length, 1);
}

test('the system log pane refreshes and renders bridge events', async () => {
  const events = [
    { id: 1, timestamp: "2026-12-27T10:00:00Z", event_type: "info", message: "first event" },
    { id: 2, timestamp: "2026-12-27T10:00:01Z", event_type: "warning", message: "second event" },
  ];
  const context = makeContext({ session_id: "session-1", events });

  const state = await refresh(context);

  assert.deepEqual(state.logs, events, "the bridge's oldest-first order is preserved");
  assert.deepEqual(context.bridgeCalls, [
    { method: "get_event_log", params: { limit: 200 }, timeoutMs: 30_000 },
    { method: "get_backend_dashboard", params: {}, timeoutMs: 30_000 },
  ]);
  assert.equal(state.errors.logs, undefined);
  assertOtherSlices(state);
  assertNoAgentTurn(context);
  assert.match(systemTabSource, /Session logs/);
  assert.match(systemTabSource, /Refresh session logs/);
  assert.match(systemTabSource, /event\.timestamp/);
  assert.match(systemTabSource, /event\.event_type/);
  assert.match(systemTabSource, /event\.message/);
});

test("the system log pane has an explicit empty state without an agent turn", async () => {
  const context = makeContext({ session_id: "session-1", events: [] });

  const state = await refresh(context);

  assert.deepEqual(state.logs, []);
  assert.equal(state.errors.logs, undefined);
  assertOtherSlices(state);
  assertNoAgentTurn(context);
  assert.match(systemTabSource, /No session events yet/);
});

test("a failed log refresh is local to the card and preserves other system data", async () => {
  const context = makeContext(new Error("event database is unavailable"));

  const state = await refresh(context);

  assert.equal(state.errors.logs, "event database is unavailable");
  assert.equal(state.logs, undefined, "a failed read does not fabricate a new empty log");
  assertOtherSlices(state);
  assertNoAgentTurn(context);
  assert.match(systemTabSource, /system\.errors\.logs/);
  assert.match(systemTabSource, /system\.logs\.length > 0/);
});
