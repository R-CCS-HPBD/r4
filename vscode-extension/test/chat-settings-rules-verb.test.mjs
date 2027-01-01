// `/settings rules` uses companion RPCs; bare `/settings` stays native.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workspaceDir = mkdtempSync(path.join(os.tmpdir(), "r4-settings-rules-test-"));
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
    showInformationMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    createOutputChannel: () => ({ appendLine: () => undefined, dispose: () => undefined }),
  },
  commands: {
    executeCommand: async (...args) => {
      commandCalls.push(args);
      return undefined;
    },
  },
  Uri: { file: (fsPath) => ({ fsPath }) },
  ViewColumn: { One: 1 },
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

const RULES = [
  { index: 0, behavior: "deny", rule: "shell_exec(rm *)", source: "user", removable: false },
  { index: 1, behavior: "allow", rule: "file_write", source: "user_project", removable: true },
  { index: 2, behavior: "ask", rule: "git_push", source: "project", removable: false },
  { index: 3, behavior: "deny", rule: "shell_exec(curl *)", source: "user_project", removable: true },
];

class FakeBridge extends EventEmitter {
  constructor(handler = () => ({ project_id: "proj-1", rules: RULES })) {
    super();
    this.handler = handler;
    this.requests = [];
    this.startupCalls = 0;
  }

  async ensureStarted() {
    this.startupCalls += 1;
  }

  async request(method, params = {}) {
    this.requests.push([method, params]);
    if (method === "dispatch_slash_command") {
      return { handled: true, output: [{ kind: "info", text: "delegated" }], state: { session: { id: "session-1" } } };
    }
    if (method === "list_sessions") return { sessions: [] };
    return this.handler(method, params);
  }
}

function makeHost(handler, hooks = createHostHooks(() => {})) {
  const bridge = new FakeBridge(handler);
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), hooks);
  return { bridge, host, posts };
}

function output(ctx) {
  return ctx.posts.filter((message) => message.type === "slashOutput");
}

function permissionCalls(ctx) {
  return ctx.bridge.requests.filter(([method]) => method.startsWith("permission_rules."));
}

after(() => rmSync(workspaceDir, { recursive: true, force: true }));

test("/settings rules lists every companion rule and has an explicit empty state", async () => {
  const ctx = makeHost();
  await ctx.host.send("/settings rules");

  assert.deepEqual(permissionCalls(ctx), [["permission_rules.list", {}]]);
  assert.deepEqual(commandCalls, []);
  const card = output(ctx)[0];
  assert.equal(card.command, "/settings rules");
  assert.equal(card.lines.length, 1);
  assert.equal(card.lines[0].kind, "info");
  assert.match(card.lines[0].text, /permission rules \(project proj-1\)/);
  for (const row of RULES) {
    assert.match(card.lines[0].text, new RegExp(`${row.index}\\. ${row.behavior}`));
    assert.ok(card.lines[0].text.includes(row.rule));
    assert.ok(card.lines[0].text.includes(row.source));
    assert.ok(card.lines[0].text.includes(row.removable ? "removable" : "not removable"));
  }
  ctx.host.dispose();

  const empty = makeHost(() => ({ project_id: "proj-1", rules: [] }));
  await empty.host.send("/settings rules");
  assert.match(output(empty)[0].lines[0].text, /\(none\)/);
  empty.host.dispose();
});

