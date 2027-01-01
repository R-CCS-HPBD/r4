// /settings opens this extension's native Settings editor without an agent turn.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceDir = mkdtempSync(path.join(os.tmpdir(), "r4-settings-verb-test-"));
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
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    activeTextEditor: undefined,
  },
  commands: {
    executeCommand: async (...args) => {
      commandCalls.push(args);
    },
  },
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

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "vscode-extension/src/bridge/bridge-agent-host.ts")));
const { createHostHooks } = await import(pathToFileURL(path.join(rootDir, "vscode-extension/src/bridge/host-hooks.ts")));

after(() => rmSync(workspaceDir, { recursive: true, force: true }));

function makeHost(hooks) {
  const bridge = new EventEmitter();
  const requests = [];
  const posts = [];
  let startupCalls = 0;
  bridge.request = async (method, ...args) => {
    requests.push([method, ...args]);
    return {};
  };
  bridge.ensureStarted = async () => {
    startupCalls += 1;
  };
  bridge.cancel = () => undefined;
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), hooks);
  return { host, posts, requests, startupCalls: () => startupCalls };
}

test("/settings opens the R4 extension settings without bridge startup or RPC", async () => {
  commandCalls.length = 0;
  const ctx = makeHost(createHostHooks(() => {}));

  await ctx.host.send("/settings");

  assert.deepEqual(commandCalls, [["workbench.action.openSettings", "@ext:mnagaso.r4-platform"]]);
  assert.deepEqual(ctx.requests, []);
  assert.equal(ctx.startupCalls(), 0);
  assert.deepEqual(ctx.posts, [{ type: "userMessage", sessionId: "", text: "/settings" }]);
  ctx.host.dispose();
});

test("/settings reports an unavailable editor hook without bridge startup or RPC", async () => {
  commandCalls.length = 0;
  const ctx = makeHost({});

  await ctx.host.send("/settings");

  assert.deepEqual(commandCalls, []);
  assert.deepEqual(ctx.requests, []);
  assert.equal(ctx.startupCalls(), 0);
  assert.deepEqual(ctx.posts, [
    { type: "userMessage", sessionId: "", text: "/settings" },
    {
      type: "slashOutput",
      sessionId: "",
      command: "/settings",
      lines: [{ kind: "error", text: "the settings editor is not available here" }],
    },
  ]);
  ctx.host.dispose();
});
