// /source reads the source inventory and sealed-remote badges without a turn.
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
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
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

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const reply = this.replies[method];
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(params) : (reply ?? {});
  }
}

async function run(replies) {
  const bridge = new FakeBridge(replies);
  const posted = [];
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  await host.initialize();
  await host.send("/source");
  return {
    card: posted.filter((message) => message.type === "slashOutput").at(-1),
    calls(method) {
      return bridge.calls.filter((call) => call.method === method);
    },
    assertNoAgentTurn() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
  };
}

test("/source renders rows, providers, URLs and sealed-remote state without a turn", async () => {
  const ctx = await run({
    "source.list_remote": {
      remote_available: true,
      rows: [
        {
          name: "alpha",
          kind: "public",
          url: "https://user:fixture-url-secret@example.test/v1",
          provider: "openai",
          has_api_key: true,
          remote: "pushed (40m)",
          pushed: true,
          eligible: true,
        },
        {
          name: "local",
          kind: "platform",
          url: "https://gateway.example.test",
          provider: null,
          has_api_key: false,
          remote: "stale",
          pushed: false,
          eligible: false,
        },
      ],
    },
  });

  assert.deepEqual(ctx.calls("source.list_remote"), [{ method: "source.list_remote", params: {}, timeoutMs: 15_000 }]);
  assert.equal(ctx.card.lines.length, 1);
  const text = ctx.card.lines[0].text;
  assert.match(text, /sources \(2\).*sealed remote available/);
  assert.match(text, /alpha.*public.*provider openai.*key yes.*remote pushed \(40m\).*pushed yes.*eligible yes/);
  assert.match(text, /https:\/\/example\.test\/v1/);
  assert.match(text, /local.*platform.*provider -.*key no.*remote stale.*pushed no.*eligible no/);
  assert.doesNotMatch(text, /fixture-url-secret|user:/);
  ctx.assertNoAgentTurn();
});

test("long credential-bearing URLs are redacted before display truncation", async () => {
  const secret = "fixture-long-url-secret";
  const ctx = await run({
    "source.list_remote": {
      remote_available: true,
      rows: [{
        name: "long",
        kind: "public",
        url: `https://user:${secret}${"x".repeat(160)}@example.test/v1`,
        provider: "openai",
        has_api_key: true,
        remote: "pushed",
        pushed: true,
        eligible: true,
      }],
    },
  });

  const text = ctx.card.lines.map((line) => line.text).join("\n");
  assert.match(text, /long/);
  assert.doesNotMatch(text, new RegExp(secret));
  assert.doesNotMatch(text, /user:/);
  ctx.assertNoAgentTurn();
});

test("an empty source inventory is an explicit chat result", async () => {
  const ctx = await run({ "source.list_remote": { rows: [], remote_available: true } });

  assert.equal(ctx.card.lines.length, 1);
  assert.equal(ctx.card.lines[0].kind, "info");
  assert.match(ctx.card.lines[0].text, /sources \(0\)[\s\S]*no sources registered/);
  ctx.assertNoAgentTurn();
});

test("remote_available false is rendered as unavailable, not as a failed read", async () => {
  const ctx = await run({
    "source.list_remote": {
      rows: [{ name: "offline", kind: "public", url: "https://example.test", provider: "openai", has_api_key: true, remote: "?", pushed: false, eligible: false }],
      remote_available: false,
    },
  });

  assert.equal(ctx.card.lines[0].kind, "info");
  assert.match(ctx.card.lines[0].text, /sealed remote unavailable/);
  assert.match(ctx.card.lines[0].text, /offline[\s\S]*remote \?/);
  ctx.assertNoAgentTurn();
});

test("an RPC failure is an error line and does not leak credential values", async () => {
  const secret = "fixture-api-key-value";
  const ctx = await run({
    "source.list_remote": new Error(`request failed --api-key ${secret} at https://user:${secret}@example.test`),
  });

  assert.equal(ctx.card.lines.length, 1);
  assert.equal(ctx.card.lines[0].kind, "error");
  assert.match(ctx.card.lines[0].text, /^source: request failed/);
  assert.doesNotMatch(ctx.card.lines[0].text, new RegExp(secret));
  assert.doesNotMatch(ctx.card.lines[0].text, /user:/);
  ctx.assertNoAgentTurn();
});

test("sensitive RPC errors do not preserve a secret-bearing prefix", async () => {
  const secret = "actualvalue123";
  const ctx = await run({
    "source.list_remote": new Error(`${secret} was rejected: api-key invalid`),
  });

  assert.equal(ctx.card.lines[0].kind, "error");
  assert.match(ctx.card.lines[0].text, /^source: request failed \(details redacted\)/);
  assert.doesNotMatch(ctx.card.lines[0].text, new RegExp(secret));
  ctx.assertNoAgentTurn();
});

test("a malformed bridge reply is not presented as an empty inventory", async () => {
  const ctx = await run({ "source.list_remote": { remote_available: true } });

  assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "source: the bridge sent no source rows" }]);
  ctx.assertNoAgentTurn();
});
