// /evidence is a read-only host verb with the console's request and wording.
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
const { HOST_VERBS } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);
const { BridgeRequestError } = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/bridge/wire.ts")).href
);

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

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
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
    of(type) {
      return posted.filter((message) => message.type === type);
    },
    card() {
      return this.of("slashOutput").at(-1);
    },
    evidenceCalls() {
      return bridge.calls.filter((call) => call.method === "evidence.list");
    },
    assertNoAgentTurn() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
  };
}

test("/evidence sends the optional status and renders at most 30 evidence_id-first rows", async () => {
  const rows = Array.from({ length: 31 }, (_, index) => ({
    evidence_id: `evd-${String(index).padStart(12, "0")}`,
    claim_id: `claim-${index}`,
    content: index === 0 ? "  alloy   X\nis stable  " : `claim ${index}`,
    citation: "citation fallback",
    status: index === 0 ? "supported" : "draft",
    source_type: index === 0 ? "loop" : undefined,
  }));
  const ctx = makeHost({
    "evidence.list": (params) => params.status
      ? { evidence: [{ evidence_id: "evd-retracted", content: "retracted claim", status: "retracted" }], count: 1 }
      : { evidence: rows, count: 31 },
  });
  await ctx.host.initialize();

  await ctx.host.send("/evidence");
  assert.deepEqual(ctx.evidenceCalls()[0], { method: "evidence.list", params: { limit: 30 }, timeoutMs: 15_000 });
  assert.equal(ctx.card().command, "/evidence");
  assert.equal(ctx.card().lines.length, 1);
  assert.equal(ctx.card().lines[0].kind, "info");
  const lines = ctx.card().lines[0].text.split("\n");
  assert.equal(lines[0], "evidence (31):");
  assert.equal(lines[1], "  evd-000000000000 · supported ·  alloy X is stable  · [loop]");
  assert.equal(lines.length, 31);
  assert.ok(lines.some((line) => line.includes("evd-000000000029")));
  assert.ok(!lines.some((line) => line.includes("evd-000000000030")));

  await ctx.host.send("/evidence retracted");
  assert.deepEqual(ctx.evidenceCalls()[1], {
    method: "evidence.list",
    params: { status: "retracted", limit: 30 },
    timeoutMs: 15_000,
  });
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "evidence (1):\n  evd-retracted · retracted · retracted claim",
  }]);
  ctx.assertNoAgentTurn();
});

test("/evidence empty results retain the honest unfiltered and filtered wording", async () => {
  const ctx = makeHost({ "evidence.list": { evidence: [], count: 0 } });
  await ctx.host.initialize();

  await ctx.host.send("/evidence");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "evidence: no rows yet — claims land here as the loop produces them",
  }]);

  await ctx.host.send("/evidence retracted");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: 'evidence: no rows with status "retracted" — plane is honest, never sampled',
  }]);
  ctx.assertNoAgentTurn();
});

test("/evidence request failures include the recovery hint without an agent turn", async () => {
  const ctx = makeHost({
    "evidence.list": new BridgeRequestError("Authentication failed", "/connect"),
  });
  await ctx.host.initialize();
  await ctx.host.send("/evidence supported");

  assert.deepEqual(ctx.card().lines, [{
    kind: "error",
    text: "evidence failed: Authentication failed\n  → /connect",
  }]);
  ctx.assertNoAgentTurn();
});

test("/help evidence lists the host-owned command", async () => {
  const entry = HOST_VERBS.find((verb) => verb.name === "evidence");
  assert.deepEqual(entry, {
    name: "evidence",
    help: "Evidence plane — caller-scoped claims/retractions rows, optional status filter",
    category: "endpoint",
  });

  const ctx = makeHost();
  await ctx.host.initialize();
  await ctx.host.send("/help evidence");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "/evidence — Evidence plane — caller-scoped claims/retractions rows, optional status filter",
  }]);
  ctx.assertNoAgentTurn();
});
