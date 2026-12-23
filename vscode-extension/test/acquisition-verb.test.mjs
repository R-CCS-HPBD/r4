// /acquisition uses the console parser and the session-scoped bridge RPC.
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

const LOCAL = {
  session: {
    id: "s-1",
    title: "local",
    model: "m-1",
    interaction_mode: "chat",
    message_count: 0,
    updated_at: 1,
    created_at: 1,
  },
  sandbox: { mode: "off", available: true },
  web: { mode: "off", available: true },
};

class FakeBridge extends EventEmitter {
  turnInFlight = false;
  calls = [];

  constructor(replies = {}) {
    super();
    this.replies = replies;
    this.initResult = LOCAL;
  }

  async ensureStarted() {}

  async request(method, params = {}) {
    this.calls.push([method, params]);
    const reply = this.replies[method];
    if (typeof reply === "function") return reply(params);
    if (reply instanceof Error) throw reply;
    if (reply !== undefined) return reply;
    if (method === "send_message") return { response: "model turn", state: LOCAL };
    return {};
  }

  cancelTurn() {}
}

function makeHost(replies = {}) {
  const bridge = new FakeBridge(replies);
  const posted = [];
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  return {
    bridge,
    host,
    posted,
    of(type) {
      return posted.filter((message) => message.type === type);
    },
    card() {
      return this.of("slashOutput").at(-1);
    },
    methods() {
      return bridge.calls.map(([method]) => method);
    },
  };
}

function acquisitionReply(summary, session = {}) {
  return {
    acquisition: { mode: "open", graphs: [] },
    summary,
    state: { session: { ...LOCAL.session, ...session } },
  };
}

test("bare /acquisition reads the mode, renders its summary, and adopts returned state", async () => {
  const ctx = makeHost({
    set_knowledge_acquisition: () => acquisitionReply("knowledge writes: open", {
      model: "m-2",
      interaction_mode: "plan",
    }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/acquisition");

  const call = ctx.bridge.calls.find(([method]) => method === "set_knowledge_acquisition");
  assert.deepEqual(call, ["set_knowledge_acquisition", {}]);
  assert.deepEqual(ctx.card(), {
    type: "slashOutput",
    sessionId: "s-1",
    command: "/acquisition",
    lines: [{ kind: "info", text: "knowledge writes: open" }],
  });
  assert.equal(ctx.of("modelChanged").at(-1).model, "m-2");
  assert.equal(ctx.of("modeChanged").at(-1).mode, "plan");
  assert.ok(!ctx.methods().includes("send_message"));
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("/acquisition open, off, and extend use the shared parser's RPC parameters", async () => {
  const ctx = makeHost({
    set_knowledge_acquisition: (params) => acquisitionReply(`acquisition: ${JSON.stringify(params)}`),
  });
  await ctx.host.initialize();
  await ctx.host.send("/acquisition open");
  await ctx.host.send("/acquisition off");
  await ctx.host.send("/acquisition extend graph one, g-2");

  const calls = ctx.bridge.calls.filter(([method]) => method === "set_knowledge_acquisition");
  assert.deepEqual(calls.map(([, params]) => params), [
    { mode: "open" },
    { mode: "disabled" },
    { mode: "pinned", graphs: ["graph one", "g-2"] },
  ]);
  const cards = ctx.of("slashOutput");
  assert.deepEqual(cards.slice(-3).map((card) => card.lines), calls.map(([, params]) => [
    { kind: "info", text: `acquisition: ${JSON.stringify(params)}` },
  ]));
  assert.ok(!ctx.methods().includes("send_message"));
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("parser and RPC failures are errors without an acquisition success message", async () => {
  let rpcCalls = 0;
  const ctx = makeHost({
    set_knowledge_acquisition: () => {
      rpcCalls += 1;
      throw new Error("bridge unavailable");
    },
  });
  await ctx.host.initialize();
  await ctx.host.send("/acquisition unknown");
  assert.equal(rpcCalls, 0);
  assert.equal(ctx.card().lines.length, 1);
  assert.equal(ctx.card().lines[0].kind, "error");
  assert.match(ctx.card().lines[0].text, /^usage: \/acquisition/);

  await ctx.host.send("/acquisition off");
  assert.equal(rpcCalls, 1);
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "acquisition failed: bridge unavailable" }]);
  assert.ok(ctx.of("slashOutput").every((card) => card.lines.every((line) => line.kind === "error")));
  assert.ok(!ctx.methods().includes("send_message"));
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});
