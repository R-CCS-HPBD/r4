// Direct native /research start parsing and its typed bridge RPC contract.
import assert from "node:assert/strict";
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

const { OpsVerbs } = await import(pathToFileURL(path.join(rootDir, "src/bridge/ops-verbs.ts")).href);

function harness(replies = {}) {
  const requests = [];
  const cards = [];
  const verbs = new OpsVerbs({
    async request(method, params = {}, timeoutMs) {
      requests.push({ method, params, timeoutMs });
      const reply = replies[method];
      if (reply instanceof Error) throw reply;
      return typeof reply === "function" ? reply(params) : (reply ?? {});
    },
    output(command, lines) {
      cards.push({ command, lines });
    },
  });
  return { verbs, requests, cards };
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

test("direct start sends a quoted goal and the console's optional flags", async () => {
  const ctx = harness({ "research_loop.start": started });
  const args = 'start "Improve catalysts for CO2" --project demo --max-iterations 4 --session latest';
  await ctx.verbs.research(args);

  assert.deepEqual(ctx.requests, [{
    method: "research_loop.start",
    params: {
      research_goal: "Improve catalysts for CO2",
      project_id: "demo",
      max_iterations: 4,
      session: "latest",
    },
    timeoutMs: 15_000,
  }]);
  assert.deepEqual(ctx.cards, [{
    command: `/research ${args}`,
    lines: [{ kind: "info", text: "research loop started: loop-started (runtime: local)" }],
  }]);
});

test("direct start omits optional arguments that were not supplied", async () => {
  const ctx = harness({ "research_loop.start": started });
  await ctx.verbs.research("start Improve catalysts");

  assert.deepEqual(ctx.requests, [{
    method: "research_loop.start",
    params: { research_goal: "Improve catalysts" },
    timeoutMs: 15_000,
  }]);
  assert.equal(ctx.cards[0].lines[0].kind, "info");
});

for (const goal of ["constructor", "toString"]) {
  test(`the goal ${goal} is not mistaken for an inherited flag property`, async () => {
    const ctx = harness({ "research_loop.start": started });
    await ctx.verbs.research(`start ${goal}`);

    assert.deepEqual(ctx.requests, [{
      method: "research_loop.start",
      params: { research_goal: goal },
      timeoutMs: 15_000,
    }]);
    assert.equal(ctx.cards[0].lines[0].kind, "info");
  });
}

for (const args of ["start", "start --project demo", 'start ""']) {
  test(`/research ${args} refuses a blank goal without a start request`, async () => {
    const ctx = harness();
    await ctx.verbs.research(args);

    assert.deepEqual(ctx.cards, [{
      command: `/research ${args}`,
      lines: [{
        kind: "error",
        text: "usage: /research start <goal> [--project <id>] [--max-iterations <n>] [--session <id>]",
      }],
    }]);
    assert.deepEqual(ctx.requests, []);
  });
}

test("an unterminated quoted goal is a local usage error", async () => {
  const ctx = harness();
  await ctx.verbs.research('start "Improve catalysts');

  assert.deepEqual(ctx.cards[0].lines, [{
    kind: "error",
    text: "research start: unterminated quote\nusage: /research start <goal> [--project <id>] [--max-iterations <n>] [--session <id>]",
  }]);
  assert.deepEqual(ctx.requests, []);
});

for (const args of ["start --project", "start Improve --project", "start Improve --session --project demo"]) {
  test(`/research ${args} rejects a missing flag value locally`, async () => {
    const ctx = harness();
    await ctx.verbs.research(args);

    assert.equal(ctx.cards[0].lines[0].kind, "error");
    assert.match(ctx.cards[0].lines[0].text, /needs a value/);
    assert.deepEqual(ctx.requests, []);
  });
}

for (const count of ["many", "0", "101", "1.5", "-1", "9007199254740992"]) {
  test(`direct start rejects the invalid iteration count ${count}`, async () => {
    const ctx = harness();
    await ctx.verbs.research(`start Improve --max-iterations ${count}`);

    assert.deepEqual(ctx.cards[0].lines, [{
      kind: "error",
      text: "research start: --max-iterations must be an integer from 1 to 100\nusage: /research start <goal> [--project <id>] [--max-iterations <n>] [--session <id>]",
    }]);
    assert.deepEqual(ctx.requests, []);
  });
}

test("a typed ResearchLoopError becomes a local error card", async () => {
  const ctx = harness({
    "research_loop.start": {
      type: "research_loop_error",
      code: "research_loop_start_failed",
      message: "start denied",
      details: {},
    },
  });
  await ctx.verbs.research("start Improve catalysts");

  assert.deepEqual(ctx.cards[0].lines, [{ kind: "error", text: "research start: start denied" }]);
  assert.equal(ctx.requests.length, 1);
});

test("a transport failure becomes a local error card", async () => {
  const ctx = harness({ "research_loop.start": new Error("start unavailable") });
  await ctx.verbs.research("start Improve catalysts");

  assert.deepEqual(ctx.cards[0].lines, [{ kind: "error", text: "research start: start unavailable" }]);
  assert.equal(ctx.requests.length, 1);
});

test("a malformed success response is not decoded as a started loop", async () => {
  const ctx = harness({ "research_loop.start": { type: "research_loop_started" } });
  await ctx.verbs.research("start Improve catalysts");

  assert.deepEqual(ctx.cards[0].lines, [{
    kind: "error",
    text: "research start: invalid research_loop.start response",
  }]);
});

test("test:unit explicitly includes this regression file", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const files = manifest.scripts["test:unit"].match(/test\/\S+\.test\.mjs/g) ?? [];
  assert.ok(files.includes("test/research-start-verb.test.mjs"));
});
