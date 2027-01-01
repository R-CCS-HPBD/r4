// Native, direct /models NAME and /model NAME selection (D-25/F-16).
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

  async request(method, params = {}) {
    this.calls.push([method, params]);
    const handler = this.handlers[method];
    return handler ? handler(params) : {};
  }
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
  ctx.calls = (method) => ctx.bridge.calls.filter(([name]) => name === method);
  return ctx;
}

function selectedModel(params) {
  return { session: { ...SESSION, model: params.model, profile_default: params.model } };
}

test("/models NAME and /model NAME select directly without bridge dispatch", async () => {
  for (const command of ["/models alpha", "/model alpha"]) {
    const ctx = await makeHost({ set_model: selectedModel });

    await ctx.host.send(command);

    assert.deepEqual(ctx.calls("set_model"), [["set_model", { model: "alpha" }]]);
    assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
    assert.deepEqual(ctx.calls("list_models"), []);
    assert.equal(ctx.of("modelChanged").at(-1).model, "alpha");
  }
});

test("bare, list, ls, registry, and default forms retain their native behavior", async () => {
  const ctx = await makeHost({
    list_models: () => ({ models: [{ name: "alpha", label: "Alpha" }], current: "alpha", problems: [] }),
    list_up_models: () => ({ session_model: "alpha", models: [{ name: "alpha", source: "local", status: "available", label: "Alpha", running: true }] }),
    set_model: selectedModel,
  });

  await ctx.host.send("/models");
  await ctx.host.send("/models list");
  await ctx.host.send("/models ls");
  assert.equal(ctx.asks.length, 3);
  assert.deepEqual(ctx.calls("list_models"), [["list_models", {}], ["list_models", {}], ["list_models", {}]]);
  assert.deepEqual(ctx.calls("set_model"), []);

  await ctx.host.send("/models registry");
  assert.deepEqual(ctx.calls("list_up_models"), [["list_up_models", {}]]);
  assert.equal(ctx.of("slashOutput").at(-1).command, "/models registry");

  await ctx.host.send("/models default alpha");
  assert.deepEqual(ctx.calls("set_model"), [["set_model", { model: "alpha", persist_default: true }]]);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
});

test("multi-word and option-bearing forms keep bridge dispatch", async () => {
  const ctx = await makeHost();
  const commands = [
    "/models alpha beta",
    "/model alpha beta",
    "/models default alpha beta",
    "/models --verbose",
    "/models --model alpha",
    "/model -f",
  ];

  for (const command of commands) await ctx.host.send(command);

  assert.deepEqual(ctx.calls("set_model"), []);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), commands.map((command) => ["dispatch_slash_command", { command }]));
  assert.equal(ctx.asks.length, 0);
});

test("a failed direct selection surfaces the existing error and is not retried", async () => {
  const ctx = await makeHost({
    set_model: () => {
      throw new Error("model is not provisioned");
    },
  });

  await assert.rejects(ctx.host.send("/models alpha"), { message: "model is not provisioned" });

  assert.deepEqual(ctx.calls("set_model"), [["set_model", { model: "alpha" }]]);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
  assert.deepEqual(ctx.calls("list_models"), []);
});
