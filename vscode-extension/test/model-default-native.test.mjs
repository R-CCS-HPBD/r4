// Native /models default mutation (D-25/F-16).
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

const SESSION = { id: "s-1", model: "before", profile_default: "before" };

async function makeHost(handlers = {}) {
  const events = new EventEmitter();
  const posts = [];
  const asks = [];
  const requests = [];
  const bridge = {
    initResult: { session: SESSION, bridge_protocol: 1, config: {} },
    on: (event, listener) => events.on(event, listener),
    onEvent: (listener) => events.on("event", listener),
    async request(method, params) {
      requests.push([method, params]);
      if (method === "session.create") return { session: SESSION };
      if (method === "session.resume") return { session: SESSION };
      if (method in handlers) return handlers[method](params);
      return {};
    },
    async ensureStarted() {},
    async stop() {},
  };
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {
    pickModel: async (choices) => asks.push(choices),
  });
  await host.initialize();
  requests.length = 0;
  posts.length = 0;
  return {
    host,
    asks,
    calls: (method) => requests.filter(([name]) => name === method),
    card: () => posts.filter((message) => message.type === "slashOutput").at(-1),
    of: (type) => posts.filter((message) => message.type === type),
  };
}

test("/models default persists the profile default with one set_model and no agent turn", async () => {
  const ctx = await makeHost({
    set_model: () => ({ session: { ...SESSION, model: "alpha", profile_default: "alpha" } }),
  });

  await ctx.host.send("/models default alpha");

  assert.deepEqual(ctx.calls("set_model"), [["set_model", { model: "alpha", persist_default: true }]]);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "profile default → alpha" }]);
  assert.deepEqual(ctx.of("modelChanged").at(-1), { type: "modelChanged", sessionId: "s-1", model: "alpha" });
  assert.equal(ctx.asks.length, 0);
  assert.equal(ctx.calls("list_models").length, 0);
  assert.equal(ctx.calls("list_up_models").length, 0);
});

test("only the one-name default form is native; other forms keep bridge dispatch", async () => {
  const ctx = await makeHost();

  await ctx.host.send("/models default alpha beta");

  assert.deepEqual(ctx.calls("set_model"), []);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), [["dispatch_slash_command", { command: "/models default alpha beta" }]]);
});

test("/models default renders an error card when set_model rejects", async () => {
  const ctx = await makeHost({
    set_model: () => {
      throw new Error("profile is read-only");
    },
  });

  await assert.doesNotReject(ctx.host.send("/models default alpha"));

  assert.deepEqual(ctx.calls("set_model"), [["set_model", { model: "alpha", persist_default: true }]]);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "profile default failed: profile is read-only" }]);
});
