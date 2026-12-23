// /usage and /grants are read-only host verbs over usage.me and grants.mine.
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

const USAGE_ROW = {
  model: "gpt-x",
  request_count: 2,
  total_prompt_tokens: 30,
  total_completion_tokens: 12,
  total_tokens: 42,
  avg_duration_ms: 10.5,
};
const GRANT = {
  grant_id: "g1",
  asset_kind: "model",
  asset_id: "m1",
  grantee_kind: "project",
  grantee_id: "p1",
  version_pin: "v2",
  expires_at: "2027-01-01T00:00:00+00:00",
  tombstoned_at: null,
  created_by: "admin",
  created_at: "2026-10-18T00:00:00+00:00",
};

async function card(replies, line) {
  const ctx = makeHost(replies);
  await ctx.host.initialize();
  await ctx.host.send(line);
  ctx.assertNoAgentTurn();
  assert.equal(ctx.card().command, line);
  return { ctx, lines: ctx.card().lines };
}

test("/usage renders the server's summed counters per model", async () => {
  const rows = [USAGE_ROW, { model: "bare\n  model" }];
  const { ctx, lines } = await card({ "usage.me": { user_id: "u1", group_by: "model", rows } }, "/usage");
  assert.deepEqual(ctx.calls("usage.me"), [{ method: "usage.me", params: {}, timeoutMs: 15_000 }]);
  assert.deepEqual(lines, [{
    kind: "info",
    text: "usage — u1 (model):\n  gpt-x · requests 2 · prompt 30 · completion 12 · total 42\n  bare model",
  }]);
});

test("/grants renders asset, grantee, creator, pin and expiry", async () => {
  const bare = { ...GRANT, asset_id: "m2\nforged row", grantee_kind: "user", grantee_id: "u1", version_pin: null, expires_at: null };
  const { ctx, lines } = await card({ "grants.mine": { grants: [GRANT, bare], count: 2 } }, "/grants");
  assert.deepEqual(ctx.calls("grants.mine"), [{ method: "grants.mine", params: {}, timeoutMs: 15_000 }]);
  assert.deepEqual(lines, [{
    kind: "info",
    text: "grants (2):\n" +
      "  model:m1 · to project p1 · by admin · pin v2 · expires 2027-01-01T00:00:00+00:00\n" +
      "  model:m2 forged row · to user u1 · by admin",
  }]);
});

test("long lists and long fields are cut, and the cut is stated", async () => {
  const grants = Array.from({ length: 32 }, () => ({ ...GRANT, asset_id: "x".repeat(500) }));
  const { lines } = await card({ "grants.mine": { grants, count: 32 } }, "/grants");
  const text = lines[0].text.split("\n");
  assert.equal(text[0], "grants (32):");
  assert.equal(text.length, 32);
  assert.equal(text.at(-1), "  … 2 more");
  assert.ok(text[1].startsWith(`  model:${"x".repeat(119)}… · `));
});

test("empty results say so", async () => {
  const usage = await card({ "usage.me": { user_id: null, group_by: "model", rows: [] } }, "/usage");
  assert.deepEqual(usage.lines, [{ kind: "info", text: "usage — caller: no rows in range" }]);
  const grants = await card({ "grants.mine": { grants: [], count: null } }, "/grants");
  assert.deepEqual(grants.lines, [{ kind: "info", text: "grants — none received by the caller" }]);
});

for (const [verb, method, missing] of [
  ["usage", "usage.me", "the bridge sent no usage rows"],
  ["grants", "grants.mine", "the bridge sent no grant rows"],
]) {
  test(`/${verb} shows bridge failures and malformed replies as errors, not as empty`, async () => {
    const failed = await card({ [method]: new BridgeRequestError("Authentication failed", "/connect") }, `/${verb}`);
    assert.deepEqual(failed.lines, [{ kind: "error", text: `${verb}: Authentication failed\n  → /connect` }]);
    for (const reply of [{}, null]) {
      const malformed = await card({ [method]: () => reply }, `/${verb}`);
      assert.deepEqual(malformed.lines, [{ kind: "error", text: `${verb}: ${missing}` }]);
    }
  });

  test(`/help ${verb} lists the host-owned command`, async () => {
    const entry = HOST_VERBS.find((row) => row.name === verb);
    const { lines } = await card({}, `/help ${verb}`);
    assert.deepEqual(lines, [{ kind: "info", text: `/${verb} — ${entry?.help}` }]);
  });
}
