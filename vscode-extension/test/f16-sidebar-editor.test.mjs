// F-16: the sidebar edits composer drafts locally, before either agent backend.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const vscodeStubUrl = pathToFileURL(vscodeStubPath).href;
const require = createRequire(import.meta.url);
const vscode = require(vscodeStubPath);
globalThis.__r4SidebarEditorVscode = vscode;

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
    if (specifier === vscodeStubUrl) {
      const names = Object.keys(vscode).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
      const exports = names.map((name) => `export const ${name} = value[${JSON.stringify(name)}];`).join("\n");
      return {
        format: "module",
        shortCircuit: true,
        source: `const value = globalThis.__r4SidebarEditorVscode;\n${exports}\nexport default value;`,
      };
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

const { R4AgentViewProvider } = await import(pathToFileURL(path.join(rootDir, "src/agent-view.ts")).href);
const token = "sidebar-editor-test";
const saveListeners = new Set();
const closeListeners = new Set();
const opened = [];
const shown = [];
let openDocument;
let showDocument;

function documentEvent(listeners) {
  return (listener) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  };
}

function createHarness(backend = "bridge") {
  const posted = [];
  const acpCalls = [];
  const bridgeCalls = [];
  const fallback = [];
  let bridgeFactoryCalls = 0;
  const bridge = {
    initResult: {},
    turnInFlight: false,
    async ensureStarted() {},
    async reconnect() {},
    async request(method, params = {}) {
      bridgeCalls.push({ method, params });
      return {};
    },
    on() {},
    off() {},
    async shutdown() {},
  };
  const provider = new R4AgentViewProvider(
    () => { throw new Error("the editor request must not start ACP"); },
    () => undefined,
    async () => undefined,
  );
  provider.client = { request: async (method, params) => { acpCalls.push({ method, params }); return {}; } };
  provider.setBridgeFactory(() => { bridgeFactoryCalls += 1; return bridge; });
  provider.latchedBackend = backend;
  provider.messageToken = token;
  provider.view = { webview: { postMessage: (message) => posted.push(message) } };
  provider.handleMessage = async (message) => { fallback.push(message); };
  return {
    provider,
    posted,
    acpCalls,
    bridgeCalls,
    fallback,
    bridgeFactoryCalls: () => bridgeFactoryCalls,
  };
}

function assertNoAgentTurn(harness) {
  assert.deepEqual(harness.acpCalls, []);
  assert.deepEqual(harness.bridgeCalls, []);
  assert.deepEqual(harness.fallback, []);
  assert.equal(harness.bridgeFactoryCalls(), 0);
}

beforeEach(() => {
  saveListeners.clear();
  closeListeners.clear();
  opened.length = 0;
  shown.length = 0;
  openDocument = async (options) => {
    const document = {
      text: options.content,
      languageId: options.language,
      isUntitled: true,
      getText() { return this.text; },
    };
    opened.push(document);
    return document;
  };
  showDocument = async (document) => { shown.push(document); return { document }; };
  vscode.workspace.openTextDocument = (options) => openDocument(options);
  vscode.workspace.onDidSaveTextDocument = documentEvent(saveListeners);
  vscode.workspace.onDidCloseTextDocument = documentEvent(closeListeners);
  vscode.window.showTextDocument = (document) => showDocument(document);
  vscode.commands.executeCommand = async () => undefined;
});

test("a saved sidebar draft returns its complete text, requestId, and sessionId without a bridge turn", async () => {
  const harness = createHarness("bridge");
  const draft = "first line\nsecond line\n\nlast line";
  await harness.provider.dispatchMessage({
    type: "openExternalEditor", requestId: 17, text: draft, sessionId: "session-1", messageToken: token,
  });

  assert.equal(opened.length, 1);
  assert.equal(opened[0].getText(), draft);
  assert.equal(opened[0].languageId, "markdown");
  assert.equal(opened[0].isUntitled, true);
  assert.deepEqual(shown, [opened[0]]);
  assertNoAgentTurn(harness);

  opened[0].text = "edited\nwith another line";
  for (const listener of [...saveListeners]) listener(opened[0]);
  assert.deepEqual(harness.posted, [{
    type: "externalEditorResult", requestId: 17, sessionId: "session-1", text: "edited\nwith another line",
  }]);
  for (const listener of [...closeListeners]) listener(opened[0]);
  assert.equal(harness.posted.length, 1);
  assertNoAgentTurn(harness);
});

