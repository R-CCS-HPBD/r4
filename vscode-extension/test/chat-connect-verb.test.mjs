// /connect and bare /login use editor commands; inline login stays on the bridge.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceDir = mkdtempSync(path.join(os.tmpdir(), "r4-connect-verb-test-"));
const commandCalls = [];
const vscodeStub = {
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspaceDir } }],
    getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    asRelativePath: (uri) => (typeof uri === "string" ? uri : uri?.fsPath ?? ""),
    registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
  },
  window: {
    showWarningMessage: async (_message, _options, ...items) => items[0],
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
  },
  commands: {
    executeCommand: async (command, ...args) => {
      commandCalls.push([command, ...args]);
      return undefined;
    },
  },
  Uri: { file: (fsPath) => ({ fsPath }) },
  ViewColumn: { Active: 1 },
};

globalThis.__r4Vscode = vscodeStub;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: "r4-test:vscode", shortCircuit: true };
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      const filename = specifier.endsWith(".ts") ? base : `${base}.ts`;
      if (existsSync(filename)) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    if (specifier.startsWith("file:") && specifier.endsWith(".ts")) {
      return { url: specifier, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier === "r4-test:vscode") {
      const names = Object.keys(vscodeStub).map((name) => `export const ${name} = value[${JSON.stringify(name)}];`).join("\n");
      return { format: "module", shortCircuit: true, source: `const value = globalThis.__r4Vscode;\n${names}\nexport default value;` };
    }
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

const { BridgeAgentHost } = await import("../src/bridge/bridge-agent-host.ts");
const { createHostHooks } = await import("../src/bridge/host-hooks.ts");

after(() => rmSync(workspaceDir, { recursive: true, force: true }));

function makeHost(hooks, responses = {}) {
  const posts = [];
  const requests = [];
  let startups = 0;
  const bridge = new EventEmitter();
  bridge.ensureStarted = async () => { startups += 1; };
  bridge.request = async (method, params) => {
    requests.push([method, params]);
    return responses[method] ?? {};
  };
  bridge.cancelTurn = () => undefined;
  bridge.respondAskUser = () => undefined;
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), hooks);
  return { host, posts, requests, startupCalls: () => startups };
}

for (const [verb, command] of [["/connect", "r4.addSource"], ["/login", "r4.login"]]) {
  test(`${verb} invokes ${command} without bridge startup, RPC, or an agent turn`, async () => {
    commandCalls.length = 0;
    const ctx = makeHost(createHostHooks(() => {}));

    await ctx.host.send(verb);

    assert.deepEqual(commandCalls, [[command]]);
    assert.deepEqual(ctx.requests, []);
    assert.equal(ctx.startupCalls(), 0);
    assert.deepEqual(ctx.posts, [{ type: "userMessage", sessionId: "", text: verb }]);
    ctx.host.dispose();
  });
}

for (const verb of ["/connect", "/login"]) {
  test(`${verb} reports an unavailable editor hook without bridge startup or RPC`, async () => {
    commandCalls.length = 0;
    const ctx = makeHost({});

    await ctx.host.send(verb);

    assert.deepEqual(commandCalls, []);
    assert.deepEqual(ctx.requests, []);
    assert.equal(ctx.startupCalls(), 0);
    assert.equal(ctx.posts[0].type, "userMessage");
    assert.equal(ctx.posts[1].type, "slashOutput");
    assert.equal(ctx.posts[1].command, verb);
    assert.equal(ctx.posts[1].lines[0].kind, "error");
    assert.match(ctx.posts[1].lines[0].text, /not available here/);
    ctx.host.dispose();
  });
}

test("inline /login keeps its bridge dispatch and never exposes the token in posts or history", async () => {
  const token = "fixture-inline-token";
  const typed = `/login "${token}"`;
  const history = [];
  const ctx = makeHost({ onPrompt: (text) => history.push(text) }, {
    dispatch_slash_command: {
      output: [{ kind: "error", text: `rejected ${token}` }],
      follow_up_messages: [`retry ${token}`],
      state: { session: { id: "s-login", name: `login ${token}` } },
    },
    list_sessions: [{ id: "s-login", name: `login ${token}` }],
  });

  await ctx.host.send(typed);

  assert.equal(ctx.startupCalls(), 1);
  assert.deepEqual(ctx.requests.filter(([method]) => method === "dispatch_slash_command"), [
    ["dispatch_slash_command", { command: typed }],
  ]);
  assert.deepEqual(ctx.requests.filter(([method]) => method === "send_message"), [
    ["send_message", { text: "retry •••" }],
  ]);
  assert.deepEqual(history, []);
  assert.equal(ctx.posts[0].text, "/login •••");
  assert.doesNotMatch(JSON.stringify(ctx.posts), new RegExp(token));
  ctx.host.dispose();
});
