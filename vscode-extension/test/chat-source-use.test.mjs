// /source use NAME switches through the editor command without an agent turn.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const configDir = mkdtempSync(path.join(os.tmpdir(), "r4-source-use-test-"));
process.env.R4_CONFIG_HOME = configDir;
writeFileSync(path.join(configDir, "sources.json"), JSON.stringify({
  active: "first",
  sources: [
    { name: "first", url: "https://first.invalid", kind: "platform", api_key: "test-first" },
    { name: "second", url: "https://second.invalid", kind: "platform", api_key: "test-second" },
  ],
}));
const commands = new Map();
const commandCalls = [];
const quickPicks = [];
const notices = [];
const errors = [];
let pickAnswer;

class Disposable {
  constructor(dispose = () => {}) {
    this.dispose = dispose;
  }
}

class Emitter {
  #listeners = new Set();
  event = (listener) => {
    this.#listeners.add(listener);
    return new Disposable(() => this.#listeners.delete(listener));
  };
  fire(value) {
    for (const listener of this.#listeners) listener(value);
  }
  dispose() {
    this.#listeners.clear();
  }
}

class ThemeIcon {
  constructor(id, color) {
    this.id = id;
    this.color = color;
  }
}

class ThemeColor {
  constructor(id) {
    this.id = id;
  }
}

class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

class MarkdownString {
  constructor(value = "") {
    this.value = value;
  }
  appendMarkdown(value) {
    this.value += value;
    return this;
  }
}

class LanguageModelTextPart {
  constructor(value) {
    this.value = value;
  }
}

class LanguageModelDataPart {
  constructor(data, mimeType) {
    this.data = data;
    this.mimeType = mimeType;
  }
}

class LanguageModelToolCallPart {
  constructor(callId, name, input) {
    this.callId = callId;
    this.name = name;
    this.input = input;
  }
}

class McpStdioServerDefinition {
  constructor(label, command, args, env, version) {
    Object.assign(this, { label, command, args, env, version });
  }
}

const configuration = {
  autoRefreshInterval: 0,
  "agent.backend": "bridge",
  "mcp.enabled": false,
};
const vscode = {
  Disposable,
  EventEmitter: Emitter,
  ThemeIcon,
  ThemeColor,
  TreeItem,
  MarkdownString,
  LanguageModelTextPart,
  LanguageModelDataPart,
  LanguageModelToolCallPart,
  McpStdioServerDefinition,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
  Uri: {
    file: (fsPath) => ({ fsPath, toString: () => `file://${fsPath}` }),
    parse: (value) => ({ value, toString: () => value }),
    from: (value) => ({ ...value, toString: () => `${value.scheme}:${value.path}` }),
    joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }),
  },
  workspace: {
    workspaceFolders: [],
    getConfiguration: () => ({
      get: (key, fallback) => configuration[key] ?? fallback,
      update: async () => undefined,
    }),
    onDidChangeConfiguration: () => new Disposable(),
    registerTextDocumentContentProvider: () => new Disposable(),
  },
  window: {
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    registerTreeDataProvider: () => new Disposable(),
    registerWebviewViewProvider: () => new Disposable(),
    registerFileDecorationProvider: () => new Disposable(),
    showQuickPick: async (items) => {
      quickPicks.push(items);
      return pickAnswer;
    },
    showInformationMessage: (message) => {
      notices.push(message);
      return Promise.resolve(undefined);
    },
    showErrorMessage: (message) => {
      errors.push(message);
      return Promise.resolve(undefined);
    },
    showWarningMessage: () => Promise.resolve(undefined),
  },
  commands: {
    registerCommand: (name, callback) => {
      commands.set(name, callback);
      return new Disposable(() => commands.delete(name));
    },
    executeCommand: async (name, ...args) => {
      commandCalls.push([name, ...args]);
      return commands.get(name)?.(...args);
    },
  },
  chat: {
    createChatParticipant: () => ({ iconPath: undefined, dispose() {} }),
  },
  scm: {
    createSourceControl: () => ({
      createResourceGroup: () => ({ resourceStates: [], hideWhenEmpty: false }),
      dispose() {},
    }),
  },
  lm: undefined,
};
globalThis.__r4Vscode = vscode;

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
      const names = Object.keys(vscode).map((name) => `export const ${name} = value[${JSON.stringify(name)}];`).join("\n");
      return { format: "module", shortCircuit: true, source: `const value = globalThis.__r4Vscode;\n${names}\nexport default value;` };
    }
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

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "vscode-extension/src/bridge/bridge-agent-host.ts")));
const { createHostHooks } = await import(pathToFileURL(path.join(rootDir, "vscode-extension/src/bridge/host-hooks.ts")));
const { activate, deactivate } = await import(pathToFileURL(path.join(rootDir, "vscode-extension/src/extension.ts")));

