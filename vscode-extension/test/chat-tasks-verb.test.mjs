// /tasks reads the session task graph without starting an agent turn.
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
  calls = [];

  constructor(replies = {}) {
    super();
    this.replies = replies;
    this.initResult = LOCAL;
  }

  turnInFlight = false;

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
  await host.send("/tasks");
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

test("/tasks renders every task row with its id, title, status, and progress", async () => {
  const ctx = await run({
    list_tasks: {
      tasks: [
        {
          id: "task-1",
          parent_id: null,
          title: "Inspect the bridge",
          status: "in_progress",
          progress: 40,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:01:00Z",
          completed_at: null,
          notes: "Read-only check",
          depends_on: [],
          child_ids: ["task-2"],
        },
        {
          id: "task-2",
          parent_id: "task-1",
          title: "Report the result",
          status: "pending",
          progress: 0,
          created_at: "2026-01-01T00:00:01Z",
          updated_at: "2026-01-01T00:00:01Z",
          completed_at: null,
          notes: "",
          depends_on: ["task-1"],
          child_ids: [],
        },
      ],
    },
  });

  assert.deepEqual(ctx.card.lines, [{
    kind: "info",
    text: "task-1  Inspect the bridge  in_progress  40%\ntask-2  Report the result  pending  0%",
  }]);
  assert.deepEqual(ctx.calls("list_tasks"), [{ method: "list_tasks", params: {}, timeoutMs: 15_000 }]);
  ctx.assertNoAgentTurn();
});

test("an empty task graph has an explicit empty result", async () => {
  const ctx = await run({ list_tasks: { tasks: [] } });

  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: " · no tasks yet" }]);
  ctx.assertNoAgentTurn();
});

test("a bridge failure is an error line, not a rejection or an agent turn", async () => {
  const ctx = await run({ list_tasks: new Error("task graph is unavailable") });

  assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "tasks: task graph is unavailable" }]);
  ctx.assertNoAgentTurn();
});
