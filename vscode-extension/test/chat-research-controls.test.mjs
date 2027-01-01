// Native /research loop controls use the bridge RPCs, never slash dispatch.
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

function harness(handlers = {}) {
  const requests = [];
  const cards = [];
  const verbs = new OpsVerbs({
    async request(method, params, timeoutMs) {
      requests.push({ method, params, timeoutMs });
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected RPC: ${method}`);
      return handler();
    },
    output(command, lines) {
      cards.push({ command, lines });
    },
  });
  return { verbs, requests, cards };
}

test("each research control sends exactly its RPC and renders local and UMRS results", async () => {
  for (const verb of ["stop", "pause", "resume"]) {
    const method = `loops.${verb}`;
    const payloads = [
      { loop_id: `local-${verb}`, status: `${verb}ed`, phase: "research" },
      { loop_id: `umrs-${verb}`, status: `${verb}ed`, message: `${verb} acknowledged` },
    ];
    for (const payload of payloads) {
      const ctx = harness({ [method]: () => payload });
      await ctx.verbs.research(`${verb} requested-${verb}`);
      assert.deepEqual(ctx.requests, [{ method, params: { loop_id: `requested-${verb}` }, timeoutMs: 15_000 }]);
      const detail = payload.phase ? `  phase ${payload.phase}` : `  message ${payload.message}`;
      assert.deepEqual(ctx.cards, [{
        command: `/research ${verb} requested-${verb}`,
        lines: [{
          kind: "info",
          text: `loop requested-${verb}:\n  loop_id ${payload.loop_id}\n  status ${payload.status}\n${detail}`,
        }],
      }]);
    }
  }
});

test("missing or extra control arguments print command-specific usage without an RPC", async () => {
  for (const verb of ["stop", "pause", "resume"]) {
    for (const args of ["", "loop-1 extra"]) {
      const ctx = harness();
      await ctx.verbs.research(`${verb} ${args}`.trim());
      assert.deepEqual(ctx.requests, []);
      assert.deepEqual(ctx.cards, [{
        command: `/research ${verb}${args ? ` ${args}` : ""}`,
        lines: [{ kind: "error", text: `usage: /research ${verb} <loop_id>` }],
      }]);
    }
  }
});

test("control RPC failures render a command-specific error card", async () => {
  const ctx = harness({
    "loops.pause": () => {
      throw new Error("pause failed");
    },
  });
  await ctx.verbs.research("pause loop-1");
  assert.deepEqual(ctx.requests, [{ method: "loops.pause", params: { loop_id: "loop-1" }, timeoutMs: 15_000 }]);
  assert.deepEqual(ctx.cards, [{
    command: "/research pause loop-1",
    lines: [{ kind: "error", text: "research pause: pause failed" }],
  }]);
});

test("native control results use the bounded key/value card", async () => {
  const payload = Object.fromEntries([
    ["loop_id", "loop-9"],
    ["status", "running"],
    ...Array.from({ length: 20 }, (_, index) => [`field-${index}`, `value-${index}`]),
  ]);
  const ctx = harness({ "loops.resume": () => payload });
  await ctx.verbs.research("resume loop-9");
  const [line] = ctx.cards[0].lines;
  assert.equal(line.kind, "info");
  assert.equal(line.text.split("\n").length, 19);
  assert.match(line.text, /^loop loop-9:\n  loop_id loop-9\n  status running/);
  assert.doesNotMatch(line.text, /field-18/);
});