test("rules rm sends the companion index and renders the refreshed rules", async () => {
  const refreshed = [{ index: 0, behavior: "deny", rule: "shell_exec(rm *)", source: "user", removable: false }];
  const ctx = makeHost((method) => {
    assert.equal(method, "permission_rules.remove");
    return { project_id: "proj-1", rules: refreshed };
  });

  await ctx.host.send("/settings rules rm 1");

  assert.deepEqual(permissionCalls(ctx), [["permission_rules.remove", { index: 1 }]]);
  const text = output(ctx)[0].lines[0].text;
  assert.match(text, /^removed rule #1 — 1 rule\(s\) remain\n/);
  assert.match(text, /0\. deny/);
  assert.match(text, /shell_exec\(rm \*\)/);
  assert.doesNotMatch(text, /file_write/);
  ctx.host.dispose();

  const zero = makeHost((method) => method === "permission_rules.remove"
    ? { project_id: "proj-1", rules: RULES.slice(1) }
    : { project_id: "proj-1", rules: RULES });
  await zero.host.send("/settings rules rm 0");
  assert.deepEqual(permissionCalls(zero), [["permission_rules.remove", { index: 0 }]]);
  zero.host.dispose();
});

test("rules clear removes only removable rows in descending index order", async () => {
  let rules = [...RULES];
  const ctx = makeHost((method, params) => {
    if (method === "permission_rules.list") return { project_id: "proj-1", rules };
    assert.equal(method, "permission_rules.remove");
    rules = rules.filter((rule) => rule.index !== params.index);
    return { project_id: "proj-1", rules };
  });

  await ctx.host.send("/settings rules clear");

  assert.deepEqual(permissionCalls(ctx), [
    ["permission_rules.list", {}],
    ["permission_rules.remove", { index: 3 }],
    ["permission_rules.remove", { index: 1 }],
  ]);
  const text = output(ctx)[0].lines[0].text;
  assert.match(text, /^removed 2 rule\(s\)\n/);
  assert.doesNotMatch(text, /file_write|curl/);
  assert.match(text, /shell_exec\(rm \*\)/);
  assert.match(text, /git_push/);
  ctx.host.dispose();
});

test("malformed rm indices and unknown subcommands show usage without an RPC", async () => {
  for (const args of ["rules rm", "rules rm -1", "rules rm nope", "rules rm 1.5", "rules rm 1 extra", "rules unknown"]) {
    const ctx = makeHost();
    await ctx.host.send(`/settings ${args}`);
    assert.deepEqual(ctx.bridge.requests, [], args);
    assert.equal(ctx.bridge.startupCalls, 0, args);
    assert.equal(output(ctx).length, 1, args);
    assert.equal(output(ctx)[0].lines[0].kind, "error", args);
    assert.match(output(ctx)[0].lines[0].text, /^rules: /, args);
    assert.match(output(ctx)[0].lines[0].text, /usage: \/settings rules \[rm <n>\|clear\]/, args);
    ctx.host.dispose();
  }
});

test("rules clear rejects a project with no removable rules without mutation", async () => {
  const ctx = makeHost(() => ({ project_id: "proj-1", rules: RULES.filter((rule) => !rule.removable) }));
  await ctx.host.send("/settings rules clear");
  assert.deepEqual(permissionCalls(ctx), [["permission_rules.list", {}]]);
  assert.match(output(ctx)[0].lines[0].text, /^rules: no removable rules/);
  ctx.host.dispose();
});

test("list and remove RPC failures render rules errors without rejection", async () => {
  const listed = makeHost(() => { throw new Error("list unavailable"); });
  await listed.host.send("/settings rules");
  assert.deepEqual(output(listed)[0].lines, [{ kind: "error", text: "rules: list unavailable" }]);
  listed.host.dispose();

  const removed = makeHost(() => { throw new Error("rule is fixed"); });
  await removed.host.send("/settings rules rm 1");
  assert.deepEqual(permissionCalls(removed), [["permission_rules.remove", { index: 1 }]]);
  assert.deepEqual(output(removed)[0].lines, [{ kind: "error", text: "rules: rule is fixed" }]);
  removed.host.dispose();

  const cleared = makeHost((method) => {
    if (method === "permission_rules.list") return { project_id: "proj-1", rules: RULES };
    throw new Error("clear unavailable");
  });
  await cleared.host.send("/settings rules clear");
  assert.deepEqual(permissionCalls(cleared), [
    ["permission_rules.list", {}],
    ["permission_rules.remove", { index: 3 }],
  ]);
  assert.deepEqual(output(cleared)[0].lines, [{ kind: "error", text: "rules: clear unavailable" }]);
  cleared.host.dispose();
});

test("bare and unrelated settings stay native without bridge startup or RPC", async () => {
  commandCalls.length = 0;
  const bare = makeHost();
  await bare.host.send("/settings");
  assert.deepEqual(commandCalls, [["workbench.action.openSettings", "@ext:mnagaso.r4-platform"]]);
  assert.deepEqual(bare.bridge.requests, []);
  assert.equal(bare.bridge.startupCalls, 0);
  bare.host.dispose();

  commandCalls.length = 0;
  const unrelated = makeHost();
  await unrelated.host.send("/settings matrix");
  assert.deepEqual(commandCalls, [["workbench.action.openSettings", "@ext:mnagaso.r4-platform"]]);
  assert.deepEqual(unrelated.bridge.requests, []);
  assert.equal(unrelated.bridge.startupCalls, 0);
  assert.equal(permissionCalls(unrelated).length, 0);
  unrelated.host.dispose();
});