test("closing without saving cancels on the ACP backend and preserves optional session identity", async () => {
  const harness = createHarness("acp");
  await harness.provider.dispatchMessage({
    type: "openExternalEditor", requestId: 18, text: "leave this draft unchanged", messageToken: token,
  });
  assert.equal(opened.length, 1);
  for (const listener of [...closeListeners]) listener(opened[0]);

  assert.deepEqual(harness.posted, [{ type: "externalEditorResult", requestId: 18, cancelled: true }]);
  assertNoAgentTurn(harness);

  await harness.provider.dispatchMessage({
    type: "openExternalEditor", requestId: 20, text: "session draft", sessionId: "session-cancel", messageToken: token,
  });
  for (const listener of [...closeListeners]) listener(opened[1]);
  assert.deepEqual(harness.posted.at(-1), {
    type: "externalEditorResult", requestId: 20, sessionId: "session-cancel", cancelled: true,
  });
  assertNoAgentTurn(harness);
});

test("a native editor failure returns an error result without an agent turn", async () => {
  const harness = createHarness("bridge");
  showDocument = async (document) => {
    shown.push(document);
    throw new Error("native editor unavailable");
  };
  await harness.provider.dispatchMessage({
    type: "openExternalEditor", requestId: 19, text: "draft", sessionId: "session-error", messageToken: token,
  });

  assert.deepEqual(harness.posted, [{
    type: "externalEditorResult", requestId: 19, sessionId: "session-error", error: "native editor unavailable",
  }]);
  assert.equal(saveListeners.size, 0);
  assert.equal(closeListeners.size, 0);
  assertNoAgentTurn(harness);
});

test("malformed editor requests are consumed without opening an editor or reaching either backend", async () => {
  const invalid = [
    { requestId: 1 },
    { requestId: 1, text: 42 },
    { requestId: -1, text: "draft" },
    { requestId: 1.5, text: "draft" },
    { requestId: "1", text: "draft" },
    { requestId: 1, text: "draft", sessionId: "" },
    { requestId: 1, text: "draft", sessionId: "   " },
    { requestId: 1, text: "draft", sessionId: null },
  ];
  for (const backend of ["bridge", "acp"]) {
    const harness = createHarness(backend);
    for (const request of invalid) {
      await harness.provider.dispatchMessage({ type: "openExternalEditor", ...request, messageToken: token });
    }
    assertNoAgentTurn(harness);
    assert.deepEqual(harness.posted, []);
  }
  assert.equal(opened.length, 0);
  assert.equal(shown.length, 0);
});

test("existing host actions and ordinary bridge messages keep their routes", async () => {
  const harness = createHarness("bridge");
  const commands = [];
  vscode.commands.executeCommand = async (command, ...args) => { commands.push([command, ...args]); };
  await harness.provider.dispatchMessage({ type: "openSetting", key: "r4.cliPath", messageToken: token });
  assert.deepEqual(commands, [["workbench.action.openSettings", "r4.cliPath"]]);
  assertNoAgentTurn(harness);

  const sent = [];
  harness.provider.bridgeHost = { send: (text, model) => { sent.push({ text, model }); } };
  await harness.provider.dispatchMessage({
    type: "send", text: "a real agent prompt", model: "model-1", messageToken: token,
  });
  assert.deepEqual(sent, [{ text: "a real agent prompt", model: "model-1" }]);
  assert.deepEqual(harness.fallback, []);
  assert.deepEqual(harness.acpCalls, []);
  assert.deepEqual(harness.bridgeCalls, []);
});

test("ordinary non-editor messages still reach the ACP fallback", async () => {
  const harness = createHarness("acp");
  await harness.provider.dispatchMessage({ type: "notAnEditor", messageToken: token });
  assert.deepEqual(harness.fallback, [{ type: "notAnEditor", messageToken: token }]);
  assert.deepEqual(harness.acpCalls, []);
  assert.deepEqual(harness.bridgeCalls, []);
});
