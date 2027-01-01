// /research reads research loops without starting an agent turn.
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

  turnInFlight = false;

  async ensureStarted() {}

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const reply = this.replies[method];
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(params) : (reply ?? {});
  }
}

async function run(line, replies = {}) {
  const bridge = new FakeBridge(replies);
  const posted = [];
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  await host.initialize();
  await host.send(line);
  return {
    card: posted.filter((message) => message.type === "slashOutput").at(-1),
    calls(method) {
      return bridge.calls.filter((call) => call.method === method);
    },
    assertNoAgentTurn() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
    },
    assertLocalRead() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
  };
}

const LIST_REPLY = {
  "research_loop.list": {
    loops: [
      { loop_id: "loop-1", status: "running", current_iteration: 2, max_iterations: 5, research_goal: "Improve catalysts" },
      { loop_id: "loop-2", status: "paused", current_iteration: 1, max_iterations: 3, research_goal: "Map datasets" },
    ],
    active_count: 1,
  },
};

for (const form of ["", "list", "ls"]) {
  test(`/research ${form || "(bare)"} lists loops through research_loop.list`, async () => {
    const line = `/research ${form}`.trim();
    const ctx = await run(line, LIST_REPLY);

    assert.equal(ctx.card.command, line);
    assert.deepEqual(ctx.card.lines, [{
      kind: "info",
      text: "loops (2):\n  loop-1 · running · #2 · Improve catalysts\n  loop-2 · paused · #1 · Map datasets",
    }]);
    assert.deepEqual(ctx.calls("research_loop.list"), [{ method: "research_loop.list", params: {}, timeoutMs: 15_000 }]);
    ctx.assertLocalRead();
  });
}

for (const verb of ["status", "show"]) {
  test(`/research ${verb} renders one loop's status and progress`, async () => {
    const ctx = await run(`/research ${verb} loop-1`, {
      "research_loop.status": {
        loop_id: "loop-1",
        status: "running",
        phase: "observe",
        current_iteration: 2,
        max_iterations: 5,
        recent_iterations: [{ iteration: 1, phase: "plan" }],
      },
    });

    assert.deepEqual(ctx.card.lines, [{
      kind: "info",
      text: "loop loop-1:\n  loop_id loop-1\n  status running\n  phase observe\n  current_iteration 2\n  max_iterations 5\n  recent_iterations [{\"iteration\":1,\"phase\":\"plan\"}]",
    }]);
    assert.deepEqual(ctx.calls("research_loop.status"), [{
      method: "research_loop.status",
      params: { loop_id: "loop-1" },
      timeoutMs: 15_000,
    }]);
    ctx.assertLocalRead();
  });

  test(`/research ${verb} without an id prints usage`, async () => {
    const ctx = await run(`/research ${verb}`);

    assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "usage: /research status <loop_id>" }]);
    assert.deepEqual(ctx.calls("research_loop.status"), []);
    ctx.assertLocalRead();
  });
}

test("an empty research loop list has an explicit empty result", async () => {
  const ctx = await run("/research list", { "research_loop.list": { loops: [], active_count: 0 } });

  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: "loops — none visible to this caller" }]);
  ctx.assertLocalRead();
});

for (const [line, method] of [
  ["/research list", "research_loop.list"],
  ["/research status loop-1", "research_loop.status"],
]) {
  test(`${line} turns a bridge failure into an error line`, async () => {
    const ctx = await run(line, { [method]: new Error("research service is unavailable") });

    assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "research: research service is unavailable" }]);
    ctx.assertLocalRead();
  });
}

for (const [verb, method, status] of [
  ["stop", "loops.stop", "stopped"],
  ["pause", "loops.pause", "paused"],
  ["resume", "loops.resume", "running"],
]) {
  test(`/research ${verb} uses its native loop-control RPC`, async () => {
    const ctx = await run(`/research ${verb} loop-9`, {
      [method]: { loop_id: "loop-9", status },
    });
    assert.deepEqual(ctx.card.lines, [{ kind: "info", text: `loop loop-9:\n  loop_id loop-9\n  status ${status}` }]);
    assert.deepEqual(ctx.calls(method), [{ method, params: { loop_id: "loop-9" }, timeoutMs: 15_000 }]);
    assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
    ctx.assertNoAgentTurn();
  });
}

test("/research start uses the native bridge RPC", async () => {
  const line = "/research start Improve catalysts";
  const ctx = await run(line, {
    "research_loop.start": { type: "research_loop_started", loop_id: "loop-new", runtime: "umrs" },
  });

  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: "research loop started: loop-new (runtime: umrs)" }]);
  assert.deepEqual(ctx.calls("research_loop.start"), [{
    method: "research_loop.start",
    params: { research_goal: "Improve catalysts" },
    timeoutMs: 15_000,
  }]);
  assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
  assert.deepEqual(ctx.calls("research_loop.list"), []);
  assert.deepEqual(ctx.calls("research_loop.status"), []);
  ctx.assertNoAgentTurn();
});

test("the VS Code tool inventory documents the local research verbs", async () => {
  const entry = HOST_VERBS.find((verb) => verb.name === "research");
  assert.deepEqual(entry, {
    name: "research",
    help: "Research loops — native list|ls, status|show <loop_id>, start <goal> [--project <id>] [--max-iterations <n>] [--session <id>], publication <loop_id> <iteration>, stop/pause/resume",
    category: "endpoint",
    subcommands: ["list", "ls", "status", "show", "start", "publication", "stop", "pause", "resume"],
  });

  const ctx = await run("/help research");
  assert.deepEqual(ctx.card.lines, [{
    kind: "info",
    text: `/research — ${entry.help}\n  subcommands: list, ls, status, show, start, publication, stop, pause, resume`,
  }]);
  ctx.assertLocalRead();
});
