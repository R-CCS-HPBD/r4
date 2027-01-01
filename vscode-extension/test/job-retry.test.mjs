// F-16: durable-job retry uses the gateway and is exposed only for failed jobs.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const configDir = mkdtempSync(path.join(os.tmpdir(), "r4-job-retry-config-"));
process.env.R4_CONFIG_HOME = configDir;

const commands = new Map();
const notices = [];
const errors = [];
const requests = [];
const configuration = {
  autoRefreshInterval: 0,
  "agent.backend": "bridge",
  "mcp.enabled": false,
  gatewayUrl: "",
};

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
      update: async (key, value) => { configuration[key] = value; },
    }),
    onDidChangeConfiguration: () => new Disposable(),
    asRelativePath: (uri) => typeof uri === "string" ? uri : uri?.fsPath ?? "",
    registerTextDocumentContentProvider: () => new Disposable(),
  },
  window: {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerTreeDataProvider: () => new Disposable(),
    registerWebviewViewProvider: () => new Disposable(),
    registerFileDecorationProvider: () => new Disposable(),
    createOutputChannel: () => ({ appendLine() {}, append() {}, dispose() {} }),
    showInformationMessage: (message) => { notices.push(message); },
    showErrorMessage: (message) => { errors.push(message); },
    // The one question before a retry (review 2026-12-30): answered "go on".
    showWarningMessage: (_message, ...rest) => Promise.resolve(rest.find((entry) => entry?.title && !entry.isCloseAffordance)),
  },
  languages: { registerDocumentLinkProvider: () => new Disposable() },
  commands: {
    registerCommand: (name, callback) => {
      commands.set(name, callback);
      return new Disposable(() => commands.delete(name));
    },
    executeCommand: async (name, ...args) => commands.get(name)?.(...args),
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

const { activate, deactivate } = await import(pathToFileURL(path.join(rootDir, "src/extension.ts")));
const { GatewayClient, GatewayError } = await import(pathToFileURL(path.join(rootDir, "src/gateway-client.ts")));

function respond(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

const server = createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    requests.push({ method: request.method, url: request.url });
    if (request.url === "/gw/endpoints") {
      respond(response, 200, { endpoints: [] });
    } else if (request.url?.endsWith("/retry")) {
      respond(response, retryStatus, retryStatus === 200 ? {} : { detail: "retry refused" });
    } else {
      respond(response, 404, { detail: "unexpected test route" });
    }
  });
});
let retryStatus = 200;
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
configuration.gatewayUrl = `http://127.0.0.1:${server.address().port}`;

const subscriptions = [];
const context = {
  subscriptions,
  secrets: {
    get: async (key) => key === "r4.gatewayToken" ? "t" : undefined,
    store: async () => {},
    delete: async () => {},
  },
  workspaceState: { get: () => undefined, update: async () => {} },
  globalState: { get: () => undefined, update: async () => {} },
  extensionUri: { fsPath: rootDir },
  extension: { packageJSON: { version: "test" } },
};

test("retry is contributed only to failed Jobs tree items", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const command = manifest.contributes.commands.find((entry) => entry.command === "r4.jobRetry");
  const menu = manifest.contributes.menus["view/item/context"].find((entry) => entry.command === "r4.jobRetry");
  assert.ok(command);
  assert.equal(menu.when, "view == r4.jobs && viewItem == job-failed");
  assert.equal(menu.group, "inline");
});

test("retry posts the escaped gateway route, refreshes, and reports failures", async (t) => {
  activate(context);
  t.after(async () => {
    deactivate();
    for (const disposable of subscriptions.reverse()) disposable.dispose?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(configDir, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 100 && !requests.some((request) => request.url === "/health"); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(requests.some((request) => request.url === "/health"), "extension client initialized");
  const jobsProvider = subscriptions.find((entry) => entry?.constructor?.name === "JobTreeProvider");
  assert.ok(jobsProvider);
  let refreshes = 0;
  jobsProvider.onDidChangeTreeData(() => { refreshes += 1; });
  const retry = commands.get("r4.jobRetry");
  assert.equal(typeof retry, "function");

  await retry({ jobId: "job/with spaces" });
  for (let attempt = 0; attempt < 100 && !requests.some((request) => request.url.endsWith("/retry")); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(requests.find((request) => request.url.endsWith("/retry")), {
    method: "POST",
    url: "/gw/jobs/job%2Fwith%20spaces/retry",
  });
  assert.deepEqual(notices, ["R4: Retry requested for job job/with spaces."]);
  assert.deepEqual(errors, []);
  assert.equal(refreshes, 1);

  retryStatus = 409;
  await retry({ jobId: "job-2" });
  assert.deepEqual(requests.filter((request) => request.url.endsWith("/retry")).at(-1), {
    method: "POST",
    url: "/gw/jobs/job-2/retry",
  });
  assert.deepEqual(notices, ["R4: Retry requested for job job/with spaces."]);
  assert.deepEqual(errors, ["R4: Could not retry the job: retry refused (the server answered 409)."]);
  assert.equal(refreshes, 1);
});

test("retry rejects public sources before making a request", async () => {
  const publicClient = new GatewayClient({ baseUrl: "http://127.0.0.1:1", token: "", kind: "public" });
  await assert.rejects(
    publicClient.retryJob("job-1"),
    (error) => error instanceof GatewayError && error.status === 400 && /Job retry/.test(error.message),
  );
});
