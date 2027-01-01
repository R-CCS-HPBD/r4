// The System overview uses the existing companion bridge and never starts a turn.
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
    if (specifier.startsWith("file:") && specifier.endsWith(".ts")) {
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

// Load the real reducer without a package install. Only the React provider and
// its side-effect imports are replaced; all systemState reduction is production code.
let storeSource = readFileSync(path.join(rootDir, "webview-ui", "src", "state", "store.tsx"), "utf8");
storeSource = storeSource
  .replace(/import \{[\s\S]*?\} from 'react';/, "const createContext = () => ({}); const useContext = () => null; const useEffect = () => {}; const useReducer = () => [initialState, () => {}];")
  .replace("import { subscribe } from '@/lib/acp-bridge';", "const subscribe = () => () => {};")
  .replace("import { stripThinking } from '@/lib/text';", "const stripThinking = (value) => value;")
  .replace("import { requestReady } from '@/lib/actions';", "const requestReady = () => {};")
  .replace("import { createStreamDeltaDispatcher } from './delta-batcher';", "const createStreamDeltaDispatcher = (dispatch) => dispatch;")
  .replace("import { initialAsks, reduceAsks, type AsksSlice } from './asks';", "const initialAsks = {}; const reduceAsks = (state) => state;")
  .replace("import { initialExtras, reduceExtras, type ExtrasSlice } from './extras';", "const initialExtras = {}; const reduceExtras = (state) => state;")
  .replace("<AppContext.Provider value={{ state, dispatch }}>{children}</AppContext.Provider>", "null");
const storeUrl = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(storeSource, { mode: "transform" })).toString("base64")}`;
const { applyEventForTest, initialStateForTest } = await import(storeUrl);

function makeContext(dashboardReply, logReply = { session_id: "session-1", events: [] }) {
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
      if (method === "get_event_log") {
        if (logReply instanceof Error) throw logReply;
        return logReply;
      }
      if (method === "get_backend_dashboard") {
        if (dashboardReply instanceof Error) throw dashboardReply;
        return dashboardReply;
      }
      return {};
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
  assert.equal(methods.includes("session/prompt"), false);
  assert.equal(methods.some((method) => ["send_message", "session/new", "sessions/new", "chat"].includes(method)), false);
}

function assertOtherSlices(state) {
  assert.equal(state.skills.length, 1);
  assert.equal(state.commands.length, 1);
  assert.equal(state.mcpServers.length, 1);
  assert.equal(state.mcpTools.length, 1);
}

function reduceSystem(state) {
  return applyEventForTest(initialStateForTest(), state).system;
}

test("the overview stores and renders the dashboard payload without a prompt", async () => {
  const dashboard = {
    readiness: { ready: true, checks: { gateway: true } },
    jobs: Array.from({ length: 10 }, (_, index) => ({ id: `job-${index}`, status: "running", type: "workflow", name: `Job ${index}` })),
    endpoints: Array.from({ length: 10 }, (_, index) => ({ id: `endpoint-${index}`, status: "ready", model: `model-${index}` })),
  };
  const reply = { dashboard, state: { session: { id: "session-1", name: "Research", model: "model-a", interaction_mode: "agent" }, config: { profile: "default", project_id: "project-a" } } };
  const context = makeContext(reply, { session_id: "session-1", events: [{ id: 1, event_type: "info", message: "ready" }] });

  const state = await refresh(context);
  assert.deepEqual(state.overview, reply);
  assert.equal(state.errors.overview, undefined);
  assert.equal(context.bridgeCalls.filter((call) => call.method === "get_backend_dashboard").length, 1);
  assert.deepEqual(context.bridgeCalls.find((call) => call.method === "get_backend_dashboard"), { method: "get_backend_dashboard", params: {}, timeoutMs: 30_000 });
  assertOtherSlices(state);
  assertNoAgentTurn(context);

  const system = reduceSystem(state);
  assert.deepEqual(system.overview, reply);
  assert.equal(system.overview.dashboard.jobs.length, 10);
  assert.match(systemTabSource, /System overview/);
  assert.match(systemTabSource, /Readiness/);
  assert.match(systemTabSource, /Session \/ model/);
  assert.match(systemTabSource, /Recent jobs/);
  assert.match(systemTabSource, /Recent endpoints/);
  assert.match(systemTabSource, /OVERVIEW_LIST_LIMIT = 8/);
  assert.match(systemTabSource, /jobs\.slice\(0, OVERVIEW_LIST_LIMIT\)/);
  assert.match(systemTabSource, /endpoints\.slice\(0, OVERVIEW_LIST_LIMIT\)/);
  assert.match(systemTabSource, /ready === true/);
  assert.match(systemTabSource, /job\.type \?\? job\.kind/);
  assert.match(systemTabSource, /session\.model/);
});

test("missing jobs and endpoints have explicit empty states", async () => {
  const reply = { dashboard: { readiness: { ready: false }, jobs: [], endpoints: [] }, state: { session: { id: "session-1", model: "model-a" } } };
  const context = makeContext(reply);

  const state = await refresh(context);
  const system = reduceSystem(state);
  assert.deepEqual(system.overview.dashboard.jobs, []);
  assert.deepEqual(system.overview.dashboard.endpoints, []);
  assert.match(systemTabSource, /No recent jobs\./);
  assert.match(systemTabSource, /No recent endpoints\./);
  assert.match(systemTabSource, /Array\.isArray\(dashboard\.jobs\)/);
  assert.match(systemTabSource, /Array\.isArray\(dashboard\.endpoints\)/);
  assertNoAgentTurn(context);
});

test("a dashboard failure is isolated to the overview card", async () => {
  const context = makeContext(new Error("dashboard unavailable"), { session_id: "session-1", events: [{ id: 1, event_type: "info", message: "still here" }] });

  const state = await refresh(context);
  assert.equal(state.overview, undefined);
  assert.equal(state.errors.overview, "dashboard unavailable");
  assertOtherSlices(state);
  assert.equal(state.logs.length, 1);
  assert.equal(state.errors.logs, undefined);
  assertNoAgentTurn(context);

  const system = reduceSystem(state);
  assert.equal(system.overview, undefined);
  assert.equal(system.errors.overview, "dashboard unavailable");
  assert.equal(system.skills.length, 1);
  assert.match(systemTabSource, /errors\.overview/);
  assert.match(systemTabSource, /Overview unavailable/);
});
