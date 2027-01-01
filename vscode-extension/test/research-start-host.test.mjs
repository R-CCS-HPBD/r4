// The VS Code host claims native /research start without slash dispatch or an agent turn.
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
  turnInFlight = false;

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
    assertNative() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
  };
}

const started = {
  type: "research_loop_started",
  project_id: "demo",
  loop_id: "loop-started",
  status: "running",
  phase: "plan",
  research_goal: "Improve catalysts for CO2",
  current_iteration: 0,
  max_iterations: 4,
  runtime: "local",
  durable: true,
  distributed: false,
  backends: ["local"],
  model: "m-1",
  next: "/research status loop-started",
};

test("the host routes /research start through research_loop.start", async () => {
  const line = '/research start "Improve catalysts for CO2" --project demo --max-iterations 4 --session latest';
  const ctx = await run(line, { "research_loop.start": started });

  assert.equal(ctx.card.command, line);
  assert.deepEqual(ctx.card.lines, [{
    kind: "info",
    text: "research loop started: loop-started (runtime: local)",
  }]);
  assert.deepEqual(ctx.calls("research_loop.start"), [{
    method: "research_loop.start",
    params: {
      research_goal: "Improve catalysts for CO2",
      project_id: "demo",
      max_iterations: 4,
      session: "latest",
    },
    timeoutMs: 15_000,
  }]);
  ctx.assertNative();
});

for (const args of ["start", "start --project demo", 'start ""']) {
  test(`the host keeps a blank /research ${args} goal on the native error card`, async () => {
    const ctx = await run(`/research ${args}`);

    assert.deepEqual(ctx.card.lines, [{
      kind: "error",
      text: "usage: /research start <goal> [--project <id>] [--max-iterations <n>] [--session <id>]",
    }]);
    assert.deepEqual(ctx.calls("research_loop.start"), []);
    ctx.assertNative();
  });
}

test("the host renders a thrown research start RPC failure as an error card", async () => {
  const ctx = await run("/research start Improve catalysts", {
    "research_loop.start": new Error("start unavailable"),
  });

  assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "research start: start unavailable" }]);
  assert.equal(ctx.calls("research_loop.start").length, 1);
  ctx.assertNative();
});

test("the host renders a typed research start RPC failure as an error card", async () => {
  const ctx = await run("/research start Improve catalysts", {
    "research_loop.start": {
      type: "research_loop_error",
      code: "research_loop_start_failed",
      message: "start denied",
      details: {},
    },
  });

  assert.deepEqual(ctx.card.lines, [{ kind: "error", text: "research start: start denied" }]);
  assert.equal(ctx.calls("research_loop.start").length, 1);
  ctx.assertNative();
});

test("HOST_VERBS and /help research advertise native start and its arguments", async () => {
  const entry = HOST_VERBS.find((verb) => verb.name === "research");
  assert.deepEqual(entry, {
    name: "research",
    help: "Research loops — native list|ls, status|show <loop_id>, start <goal> [--project <id>] [--max-iterations <n>] [--session <id>], publication <loop_id> <iteration>, stop/pause/resume",
    category: "endpoint",
    subcommands: ["list", "ls", "status", "show", "start", "publication", "stop", "pause", "resume"],
  });
  assert.doesNotMatch(entry.help, /research pane/i);

  const ctx = await run("/help research");
  assert.deepEqual(ctx.card.lines, [{
    kind: "info",
    text: `/research — ${entry.help}\n  subcommands: list, ls, status, show, start, publication, stop, pause, resume`,
  }]);
  ctx.assertNative();
});

test("test:unit explicitly includes this host regression file", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const files = manifest.scripts["test:unit"].match(/test\/\S+\.test\.mjs/g) ?? [];
  assert.ok(files.includes("test/research-start-host.test.mjs"));
});
