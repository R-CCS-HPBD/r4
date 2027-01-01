// /statusline reads and writes native VS Code configuration without an agent turn.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceDir = mkdtempSync(path.join(os.tmpdir(), "r4-statusline-verb-test-"));
const configuration = { command: "" };
const configurationUpdates = [];
const vscodeStub = {
  ConfigurationTarget: { Global: 1 },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspaceDir } }],
    getConfiguration: () => ({
      get: (key, fallback) => key === "statusline.command" ? configuration.command : fallback,
      update: async (key, value, target) => {
        configurationUpdates.push([key, value, target]);
        configuration.command = value;
      },
    }),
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
    executeCommand: async () => undefined,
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

function resetConfiguration(command = "") {
  configuration.command = command;
  configurationUpdates.length = 0;
}

function assertLocal(ctx, input, lines) {
  assert.deepEqual(ctx.requests, []);
  assert.equal(ctx.startupCalls(), 0);
  assert.deepEqual(ctx.posts, [
    { type: "userMessage", sessionId: "", text: input },
    { type: "slashOutput", sessionId: "", command: input, lines },
  ]);
}

test("the manifest declares the empty native statusline command setting", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "vscode-extension/package.json"), "utf8"));
  const setting = manifest.contributes.configuration.properties["r4.statusline.command"];
  assert.equal(setting.type, "string");
  assert.equal(setting.default, "");
  assert.match(setting.description, /native VS Code statusline/i);
  assert.match(setting.description, /does not execute/i);
});

test("/statusline reports the current setting without bridge startup or RPC", async () => {
  resetConfiguration("printf configured");
  const ctx = makeHost(createHostHooks(() => {}));

  await ctx.host.send("/statusline");

  assert.deepEqual(configurationUpdates, []);
  assertLocal(ctx, "/statusline", [{
    kind: "info",
    text: "statusline: printf configured (r4.statusline.command; /statusline off clears it)",
  }]);
  ctx.host.dispose();
});

test("/statusline reports an empty setting with usage guidance", async () => {
  resetConfiguration();
  const ctx = makeHost(createHostHooks(() => {}));

  await ctx.host.send("/statusline");

  assertLocal(ctx, "/statusline", [{
    kind: "info",
    text: "no statusline set — /statusline <command>",
  }]);
  ctx.host.dispose();
});

test("/statusline <cmd> updates the global native setting without bridge startup or RPC", async () => {
  resetConfiguration();
  const ctx = makeHost(createHostHooks(() => {}));

  await ctx.host.send("/statusline printf ready");

  assert.deepEqual(configurationUpdates, [["statusline.command", "printf ready", vscodeStub.ConfigurationTarget.Global]]);
  assert.equal(configuration.command, "printf ready");
  assertLocal(ctx, "/statusline printf ready", [{ kind: "info", text: "statusline set: printf ready" }]);
  ctx.host.dispose();
});

test("/statusline off clears the global native setting without bridge startup or RPC", async () => {
  resetConfiguration("printf configured");
  const ctx = makeHost(createHostHooks(() => {}));

  await ctx.host.send("/statusline off");

  assert.deepEqual(configurationUpdates, [["statusline.command", "", vscodeStub.ConfigurationTarget.Global]]);
  assert.equal(configuration.command, "");
  assertLocal(ctx, "/statusline off", [{ kind: "info", text: "statusline cleared" }]);
  ctx.host.dispose();
});

test("/statusline reports an unavailable configuration hook without bridge startup or RPC", async () => {
  resetConfiguration();
  const ctx = makeHost({});

  await ctx.host.send("/statusline");

  assert.deepEqual(configurationUpdates, []);
  assertLocal(ctx, "/statusline", [{ kind: "error", text: "the statusline configuration is not available here" }]);
  ctx.host.dispose();
});
