// Native, read-only /models registry (D-25/F-16).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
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

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const SESSION = { id: "s-1", name: "One", interaction_mode: "chat", venue: "local", web_access: { mode: "none", domains: [], source: "prompt" } };

class FakeBridge extends EventEmitter {
  constructor(handlers) {
    super();
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.timeouts = [];
    this.handlers = {
      list_sessions: () => ({ sessions: [] }),
      dispatch_slash_command: () => ({ handled: true, output: [{ kind: "info", text: "bridge answered" }] }),
      ...handlers,
    };
  }

  get turnInFlight() {
    return false;
  }

  async ensureStarted() {}
  async reconnect() {}

  async request(method, params = {}, timeoutMs) {
    this.calls.push([method, params]);
    this.timeouts.push([method, timeoutMs]);
    const handler = this.handlers[method];
    return handler ? await handler(params, this) : {};
  }

  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
}

async function makeHost(handlers = {}) {
  const ctx = { posts: [], asks: [] };
  ctx.bridge = new FakeBridge(handlers);
  ctx.host = new BridgeAgentHost(ctx.bridge, (message) => ctx.posts.push(message), {
    pickModel: async (ask) => {
      ctx.asks.push(ask);
      return ask.models[0]?.name ?? null;
    },
  });
  await ctx.host.initialize();
  ctx.of = (type) => ctx.posts.filter((post) => post.type === type);
  ctx.card = () => ctx.of("slashOutput").at(-1);
  ctx.calls = (method) => ctx.bridge.calls.filter(([name]) => name === method);
  return ctx;
}

test("/models registry renders every up-model row and identifies the session model", async () => {
  const ctx = await makeHost({
    list_up_models: () => ({
      session_model: "beta",
      models: [
        { name: "alpha", source: "registry", status: "available", label: "Alpha model", running: true },
        { name: "beta", source: "local", status: "stopped", label: "Beta model", running: false },
      ],
    }),
  });

  await ctx.host.send("/models registry");

  assert.deepEqual(ctx.calls("list_up_models"), [["list_up_models", {}]]);
  assert.deepEqual(ctx.bridge.timeouts.filter(([method]) => method === "list_up_models"), [["list_up_models", 30_000]]);
  assert.equal(ctx.asks.length, 0, "the registry read never opens the provisionable-model picker");
  assert.equal(ctx.calls("list_models").length, 0);
  assert.equal(ctx.calls("set_model").length, 0);
  assert.equal(ctx.calls("dispatch_slash_command").length, 0);
  assert.equal(ctx.card().command, "/models registry");
  assert.match(ctx.card().lines[0].text, /model registry \(up-model reads\)/);
  assert.match(ctx.card().lines[0].text, /session model: beta/);
  assert.match(ctx.card().lines[1].text, /● alpha — Alpha model · source: registry · status: available · running/);
  assert.match(ctx.card().lines[2].text, /○ beta — Beta model · source: local · status: stopped · not running · session model/);
});

test("an empty registry is explicit and does not open the picker", async () => {
  const ctx = await makeHost({ list_up_models: () => ({ models: [], session_model: "" }) });

  await ctx.host.send("/models registry");

  assert.deepEqual(ctx.calls("list_up_models"), [["list_up_models", {}]]);
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "model registry: empty — no up-models returned" }]);
  assert.equal(ctx.asks.length, 0);
  assert.equal(ctx.calls("list_models").length, 0);
});

test("a registry RPC failure is an error, not a successful empty view", async () => {
  const ctx = await makeHost({ list_up_models: () => { throw new Error("registry unavailable"); } });

  await ctx.host.send("/models registry");

  assert.deepEqual(ctx.calls("list_up_models"), [["list_up_models", {}]]);
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "model registry read failed: registry unavailable" }]);
  assert.equal(ctx.asks.length, 0);
  assert.equal(ctx.calls("list_models").length, 0);
  assert.equal(ctx.calls("dispatch_slash_command").length, 0);
});

test("the existing picker keeps its behavior and default is a native mutation", async () => {
  const ctx = await makeHost({
    list_models: () => ({ models: [{ name: "alpha", label: "Alpha" }], current: "", problems: [] }),
  });

  await ctx.host.send("/models");
  assert.equal(ctx.asks.length, 1);
  await ctx.host.send("/models list");
  assert.equal(ctx.asks.length, 2);
  assert.deepEqual(ctx.calls("list_models"), [["list_models", {}], ["list_models", {}]]);
  await ctx.host.send("/models default alpha");
  assert.deepEqual(ctx.calls("set_model").at(-1)[1], { model: "alpha", persist_default: true });
  assert.equal(ctx.calls("dispatch_slash_command").length, 0);
});