class FakeBridge extends EventEmitter {
  initResult = { session: { id: "session-1" } };
  turnInFlight = false;
  requests = [];
  async ensureStarted() {}
  async reconnect() {}
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
  async request(method, params = {}) {
    this.requests.push([method, params]);
    if (method === "source.list_remote") return { rows: [] };
    if (method === "dispatch_slash_command") return { handled: true, output: [], state: { session: { id: "session-1" } } };
    if (method === "list_sessions") return { sessions: [] };
    if (method === "explain.match") return { found: false };
    throw new Error(`unexpected bridge request: ${method}`);
  }
}

function makeHost(switchSource) {
  const bridge = new FakeBridge();
  const messages = [];
  const host = new BridgeAgentHost(bridge, (message) => messages.push(message), { switchSource });
  return { bridge, host, messages };
}

function agentTurns(bridge) {
  return bridge.requests.filter(([method]) => ["send_message", "confirm_plan", "dispatch_slash_command"].includes(method));
}

test("/source use NAME invokes the editor command and starts no agent turn", async () => {
  commandCalls.length = 0;
  const { bridge, host } = makeHost(createHostHooks(() => {}).switchSource);
  await host.send("/source use second");
  assert.deepEqual(commandCalls, [["r4.switchSource", "second"]]);
  assert.deepEqual(agentTurns(bridge), []);
  assert.deepEqual(bridge.requests, []);
});

test("bare /source stays read-only and unrelated subcommands stay on the bridge", async () => {
  const { bridge, host } = makeHost(async () => assert.fail("bare inventory must not switch"));
  await host.send("/source");
  assert.deepEqual(bridge.requests.map(([method]) => method), ["source.list_remote"]);
  await host.send("/source add second");
  const dispatch = bridge.requests.find(([method]) => method === "dispatch_slash_command");
  assert.equal(dispatch[1].command, "/source add second");
});

test("malformed /source use forms produce usage without a switch or turn", async () => {
  const { bridge, host, messages } = makeHost(async () => assert.fail("malformed use must not switch"));
  await host.send("/source use");
  await host.send("/source use one two");
  assert.deepEqual(agentTurns(bridge), []);
  const output = messages.filter((message) => message.type === "slashOutput");
  assert.equal(output.length, 2);
  assert.ok(output.every((message) => message.lines[0].text === "usage: /source use NAME"));
});

test("HostHooks delegates the named switch to r4.switchSource", async () => {
  commandCalls.length = 0;
  const hooks = createHostHooks(() => {});
  await hooks.switchSource("second");
  assert.deepEqual(commandCalls, [["r4.switchSource", "second"]]);
});

test("/keybindings opens VS Code Keyboard Shortcuts", async () => {
  commandCalls.length = 0;
  const requests = [];
  let startupCalls = 0;
  const bridge = {
    on: () => () => {},
    ensureStarted: async () => {
      startupCalls += 1;
      throw new Error("companion unavailable");
    },
    request: async (method) => {
      requests.push(method);
      return { handled: true, output: [] };
    },
    turnInFlight: false,
  };
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), createHostHooks(() => {}));

  await host.send("/keybindings", "unused-model");
  assert.deepEqual(commandCalls.filter(([name]) => name === "workbench.action.openGlobalKeybindings"), [
    ["workbench.action.openGlobalKeybindings"],
  ]);
  assert.deepEqual(requests, []);
  assert.deepEqual(posts, [{ type: "userMessage", sessionId: "", text: "/keybindings" }]);

  const unavailablePosts = [];
  const unavailable = new BridgeAgentHost(bridge, (message) => unavailablePosts.push(message));
  await unavailable.send("/keybindings");
  assert.deepEqual(unavailablePosts, [
    { type: "userMessage", sessionId: "", text: "/keybindings" },
    {
      type: "slashOutput",
      sessionId: "",
      command: "/keybindings",
      lines: [{ kind: "error", text: "the keyboard shortcuts editor is not available here" }],
    },
  ]);
  assert.deepEqual(requests, []);
  assert.equal(startupCalls, 0);
  assert.equal(commandCalls.filter(([name]) => name === "workbench.action.openGlobalKeybindings").length, 1);
});

test("r4.switchSource uses a supplied name directly and keeps its picker without one", async (t) => {
  const subscriptions = [];
  const context = {
    subscriptions,
    secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined },
    workspaceState: { get: () => undefined, update: async () => undefined },
    globalState: { get: () => undefined, update: async () => undefined },
    extensionUri: { fsPath: rootDir },
    extension: { packageJSON: { version: "test" } },
  };
  activate(context);
  t.after(() => {
    deactivate();
    for (const disposable of subscriptions.reverse()) disposable.dispose?.();
    rmSync(configDir, { recursive: true, force: true });
  });
  const switchSource = commands.get("r4.switchSource");
  assert.equal(typeof switchSource, "function");

  await switchSource("second");
  assert.equal(JSON.parse(readFileSync(path.join(configDir, "sources.json"), "utf8")).active, "second");
  assert.equal(quickPicks.length, 0);

  pickAnswer = { label: "first" };
  await switchSource();
  assert.equal(quickPicks.length, 1);
  assert.equal(JSON.parse(readFileSync(path.join(configDir, "sources.json"), "utf8")).active, "first");
  assert.deepEqual(errors, []);
});
