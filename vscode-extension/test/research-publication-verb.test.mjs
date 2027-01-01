// /research publication reads a stored round without starting an agent turn.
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

const publication = {
  id: "pub-round-2",
  project_id: "demo",
  title: "Stored round two",
  status: "draft",
  body_md: "# Round two\n\nA claim linked to its evidence.\n",
  content_uri: "r4-artifacts://demo/publications/pub-round-2.md",
  claims: [{ id: "claim-1", evidence: [{ id: "evidence-1" }] }],
};
const publicationResult = {
  type: "research_loop_publication",
  project_id: "demo",
  loop_id: "loop-9",
  iteration: 2,
  title: publication.title,
  publication,
  body_md: publication.body_md,
  content_uri: publication.content_uri,
};

test("/research publication reads and renders the stored round", async () => {
  const ctx = await run("/research publication loop-9 2", {
    "research_loop.publication": publicationResult,
  });

  assert.equal(ctx.card.command, "/research publication loop-9 2");
  assert.deepEqual(ctx.card.lines, [{
    kind: "info",
    text: [
      "Publication pub-round-2",
      "  Title: Stored round two",
      "  Status: draft",
      "  Content URI: r4-artifacts://demo/publications/pub-round-2.md",
      "",
      publication.body_md,
    ].join("\n"),
  }]);
  assert.deepEqual(ctx.calls("research_loop.publication"), [{
    method: "research_loop.publication",
    params: { loop_id: "loop-9", iteration: 2 },
    timeoutMs: 15_000,
  }]);
  ctx.assertLocalRead();
});

for (const args of ["publication", "publication loop-9", "publication loop-9 two", "publication loop-9 2.5", "publication loop-9 2 extra"]) {
  test(`/research ${args} prints local usage without a bridge read`, async () => {
    const ctx = await run(`/research ${args}`);

    assert.deepEqual(ctx.card.lines, [{
      kind: "error",
      text: "usage: /research publication <loop_id> <iteration>",
    }]);
    assert.deepEqual(ctx.calls("research_loop.publication"), []);
    ctx.assertLocalRead();
  });
}

test("research_loop_error becomes a local error card", async () => {
  const ctx = await run("/research publication loop-9 99", {
    "research_loop.publication": {
      type: "research_loop_error",
      code: "iteration_not_found",
      message: "Iteration 99 was not found in loop 'loop-9'.",
      details: { loop_id: "loop-9", iteration: 99 },
    },
  });

  assert.deepEqual(ctx.card.lines, [{
    kind: "error",
    text: "research: Iteration 99 was not found in loop 'loop-9'.",
  }]);
  assert.equal(ctx.calls("research_loop.publication").length, 1);
  ctx.assertLocalRead();
});

test("a publication transport failure becomes a local error card", async () => {
  const ctx = await run("/research publication loop-9 2", {
    "research_loop.publication": new Error("research service is unavailable"),
  });

  assert.deepEqual(ctx.card.lines, [{
    kind: "error",
    text: "research: research service is unavailable",
  }]);
  ctx.assertLocalRead();
});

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
  assert.deepEqual(ctx.calls("research_loop.publication"), []);
  ctx.assertNoAgentTurn();
});

for (const verb of ["stop", "pause", "resume"]) {
  test(`/research ${verb} uses its native loop-control RPC`, async () => {
    const method = `loops.${verb}`;
    const status = verb === "stop" ? "stopped" : `${verb}d`;
    const ctx = await run(`/research ${verb} loop-9`, {
      [method]: { loop_id: "loop-9", status },
    });

    assert.deepEqual(ctx.card.lines, [{ kind: "info", text: `loop loop-9:\n  loop_id loop-9\n  status ${status}` }]);
    assert.deepEqual(ctx.calls(method), [{ method, params: { loop_id: "loop-9" }, timeoutMs: 15_000 }]);
    assert.deepEqual(ctx.calls("dispatch_slash_command"), []);
    ctx.assertNoAgentTurn();
  });
}

test("the host help inventory lists publication and native start", async () => {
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
  assert.deepEqual(ctx.calls("research_loop.publication"), []);
  ctx.assertLocalRead();
});
