// F-16: Ctrl+E in an editor chat tab uses that tab's native-editor host.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const panels = [];
const opened = [];
const shown = [];
const settings = [];
const saveListeners = new Set();
const closeListeners = new Set();
let openFailure;

function documentEvent(listeners) {
  return (listener) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  };
}

function fire(listeners, value) {
  for (const listener of [...listeners]) listener(value);
}

const vscode = {
  ViewColumn: { One: 1 },
  Uri: {
    joinPath: (base, ...parts) => ({
      path: path.join(base.path, ...parts),
      fsPath: path.join(base.path, ...parts),
    }),
  },
  commands: {
    executeCommand: async (command, ...args) => {
      settings.push({ command, args });
    },
  },
  workspace: {
    openTextDocument: async (options) => {
      if (openFailure) throw openFailure;
      const document = {
        text: options.content,
        languageId: options.language,
        isUntitled: true,
        getText() { return this.text; },
      };
      opened.push(document);
      return document;
    },
    onDidSaveTextDocument: documentEvent(saveListeners),
    onDidCloseTextDocument: documentEvent(closeListeners),
  },
  window: {
    createWebviewPanel: (_viewType, title) => {
      const posted = [];
      const panel = {
        title,
        active: true,
        visible: true,
        posted,
        webview: {
          options: undefined,
          html: "",
          postMessage: (message) => {
            posted.push(message);
            return Promise.resolve(true);
          },
          onDidReceiveMessage: (listener) => {
            panel.receive = async (message) => {
              listener(message);
              await new Promise((resolve) => setImmediate(resolve));
            };
            return { dispose() {} };
          },
        },
        onDidDispose: () => ({ dispose() {} }),
        onDidChangeViewState: () => ({ dispose() {} }),
        reveal() {},
        dispose() {},
      };
      panels.push(panel);
      return panel;
    },
    showTextDocument: async (document) => {
      shown.push(document);
      return { document };
    },
  },
};
globalThis.__r4ChatTabVscode = vscode;

