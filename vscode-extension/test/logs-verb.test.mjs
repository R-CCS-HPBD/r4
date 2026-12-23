// /logs and /log read the session event log with the console's own formatting.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.TZ = "UTC";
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
const { HOST_VERBS } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);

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
    return typeof reply === "function" ? await reply(params) : (reply ?? {});
  }
}

async function run(command, replies = {}) {
  const bridge = new FakeBridge(replies);
  const posted = [];
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  await host.initialize();
  await host.send(command);
  return {
    bridge,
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

const NOTICE = {
  id: 1,
  event_type: "notice",
  timestamp: "2026-11-27T12:00:03Z",
  message: "resumed\nfrom checkpoint 3",
};

test("/logs requests 200 events and renders them oldest-to-newest like the console", async () => {
  const ctx = await run("/logs", {
    get_event_log: {
      session_id: "s-1",
      events: [
        NOTICE,
        {
          id: 2,
          event_type: "tool_call",
          timestamp: "2026-11-27T12:00:04Z",
          message: "40 lines",
          tool_name: "read_file",
          tool_status: "ok",
          tool_duration_ms: 940,
        },
      ],
    },
  });

  assert.deepEqual(ctx.calls("get_event_log"), [{ method: "get_event_log", params: { limit: 200 }, timeoutMs: 30_000 }]);
  assert.deepEqual(ctx.card, {
    type: "slashOutput",
    sessionId: "s-1",
    command: "/logs",
    lines: [{
      kind: "info",
      text: " 12:00:03  notice  resumed from checkpoint 3\n 12:00:04  tool_call  read_file ok 0.9s · 40 lines",
    }],
  });
  ctx.assertNoAgentTurn();
});

test("/log is an alias with the same request and event formatting", async () => {
  const ctx = await run("/log", { get_event_log: { events: [{ ...NOTICE, message: "alias" }] } });

  assert.equal(ctx.calls("get_event_log").length, 1);
  assert.deepEqual(ctx.calls("get_event_log")[0].params, { limit: 200 });
  assert.equal(ctx.card.command, "/log");
  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: " 12:00:03  notice  alias" }]);
  ctx.assertNoAgentTurn();
});

test("an empty event log has an explicit empty result", async () => {
  const ctx = await run("/logs", { get_event_log: { session_id: "s-1", events: [] } });

  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: " · no events yet" }]);
  ctx.assertNoAgentTurn();
});

test("a bridge failure is an error line, not a rejection or a fabricated log", async () => {
  const ctx = await run("/logs", { get_event_log: new Error("event database is unavailable") });

  assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "logs: event database is unavailable" }]);
  ctx.assertNoAgentTurn();
});

test("/help logs lists the host-owned command", async () => {
  const entry = HOST_VERBS.find((verb) => verb.name === "logs");
  assert.equal(entry?.category, "session");

  const ctx = await run("/help logs");
  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: `/logs — ${entry?.help}` }]);
  ctx.assertNoAgentTurn();
});
