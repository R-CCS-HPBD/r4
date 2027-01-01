// Completion attention parity: long, successful bridge turns only (F-16).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspaceDir = mkdtempSync(path.join(os.tmpdir(), "r4-completion-attention-"));
const configuration = { completionBell: true };
const notifications = [];
const vscodeStub = {
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspaceDir } }],
    getConfiguration: () => ({
      get: (key, fallback) => key === "completionBell" ? configuration.completionBell : fallback,
    }),
  },
  window: {
    showInformationMessage: (...args) => {
      notifications.push(args);
      return Promise.resolve(undefined);
    },
  },
};

globalThis.__r4CompletionVscode = vscodeStub;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: "r4-test:vscode", shortCircuit: true };
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      const filename = specifier.endsWith(".ts") ? base : `${base}.ts`;
      try {
        readFileSync(filename);
        return { url: pathToFileURL(filename).href, shortCircuit: true };
      } catch {
        // Let Node resolve JavaScript and package imports normally.
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "r4-test:vscode") {
      const names = Object.keys(vscodeStub).map((name) => `export const ${name} = value[${JSON.stringify(name)}];`).join("\n");
      return { format: "module", source: `const value = globalThis.__r4CompletionVscode;\n${names}\nexport default value;`, shortCircuit: true };
    }
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      return {
        format: "module",
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"), { mode: "transform" }),
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")));
const { CompletionAttention, COMPLETION_ATTENTION_MIN_MS } = await import(
  pathToFileURL(path.join(rootDir, "src/bridge/completion-attention.ts"))
);
const { createHostHooks } = await import(pathToFileURL(path.join(rootDir, "src/bridge/host-hooks.ts")));

after(() => rmSync(workspaceDir, { recursive: true, force: true }));

class FakeBridge extends EventEmitter {
  initResult = { session: { id: "s-1", name: "Session", model: "m", interaction_mode: "chat" }, bridge_protocol: 1 };
  turnInFlight = false;
  resumeSession = "";
  calls = [];

  constructor(onTurn) {
    super();
    this.onTurn = onTurn;
  }

  async ensureStarted() {}
  async reconnect() {}
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}

  async request(method, params = {}) {
    this.calls.push([method, params]);
    if (method === "send_message") return this.onTurn();
    if (method === "list_sessions") return { sessions: [] };
    if (method === "get_session_changes") return { changes: [] };
    if (method === "get_session_plan") return { steps: [] };
    if (method === "list_slash_commands") return { commands: [] };
    if (method === "explain.match") return { found: false };
    throw new Error(`unexpected bridge request: ${method}`);
  }
}

async function makeHost({ elapsed = COMPLETION_ATTENTION_MIN_MS, enabled = true, turnError, notify } = {}) {
  let now = 0;
  const posts = [];
  const signals = [];
  const bridge = new FakeBridge(() => {
    now = elapsed;
    if (turnError) throw turnError;
    return { response: "done" };
  });
  const clock = { now: () => now, every: () => () => {}, sleep: async () => {} };
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {
    completionBellEnabled: () => enabled,
    completionAttention: notify ?? (() => signals.push(now)),
  }, clock);
  await host.initialize();
  return { host, posts, signals };
}

test("a successful turn at the 20-second boundary notifies exactly once", async () => {
  const { host, posts, signals } = await makeHost({ elapsed: 20_000 });
  await host.send("hello");
  assert.equal(COMPLETION_ATTENTION_MIN_MS, 20_000);
  assert.deepEqual(signals, [20_000]);
  assert.deepEqual(posts.filter((p) => p.type === "sessionState").map((p) => p.state), ["running", "idle"]);
});

test("a turn shorter than 20 seconds does not notify", async () => {
  const { host, signals } = await makeHost({ elapsed: 19_999 });
  await host.send("hello");
  assert.deepEqual(signals, []);
});

test("the completionBell opt-out suppresses a long successful turn", async () => {
  const { host, signals } = await makeHost({ elapsed: 20_000, enabled: false });
  await host.send("hello");
  assert.deepEqual(signals, []);
});

test("a failed turn posts an error and never notifies", async () => {
  const { host, posts, signals } = await makeHost({ elapsed: 20_000, turnError: new Error("turn failed") });
  await host.send("hello");
  assert.deepEqual(signals, []);
  assert.equal(posts.some((p) => p.type === "error" && /turn failed/.test(p.message)), true);
  assert.equal(posts.some((p) => p.type === "sessionState" && p.state === "error"), true);
  assert.equal(posts.some((p) => p.type === "sessionState" && p.state === "idle"), false);
});

test("completion without a start, and a failed start, cannot notify", () => {
  let now = 0;
  const signals = [];
  const attention = new CompletionAttention({ enabled: () => true, notify: () => signals.push(now) }, { now: () => now });
  attention.finish();
  attention.start();
  now = 20_000;
  attention.fail();
  attention.finish();
  attention.start();
  now += COMPLETION_ATTENTION_MIN_MS;
  attention.finish(false);
  attention.finish();
  assert.deepEqual(signals, []);
});

test("notification failures are best-effort and do not fail a turn", async () => {
  const { host, posts } = await makeHost({
    elapsed: 20_000,
    notify: async () => { throw new Error("notification unavailable"); },
  });
  await host.send("hello");
  assert.equal(posts.some((p) => p.type === "error"), false);
  assert.equal(posts.some((p) => p.type === "sessionState" && p.state === "idle"), true);
});

test("the production hook uses a non-modal information notification and live configuration", async () => {
  notifications.length = 0;
  configuration.completionBell = true;
  const hooks = createHostHooks(() => {});
  assert.equal(hooks.completionBellEnabled(), true);
  configuration.completionBell = false;
  assert.equal(hooks.completionBellEnabled(), false);
  await hooks.completionAttention();
  assert.deepEqual(notifications, [["R4: turn complete."]]);
});

test("the manifest and parity row declare the setting and its evidence", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const setting = manifest.contributes.configuration.properties["r4.completionBell"];
  assert.equal(setting.type, "boolean");
  assert.equal(setting.default, true);
  assert.match(manifest.scripts["test:unit"], /test\/completion-attention\.test\.mjs/);
  const parity = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
  const row = parity.rows.find((candidate) => candidate.id === "interaction:completion-bell");
  assert.equal(row.status, "done");
  assert.match(row.evidence, /completion-attention\.ts/);
  assert.match(row.note, /completion-attention\.test\.mjs/);
});