const panelStubs = new Map([
  ["../webview-html", "r4-test:webview-html"],
  ["../prompt-history", "r4-test:prompt-history"],
  ["./bridge-agent-host", "r4-test:bridge-agent-host"],
  ["./host-hooks", "r4-test:host-hooks"],
]);
const stubSources = {
  "r4-test:webview-html": "export function buildWebviewHtml() { return ''; } export function createWebviewNonce() { return 'tab-nonce'; }",
  "r4-test:prompt-history": "export function appendPromptHistory() {}",
  "r4-test:host-hooks": "export function createHostHooks() { return {}; }",
  "r4-test:bridge-agent-host": `
    export class BridgeAgentHost {
      constructor(bridge) { this.bridge = bridge; this.currentSessionId = bridge.sessionId || ''; }
      cancel() { return this.bridge.cancel(); }
    }
  `,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: "r4-test:vscode", shortCircuit: true };
    if (context.parentURL?.endsWith("/chat-panels.ts") && panelStubs.has(specifier)) {
      return { url: panelStubs.get(specifier), shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      const filename = specifier.endsWith(".ts") ? base : `${base}.ts`;
      if (existsSync(filename)) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier === "r4-test:vscode") {
      const names = Object.keys(vscode).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
      const exports = names.map((name) => `export const ${name} = value[${JSON.stringify(name)}];`).join("\n");
      return {
        format: "module",
        shortCircuit: true,
        source: `const value = globalThis.__r4ChatTabVscode;\n${exports}\nexport default value;`,
      };
    }
    if (stubSources[specifier]) return { format: "module", shortCircuit: true, source: stubSources[specifier] };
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

const { ChatPanels } = await import(pathToFileURL(path.join(rootDir, "src/bridge/chat-panels.ts")));

function makeChatPanels() {
  const bridges = [];
  const tabs = new ChatPanels({ path: "/extension" }, (sessionId = "") => {
    const bridge = {
      sessionId,
      calls: [],
      cancel() { this.calls.push({ type: "cancel" }); },
      shutdown: async () => {},
    };
    bridges.push(bridge);
    return bridge;
  }, async () => []);
  return { tabs, bridges };
}

function editorResults(panel) {
  return panel.posted.filter((message) => message.type === "externalEditorResult");
}

beforeEach(() => {
  panels.length = 0;
  opened.length = 0;
  shown.length = 0;
  settings.length = 0;
  saveListeners.clear();
  closeListeners.clear();
  openFailure = undefined;
});

test("editor chat tabs open the full draft and receive saved, cancelled, and error results", async () => {
  const { tabs, bridges } = makeChatPanels();
  await tabs.open("session-a");
  await tabs.open("session-b");
  const [otherTab, originatingTab] = panels;
  const draft = "first line\nsecond line\n\n  indented last line  ";

  await originatingTab.receive({
    type: "openExternalEditor", requestId: 7, text: draft, sessionId: "session-b", messageToken: "tab-nonce",
  });
  assert.equal(opened.length, 1);
  assert.equal(shown[0], opened[0]);
  assert.equal(opened[0].isUntitled, true);
  assert.equal(opened[0].languageId, "markdown");
  assert.equal(opened[0].getText(), draft);

  opened[0].text = "saved first line\nsaved second line";
  fire(saveListeners, opened[0]);
  fire(closeListeners, opened[0]);
  assert.deepEqual(editorResults(originatingTab), [{
    type: "externalEditorResult", requestId: 7, text: "saved first line\nsaved second line", sessionId: "session-b",
  }]);
  assert.deepEqual(editorResults(otherTab), []);

  await originatingTab.receive({
    type: "openExternalEditor", requestId: 8, text: "cancel this draft", sessionId: "session-b", messageToken: "tab-nonce",
  });
  fire(closeListeners, opened[1]);
  assert.deepEqual(editorResults(originatingTab).at(-1), {
    type: "externalEditorResult", requestId: 8, cancelled: true, sessionId: "session-b",
  });

  openFailure = new Error("native editor unavailable");
  await originatingTab.receive({
    type: "openExternalEditor", requestId: 9, text: "report the failure", sessionId: "session-b", messageToken: "tab-nonce",
  });
  assert.deepEqual(editorResults(originatingTab).at(-1), {
    type: "externalEditorResult", requestId: 9, error: "native editor unavailable", sessionId: "session-b",
  });
  assert.equal(bridges.every((bridge) => bridge.calls.length === 0), true, "no agent RPC occurs");
  assert.equal(settings.length, 0);
  tabs.dispose();
});

test("malformed editor requests and wrong message tokens open nothing and bypass no route", async () => {
  const { tabs, bridges } = makeChatPanels();
  await tabs.open("session-a");
  const panel = panels[0];
  const malformed = [
    { type: "openExternalEditor", text: "missing id" },
    { type: "openExternalEditor", requestId: -1, text: "negative id" },
    { type: "openExternalEditor", requestId: 1.5, text: "fractional id" },
    { type: "openExternalEditor", requestId: 1, text: 42 },
    { type: "openExternalEditor", requestId: 1, text: "draft", sessionId: "   " },
  ];
  for (const message of malformed) await panel.receive({ ...message, messageToken: "tab-nonce" });
  await panel.receive({
    type: "openExternalEditor", requestId: 10, text: "wrong token", sessionId: "session-a", messageToken: "wrong",
  });
  await panel.receive({ type: "cancel", messageToken: "wrong" });

  assert.equal(opened.length, 0);
  assert.equal(shown.length, 0);
  assert.equal(bridges[0].calls.length, 0);
  assert.deepEqual(panel.posted, []);
  tabs.dispose();
});

test("ordinary settings and bridge messages keep their existing chat-tab routes", async () => {
  const { tabs, bridges } = makeChatPanels();
  await tabs.open("session-a");
  const panel = panels[0];

  await panel.receive({ type: "openSetting", key: "r4.cliPath", messageToken: "tab-nonce" });
  assert.deepEqual(settings, [{ command: "workbench.action.openSettings", args: ["r4.cliPath"] }]);
  assert.equal(bridges[0].calls.length, 0);

  await panel.receive({ type: "cancel", messageToken: "tab-nonce" });
  assert.deepEqual(bridges[0].calls, [{ type: "cancel" }]);
  assert.equal(opened.length, 0);
  assert.deepEqual(editorResults(panel), []);
  tabs.dispose();
});
